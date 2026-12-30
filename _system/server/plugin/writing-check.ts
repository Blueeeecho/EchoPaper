import { posix as path } from 'node:path';
import { fingerprint, safeId } from '../compile-utils.ts';
import { HttpError } from '../security.ts';
import { paperPath, readBytes, readPaperText, withBoundedFile } from './paths.ts';
import { assertBindingWorkspace, scopedPaperRoot, type Binding } from './profile.ts';

const sections = ['0_Abstract', '1_Introduction', '2_Related_work', '3_Problem_Formulation', '4_Method',
  '5_Experiments', '6_Conclusions', '7_Limitation', 'X_Appendix'].map(name => 'tex/' + name + '.tex');
const optional = new Set([3, 7, 8]);
const imageExtensions = ['.pdf', '.png', '.jpg', '.jpeg', '.eps', '.mps', '.svg'];
const floats = new Set(['figure', 'figure*', 'table', 'table*', 'longtable']);
const tables = new Set(['tabular', 'tabular*', 'tabularx', 'tabulary']);
const lists = new Set(['itemize', 'enumerate', 'description']);
type Issue = { code: string; path: string; line: number; message: string };
type Token = { command: string; arg?: string; index: number; line: number };
const branchArguments: Record<string, number> = {
  InputIfFileExists: 3, IfFileExists: 3, ifthenelse: 3, ifstrempty: 3, ifstrequal: 4,
  ifboolexpr: 3, ifblank: 3, ifundef: 3, ifdefempty: 3,
};

function literal(name: string, prefix = '') {
  if (!name || /[\\{}#$~%\r\n]/.test(name) || name.startsWith('/') || name.split('/').includes('..')) return;
  try { return paperPath(path.join(prefix, name)); } catch { return; }
}

// Mask comments and literal code without changing line or character offsets.
function activeTex(text: string) {
  const scan = /%[^\n]*|\\begin\s*\{(comment|[vV]erbatim\*?|lstlisting|minted|alltt|[BL]Verbatim|SaveVerbatim)\s*\}|\\(?:verb|Verb)\*?(?![A-Za-z@])(?=\S)|\\(?:[A-Za-z@]+|[^\n])/g;
  const parts: string[] = [];
  let cursor = 0;
  for (let match; (match = scan.exec(text));) {
    let end = scan.lastIndex;
    if (match[1]) {
      const close = new RegExp('\\\\end\\s*\\{\\s*' + match[1].replace('*', '\\*') + '\\s*\\}', 'g');
      close.lastIndex = end;
      end = close.exec(text) ? close.lastIndex : text.length;
    } else if (/^\\(?:verb|Verb)\*?$/.test(match[0]) && end < text.length) {
      const newline = text.indexOf('\n', end);
      const close = text.indexOf(text[end], end + 1);
      const lineEnd = newline < 0 ? text.length : newline;
      end = close < 0 || close >= lineEnd ? lineEnd : close + 1;
    } else if (!match[0].startsWith('%')) continue;
    parts.push(text.slice(cursor, match.index), text.slice(match.index, end).replace(/[^\n]/g, ' '));
    scan.lastIndex = cursor = end;
  }
  parts.push(text.slice(cursor));
  return parts.join('');
}

function groupEnd(text: string, start: number, depth: number) {
  let index = start;
  for (; index < text.length && depth; index++) {
    if (text[index] === '\\') index++;
    else if (text[index] === '{') depth++;
    else if (text[index] === '}') depth--;
  }
  return index;
}

// Literal command arguments, never TeX expansion. Do not follow branches or macro bodies.
function* tokens(text: string): Generator<Token> {
  const scan = /\\([A-Za-z@]+|[^\n])/g;
  const argument = /\s*\*?\s*(?:\[[^\[\]]*\]\s*)?\{([^{}]*)\}/y;
  const declaration = /\s*\*?\s*(?:\{\s*\\[A-Za-z@]+\s*\}|\\[A-Za-z@]+)(?:\s*\[[^\[\]\n]*\]){0,2}\s*\{/y;
  const definition = /\s*\\[A-Za-z@]+[^{}\n]*\{/y;
  const group = /\s*\{/y;
  let cursor = 0, line = 1, condition = 0;
  for (let next; (next = scan.exec(text));) {
    const command = next[1];
    line += text.slice(cursor, next.index).split('\n').length - 1;
    cursor = next.index;
    const site = { index: next.index, line };
    if (command === 'newif') {
      const name = /^\s*\\if[A-Za-z@]+/.exec(text.slice(scan.lastIndex, scan.lastIndex + 160));
      if (name) scan.lastIndex += name[0].length;
      continue;
    }
    if (command === 'fi' && condition) { condition--; continue; }
    if (/^if[a-zA-Z@]*$/.test(command) && !Object.hasOwn(branchArguments, command)) {
      if (condition++ === 0) yield { command: 'conditional', ...site };
      continue;
    }
    if (condition) continue;
    if (Object.hasOwn(branchArguments, command)) {
      yield { command: 'conditional', ...site };
      for (let arg = 0; arg < branchArguments[command]; arg++) {
        group.lastIndex = scan.lastIndex;
        if (!group.exec(text)) break;
        scan.lastIndex = groupEnd(text, group.lastIndex, 1);
      }
      continue;
    }
    if (/^(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|def|gdef)$/.test(command)) {
      const head = /def$/.test(command) ? definition : declaration;
      head.lastIndex = scan.lastIndex;
      if (!head.exec(text)) { yield { command: 'indirect', ...site }; continue; }
      const start = head.lastIndex;
      const index = groupEnd(text, start, 1);
      if (/\\(?:input|include|includegraphics|begin)\b/.test(text.slice(start, index)))
        yield { command: 'indirect', ...site };
      scan.lastIndex = index;
      continue;
    }
    if (!/^(?:input|include|subfile|import|subimport|includeonly|includegraphics|graphicspath|DeclareGraphicsExtensions|begin|end|caption|captionof|label|appendix|item)$/.test(command)) continue;
    argument.lastIndex = scan.lastIndex;
    const value = argument.exec(text);
    if (value) scan.lastIndex = argument.lastIndex;
    yield { command, arg: value?.[1].trim(), ...site };
  }
}

function auditContributions(text: string, report: (code: string, line: number, message: string) => void) {
  const cue = /\b(?:contributions?|main\s+findings|threefold)\b|贡献/i;
  let list: { kind: string; line: number; depth: number; items: Token[] } | undefined;
  for (const token of tokens(text)) {
    if (token.command === 'begin' && lists.has(token.arg ?? '')) {
      if (list) list.depth++;
      else if (cue.test(text.slice(Math.max(0, token.index - 300), token.index)))
        list = { kind: token.arg!, line: token.line, depth: 1, items: [] };
    } else if (list && token.command === 'item' && list.depth === 1) list.items.push(token);
    else if (list && token.command === 'end' && lists.has(token.arg ?? '') && !--list.depth) {
      if (list.items.length !== 3)
        report('contribution_count', list.line, 'Use three statements in the identifiable contribution list.');
      for (const item of list.items) {
        if (list.kind === 'description' || /^\\item\s*(?:\[|\\(?:textbf|emph)\s*\{[^{}]*[:：]\}|\\(?:textbf|emph)\s*\{[^{}]*\}\s*[:：])/.test(text.slice(item.index, item.index + 180)))
          report('contribution_heading', item.line, 'State this contribution without a category heading.');
      }
      return;
    }
  }
}

function missing(error: unknown) {
  return (error as { statusCode?: number })?.statusCode === 404 || (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

export async function writingCheck(binding: Binding, { projectId, targetId }: { projectId: string; targetId: string }) {
  safeId(targetId);
  await assertBindingWorkspace(binding);
  const root = await scopedPaperRoot(binding, projectId);
  const manifest = await readBytes(root, 'project.json', 256 * 1024);
  let project: { id: string; trashed?: boolean; targets: { id: string; main: string }[] };
  try { project = JSON.parse(manifest.toString()); }
  catch { throw new HttpError(422, 'Invalid paper configuration.'); }
  if (project?.id !== projectId || !Array.isArray(project.targets)) throw new HttpError(422, 'Invalid paper configuration.');
  if (project.trashed) throw new HttpError(404, 'Paper is in the trash.');
  const target = project.targets.find(item => item?.id === targetId);
  if (!target) throw new HttpError(404, 'Unknown compile target.');
  const main = typeof target.main === 'string' ? literal(target.main) : undefined;
  if (!main || !main.endsWith('.tex')) throw new HttpError(422, 'The target has no accessible TeX entry.');
  const common = { projectId, targetId, checkedTexHashScope: 'readable-reachable-tex' as const };
  if (!main.startsWith('manuscript/')) return {
    ...common, status: 'not_applicable' as const, checkedTexHash: null, filesChecked: 0, issues: [],
    uncovered: ['The selected target is outside the manuscript directory.'],
  };
  const base = path.dirname(main);
  const floatPrefix = 'manuscript/tab_and_fig/';
  const issues: Issue[] = [];
  const uncovered = new Set([
    'Contribution meaning and prose form, rendered float order and appearance, and figure contents.',
    'Table semantics and values, citations, underlying evidence, venue requirements, and compilation.',
  ]);
  const checked: { path: string; hash: string }[] = [];
  const visited = new Set<string>();
  const stack = new Set<string>();
  const labels = new Set<string>();
  const assets = new Map<string, boolean>();
  const entries: { index: number; line: number }[] = [];
  let totalBytes = 0, inputCount = 0, partial = false, appendix = false, graphicsSearch = false;
  let includeOnly: Set<string> | undefined;

  function omit(reason: string) { uncovered.add(reason); partial = true; }
  function report(code: string, file: string, line: number, message: string) {
    if (issues.length >= 40) omit('Additional findings exceeded the report limit.');
    else issues.push({ code, path: file, line, message });
  }
  async function checkImage(name: string | undefined, file: string, line: number) {
    const local = name && literal(name, base);
    if (!local || (path.extname(local) && !imageExtensions.includes(path.extname(local).toLowerCase()))) {
      omit('Dynamic or unsupported graphic references require manual checking.');
      report('graphic_path', file, line, 'Use a literal local final asset in tab_and_fig/.');
      return;
    }
    if (!local.startsWith(floatPrefix)) report('graphic_path', file, line, 'Place final assets in tab_and_fig/ and reference that path explicitly.');
    const candidates = path.extname(local) ? [local] : imageExtensions.map(ext => local + ext);
    for (const candidate of candidates) {
      if (assets.get(candidate)) return;
      if (assets.has(candidate)) continue;
      if (assets.size >= 384) { omit('Graphic lookups exceeded the check limit.'); return; }
      try {
        await withBoundedFile(root, candidate, 64 * 1024 * 1024, async () => undefined);
        assets.set(candidate, true);
        return;
      } catch (error) {
        if (!missing(error)) {
          omit('Some graphic assets could not be safely accessed.');
          report('graphic_unavailable', file, line, 'Verify that the referenced graphic is an accessible regular file.');
          return;
        }
        assets.set(candidate, false);
      }
    }
    if (!graphicsSearch) report('graphic_missing', file, line, 'Verify the file name at the literal graphic path.');
  }

  async function visit(file: string, caller: string, line: number) {
    if (stack.has(file)) { report('input_cycle', caller, line, 'This input forms a cycle.'); return; }
    if (visited.has(file)) {
      if (file.startsWith(floatPrefix)) report('float_reused', caller, line, 'This standalone float is already in the target input chain.');
      return;
    }
    if (visited.size >= 128 || totalBytes >= 12 * 1024 * 1024 || stack.size > 32) {
      omit('The reachable TeX graph exceeded file, size or depth limits.');
      return;
    }
    visited.add(file);
    let source;
    try { source = await readPaperText(root, file); }
    catch (error) {
      if ((error as { statusCode?: number }).statusCode === 409) throw error;
      omit('Some referenced TeX files were not available for checking.');
      report(missing(error) ? 'input_missing' : 'input_unavailable', caller, line,
        missing(error) ? 'Verify the file name for this missing TeX input.' : 'The referenced TeX file could not be read safely.');
      return;
    }
    checked.push({ path: file, hash: source.hash });
    totalBytes += source.size;
    stack.add(file);
    const text = activeTex(source.content.replace(/\r\n?/g, '\n'));
    const dedicated = file.startsWith(floatPrefix);
    let active: { kind: string; line: number; caption: boolean; label: boolean } | undefined;
    let count = 0;
    for (const { command, arg, line } of tokens(text)) {
      if (command === 'end' && arg === 'document') break;
      if (command === 'appendix' || (command === 'begin' && arg === 'appendices')) appendix = true;
      if (command === 'graphicspath' || command === 'DeclareGraphicsExtensions') graphicsSearch = true;
      if (/^(?:conditional|indirect|subfile|import|subimport|includeonly|graphicspath|DeclareGraphicsExtensions)$/.test(command))
        omit('Conditional, indirect and package-specific paths require manual review.');
      if (command === 'includeonly') includeOnly = new Set(arg?.split(',').map(item => item.trim().replace(/\.tex$/, '')));
      if (command === 'input' || command === 'include') {
        if (++inputCount > 512) { omit('The TeX input count exceeded the check limit.'); break; }
        if (command === 'include' && includeOnly && !includeOnly.has(arg?.replace(/\.tex$/, '') ?? '')) continue;
        const name = arg && (path.extname(arg) ? arg : arg + '.tex');
        const input = name && literal(name, base);
        if (!input || !input.startsWith('manuscript/') || !input.endsWith('.tex')) {
          omit('Dynamic, non-TeX or protected input was skipped.');
          report('input_path', file, line, 'Use a literal local TeX input within the manuscript.');
          continue;
        }
        const section = sections.indexOf(path.relative('manuscript', input));
        if (section >= 0) {
          entries.push({ index: section, line: file === main ? line : 1 });
          if (file !== main || command !== 'input') report('section_input', file, line, 'Input the numbered section directly from the configured entry.');
        }
        if (input.startsWith(floatPrefix) && (file === main || command !== 'input'))
          report('float_input', file, line, 'Input the standalone float from the relevant section or appendix.');
        await visit(input, file, line);
      }
      if (command === 'begin' && floats.has(arg ?? '')) {
        count++;
        if (!dedicated) report('inline_float', file, line, 'Move this table or figure to its own TeX file in tab_and_fig/.');
        if (active) report('float_nested', file, line, 'Keep one complete table or figure per float file.');
        active = { kind: arg!, line, caption: false, label: false };
      }
      if (command === 'caption' && active) active.caption = true;
      if (command === 'label' && arg && !/[\\{}#$]/.test(arg)) {
        if (active) active.label = true;
        if (labels.has(arg)) report('duplicate_label', file, line, 'This label already appears in reachable source.');
        labels.add(arg);
      }
      if (command === 'end' && active && active.kind === arg) {
        if (dedicated && (!active.caption || !active.label)) report('float_metadata', file, active.line, 'Give this float a caption and a unique label inside its environment.');
        active = undefined;
      }
      if (!dedicated && (command === 'includegraphics' || command === 'captionof' || (command === 'begin' && tables.has(arg ?? ''))))
        report('inline_float_content', file, line, 'Move the image or table body to a dedicated tab_and_fig/ TeX file.');
      if (command === 'includegraphics') await checkImage(arg, file, line);
    }
    if (active) report('float_unclosed', file, active.line, 'Close this table or figure in the same file.');
    if (dedicated && count !== 1) report('float_count', file, 1, 'Keep one complete table or figure in this float file.');
    if (path.relative('manuscript', file) === sections[1])
      auditContributions(text, (code, line, message) => report(code, file, line, message));
    stack.delete(file);
  }

  await visit(main, main, 1);
  if (checked.length) {
    const seen = new Set<number>();
    let preceding = -1;
    for (const { index, line } of entries) {
      if (seen.has(index)) report('section_duplicate', main, line, 'Input this numbered section once.');
      else if (index < preceding) report('section_order', main, line, 'Input the numbered sections in order, followed by the appendix.');
      seen.add(index);
      preceding = index;
    }
    if (!seen.size && !partial) report('legacy_layout', main, 1, 'The target has no numbered sections. Existing manuscripts can keep their current structure.');
    else if (!partial) {
      const absent = sections.filter((_, index) => !optional.has(index) && !seen.has(index));
      if (absent.length) report('sections_missing', main, 1, 'Connect the missing numbered sections: ' + absent.join(', '));
    }
    if (seen.has(8) && !appendix && !partial) report('appendix_marker', main, 1, 'Mark the appendix with an appendix command or environment.');
  }
  if (!(await readBytes(root, 'project.json', 256 * 1024)).equals(manifest))
    throw new HttpError(409, 'The configured target changed during the check.');
  return {
    ...common,
    status: partial ? 'partial' as const : issues.length ? 'issues' as const : 'ok' as const,
    checkedTexHash: checked.length ? fingerprint(checked.sort((a, b) => a.path.localeCompare(b.path, 'en'))) : null,
    filesChecked: checked.length, issues, uncovered: [...uncovered],
  };
}
