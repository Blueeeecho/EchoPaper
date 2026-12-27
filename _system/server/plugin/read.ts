import fs from 'node:fs/promises';
import { fingerprint, sourceFiles, targetSource } from '../compile-utils.ts';
import { isPortable, paperIds, workspaceKey } from '../layout.ts';
import { extractManuscriptTitle } from '../manuscript-title.ts';
import { isPreprintBibEntry, localBibIntegrityIssues, normalizeDoi, parseBibTeXBlocks, stripBibMarkup } from '../bibtex.ts';
import { assertNoSymlinks, HttpError, projectId, registeredRoot } from '../security.ts';
import { hash } from '../storage.ts';
import { RESEARCH_BASIS_PATH, RESEARCH_BASIS_TEMPLATE } from '../../shared/research-basis.ts';
import { normalizeStage, type Project } from '../../shared/types.ts';
import { MAX_TEXT, TEXT_EXTENSION, paperPath, readBytes, readPaperText, textPath, writablePaperPath } from './paths.ts';
import type { Binding } from './profile.ts';
import { installedWritingGuide } from './writing.ts';

export { paperPath, readBytes, readPaperText, withBoundedFile } from './paths.ts';

const MAX_VISITED = 10_000;
const MAX_FILES = 500;
const MAX_SCAN = 24 * 1024 * 1024;
const status = (error: unknown) => (error as HttpError | undefined)?.statusCode;
const missing = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT' || status(error) === 404;

async function manifest(workspace: string, id: string) {
  const root = await registeredRoot(workspace, id);
  const bytes = await readBytes(root, 'project.json', 256 * 1024);
  let project: PaperSettings;
  try { project = JSON.parse(bytes.toString('utf8')); }
  catch { throw new HttpError(422, '论文配置格式无效。'); }
  if (project?.id !== id || !Array.isArray(project.targets)) throw new HttpError(422, '论文配置与项目编号不一致，或缺少编译目标列表。');
  if (project.trashed) throw new HttpError(404, '论文不存在或已移入回收站。');
  return { root, project, manifestHash: hash(bytes) };
}

type PaperSettings = Project & { titleMode?: 'auto' | 'custom' };

type TextFile = Awaited<ReturnType<typeof readPaperText>>;
type Grants = Pick<Binding, 'allowWrite' | 'allowBuild' | 'authoring'>;

async function summarize(root: string, project: PaperSettings, grants?: Grants, documents?: Map<string, TextFile>) {
  const targets = project.targets.slice(0, 30).filter(target => typeof target?.main === 'string');
  const main = targets.find(target => target.id === 'main' && target.main.startsWith('manuscript/')) ??
    targets.find(target => target.main.startsWith('manuscript/'));
  let manuscriptTitle: string | undefined;
  if (main && project.titleMode !== 'custom') {
    const document = documents?.get(main.main) ?? await readPaperText(root, main.main).catch(() => undefined);
    if (document) manuscriptTitle = extractManuscriptTitle(document.content);
  }
  const title = typeof project.title === 'string' ? project.title.slice(0, 1000) : '';
  return {
    id: project.id,
    title: manuscriptTitle || title || project.id,
    ...(grants?.authoring && manuscriptTitle && title && title !== manuscriptTitle ? {storedTitle: title} : {}),
    stage: normalizeStage(project.stage),
    updatedAt: typeof project.updatedAt === 'string' ? project.updatedAt.slice(0, 80) : '',
    archived: Boolean(project.archived),
    permissions: {
      allowWrite: !project.archived && grants?.allowWrite === true,
      allowBuild: !project.archived && grants?.allowBuild === true,
    },
  };
}

export async function listPapers(workspace: string, allowed?: string[], grants?: Grants) {
  const candidates: string[] = [];
  let truncated = false;
  if (allowed !== undefined) {
    candidates.push(...new Set(allowed.slice(0, MAX_FILES).map(projectId)));
    truncated = allowed.length > MAX_FILES;
  } else if (isPortable(workspace)) {
    const ids = await paperIds(workspace);
    candidates.push(...ids.slice(0, MAX_FILES));
    truncated = ids.length > MAX_FILES;
  } else {
    try {
      const papers = await assertNoSymlinks(workspace, 'papers');
      let visited = 0;
      for await (const entry of await fs.opendir(papers)) {
        if (++visited > MAX_VISITED || candidates.length >= MAX_FILES) { truncated = true; break; }
        if (entry.isDirectory() && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(entry.name)) candidates.push(entry.name);
      }
    } catch (error) {
      if (!missing(error)) throw error;
    }
  }
  const papers: Awaited<ReturnType<typeof summarize>>[] = [];
  for (const id of candidates) {
    try {
      const { root, project } = await manifest(workspace, id);
      papers.push(await summarize(root, project, grants));
    } catch (error) {
      if (!missing(error) && ![403, 413, 415, 422].includes(status(error) ?? 0)) throw error;
    }
  }
  papers.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  return { papers, truncated };
}

async function scanFiles(root: string, accept: (file: string) => boolean = () => true, scanLimit = MAX_SCAN) {
  const documents = new Map<string, TextFile>();
  let visited = 0;
  let scannedBytes = 0;
  let truncated = false;
  let stop = false;
  async function walk(prefix = '') {
    const dir = await assertNoSymlinks(root, prefix);
    for await (const entry of await fs.opendir(dir)) {
      if (++visited > MAX_VISITED || documents.size >= MAX_FILES) { truncated = stop = true; break; }
      let file: string;
      try { file = paperPath(prefix ? `${prefix}/${entry.name}` : entry.name); }
      catch { continue; }
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile() && TEXT_EXTENSION.test(file) && accept(file)) {
        try {
          const text = await readPaperText(root, file);
          scannedBytes += text.size;
          if (scannedBytes > scanLimit) { truncated = stop = true; break; }
          documents.set(file, text);
        } catch (error) {
          if (status(error) === 413) { truncated = true; continue; }
          if (![403, 415].includes(status(error) ?? 0)) throw error;
        }
      }
      if (stop) break;
    }
  }
  await walk();
  return { documents: new Map([...documents].sort(([a], [b]) => a.localeCompare(b))), truncated };
}

export async function paperContext(workspace: string, id: string, grants?: Grants) {
  const { root, project, manifestHash } = await manifest(workspace, id);
  const { documents, truncated } = await scanFiles(root);
  const targets = [];
  for (const configured of project.targets.slice(0, 30)) {
    if (!configured || typeof configured.id !== 'string' || typeof configured.main !== 'string') continue;
    const target = { id: configured.id.slice(0, 80), main: '', label: typeof configured.label === 'string' ? configured.label.slice(0, 100) : '' };
    try {
      projectId(configured.id);
      target.main = textPath(configured.main);
      const main = documents.get(target.main) ?? await readPaperText(root, target.main);
      const source = await targetSource(workspace, id, target.id);
      if (source.target.main !== target.main) throw new HttpError(409, '读取期间编译目标已变化，请刷新论文上下文。');
      const files = await sourceFiles(source.sourceDirectory, source.main, { strict: true });
      const capturedMain = files.find(file => file.path === source.main);
      if (!capturedMain) throw new HttpError(404, '编译主文件不可用。');
      if (capturedMain.hash !== main.hash) throw new HttpError(409, '读取期间编译主文件已变化，请刷新论文上下文。');
      targets.push({ ...target, sourceHash: fingerprint(files), sourceState: 'available' as const });
    } catch (error) {
      if (status(error) === 409) throw error;
      // A valid-looking target can still be a private outline or a blocked link.
      if (status(error) === 403) target.main = '';
      targets.push({ ...target, sourceHash: null, sourceState: missing(error) ? 'missing' as const : 'unavailable' as const });
    }
  }
  const summary = await summarize(root, project, grants, documents);
  let researchBasis: { path: string; state: 'present' | 'template' | 'missing' | 'unavailable'; hash?: string } = {
    path: RESEARCH_BASIS_PATH, state: 'missing',
  };
  try {
    const basis = documents.get(RESEARCH_BASIS_PATH) ?? await readPaperText(root, RESEARCH_BASIS_PATH);
    researchBasis = { path: RESEARCH_BASIS_PATH, hash: basis.hash, state:
      !basis.content.trim() || basis.content.replace(/\r\n/g, '\n').trim() === RESEARCH_BASIS_TEMPLATE.trim() ? 'template' : 'present' };
  } catch (error) {
    if (status(error) === 409) throw error;
    if (!missing(error)) researchBasis.state = 'unavailable';
  }
  if (hash(await readBytes(root, 'project.json', 256 * 1024)) !== manifestHash)
    throw new HttpError(409, '读取期间论文配置已变化，请重新读取。');

  const files = [...documents.values()].map(({ path, size }) => {
    let writable = summary.permissions.allowWrite;
    if (writable) {
      try { writablePaperPath(path); } catch { writable = false; }
    }
    return { path, size, writable };
  });
  return { ...summary, projectId: id, workspaceKey:workspaceKey(workspace), manifestHash, targets, researchBasis, writingGuide:await installedWritingGuide(), files,
    truncated: truncated || project.targets.length > 30 };
}

function positive(value: unknown, fallback: number, max: number) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > max) throw new HttpError(400, '行号、列号或结果上限无效。');
  return value as number;
}

export async function readPaper(workspace: string, id: string, input: {
  path: string; startLine?: number; endLine?: number; startColumn?: number; expectedHash?: string;
}) {
  const { root } = await manifest(workspace, id);
  const { path, hash: digest, content: full } = await readPaperText(root, input.path);
  if (input.expectedHash !== undefined && input.expectedHash !== digest)
    throw new HttpError(409, '文件版本已变化，请从头重新读取并比较。');
  const lines = full.split('\n');
  const startLine = positive(input.startLine, 1, MAX_TEXT + 1);
  const startColumn = positive(input.startColumn, 1, MAX_TEXT + 1);
  const endRequested = positive(input.endLine, lines.length, MAX_TEXT + 1);
  if (input.endLine !== undefined && endRequested < startLine) throw new HttpError(400, '结束行不得早于开始行。');
  if (startLine > lines.length) throw new HttpError(416, '开始行超出文件范围。');
  const first = lines[startLine - 1];
  if (startColumn > Math.max(first.length, 1)) throw new HttpError(416, '开始列超出行范围。');
  if (/[\uDC00-\uDFFF]/.test(first.charAt(startColumn - 1))) throw new HttpError(400, '开始列不能拆分 Unicode 字符。');
  const end = Math.min(endRequested, lines.length, startLine + 399);
  const selected: string[] = [];
  let remaining = 24_000;
  let clipped = false;
  for (let line = startLine; line <= end; line++) {
    const text = line === startLine ? first.slice(startColumn - 1) : lines[line - 1];
    if (text.length > remaining && selected.length) break;
    if (text.length > remaining) {
      selected.push(text.slice(0, remaining).replace(/[\uD800-\uDBFF]$/, ''));
      clipped = true;
      break;
    }
    selected.push(text);
    remaining -= text.length + 1;
    if (remaining < 0) break;
  }
  const endLine = startLine + selected.length - 1;
  // A complete requested range may still omit other lines. Continue a clipped
  // first line at its exact UTF-16 boundary, pinning every page to this version.
  const truncated = clipped || endLine < Math.min(lines.length, endRequested);
  const complete = startLine === 1 && startColumn === 1 && endLine === lines.length && !clipped;
  const next = truncated ? {
    projectId: id, path, expectedHash: digest,
    startLine: clipped ? endLine : endLine + 1,
    startColumn: clipped ? startColumn + selected[0].length : 1,
    ...(input.endLine === undefined ? {} : { endLine: input.endLine }),
  } : undefined;
  return { projectId: id, path, hash: digest, totalLines: lines.length, startLine, startColumn, endLine,
    content: selected.join('\n'), truncated, complete, lineClipped: clipped, next };
}

export async function searchPaper(workspace: string, id: string, input: { query: string; limit?: number }) {
  if (typeof input.query !== 'string' || !input.query.trim() || input.query.length > 200 || /[\r\n\0]/.test(input.query))
    throw new HttpError(400, '请输入单行搜索词，最多 200 个字符。');
  const query = input.query.trim().toLowerCase();
  const limit = positive(input.limit, 30, 100);
  const { root } = await manifest(workspace, id);
  const scan = await scanFiles(root);
  const matches: { path: string; line: number; text: string; hash: string }[] = [];
  for (const file of scan.documents.values()) {
    for (const [line, raw] of file.content.split('\n').entries()) {
      const index = raw.toLowerCase().indexOf(query);
      if (index < 0) continue;
      if (matches.length === limit) return { projectId: id, matches, truncated: true };
      const offset = Math.max(0, index - 100);
      const snippet = raw.slice(offset, offset + 400).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '');
      matches.push({ path: file.path, line: line + 1, text: (offset ? '…' : '') + snippet + (offset + 400 < raw.length ? '…' : ''), hash: file.hash });
    }
  }
  return { projectId: id, matches, truncated: scan.truncated };
}

export async function auditCitations(workspace: string, id: string) {
  const { root } = await manifest(workspace, id);
  const auditFile = (file: string) => file.startsWith('manuscript/') && /\.(tex|bib)$/i.test(file);
  const scanLimit = 6 * 1024 * 1024;
  const scan = await scanFiles(root, auditFile, scanLimit);
  const defined = new Map<string, number>();
  const cited = new Map<string, number>();
  const definitions: { file: string; entry: ReturnType<typeof parseBibTeXBlocks>['entries'][number] }[] = [];
  const citations: { file: string; key: string; line: number }[] = [];
  const warnings: string[] = [];
  for (const { path: file, content } of scan.documents.values()) {
    if (/\.bib$/i.test(file)) {
      const parsed = parseBibTeXBlocks(content, file);
      warnings.push(...parsed.warnings);
      for (const entry of parsed.entries) {
        definitions.push({ file, entry });
        defined.set(entry.key, (defined.get(entry.key) ?? 0) + 1);
      }
      continue;
    }
    const code = content.replace(/(?<!\\)%[^\r\n]*/g, '');
    let line = 1;
    let previous = 0;
    for (const match of code.matchAll(/\\([a-z]*cite[a-z]*)\*?(?:\s*\[[^\]]*\]){0,2}\s*\{([^{}]+)\}/gi)) {
      line += (code.slice(previous, match.index).match(/\n/g) ?? []).length;
      previous = match.index;
      for (const raw of match[2].split(',')) {
        const key = raw.trim();
        if (!key || (key === '*' && match[1] === 'nocite')) continue;
        if (citations.length >= 30_000) throw new HttpError(413, '引文数量超过离线核查上限。');
        cited.set(key, (cited.get(key) ?? 0) + 1);
        citations.push({ file, key, line });
      }
    }
  }
  const missing = new Map<string, typeof citations[number]>();
  for (const citation of citations) {
    if (!defined.has(citation.key)) missing.set(JSON.stringify([citation.file, citation.key, citation.line]), citation);
  }
  const cap = (value: string) => value.slice(0, 400);
  let issues = 0;
  let uncitedEntries = 0;
  const entries = definitions.flatMap(({ file, entry }, index) => {
    const findings = localBibIntegrityIssues(entry);
    if ((defined.get(entry.key) ?? 0) > 1) findings.push(`引用键 ${cap(entry.key)} 重复出现`);
    const citedCount = cited.get(entry.key) ?? 0;
    if (findings.length) issues++;
    if (!citedCount) uncitedEntries++;
    if (index >= 100) return [];
    return [{ file, key: cap(entry.key), line: entry.line, title: cap(stripBibMarkup(entry.fields.title ?? '')),
      author: cap(stripBibMarkup(entry.fields.author || entry.fields.editor || '')),
      year: cap(stripBibMarkup(entry.fields.year || entry.fields.date || '')), doi: normalizeDoi(entry.fields.doi)?.slice(0, 400),
      citedCount, isPreprint: isPreprintBibEntry(entry), status: 'local_only' as const, issues: findings.map(cap) }];
  });
  const rechecked = await scanFiles(root, auditFile, scanLimit);
  if (scan.truncated !== rechecked.truncated || scan.documents.size !== rechecked.documents.size ||
      [...scan.documents].some(([file, captured]) => rechecked.documents.get(file)?.hash !== captured.hash))
    throw new HttpError(409, '引用核查期间论文源码已变化，请重新核查。');
  return { projectId: id, checkedAt: new Date().toISOString(), online: false,
    entries, missingCitations: [...missing.values()].slice(0, 100).map(citation => ({ ...citation, key: cap(citation.key) })),
    warnings: warnings.slice(0, 50).map(cap), scanTruncated: scan.truncated,
    summary: { total: definitions.length, missingCitations: missing.size, issues, uncitedEntries,
      verified: 0, preprintUpgradable: 0, retracted: 0, unverified: 0 },
    boundary: '离线审计检查 manuscript/ 内的 BibTeX 语法、重复键、正文引用覆盖和本地元数据完整性。',
    truncated: scan.truncated || definitions.length > 100 || missing.size > 100 || warnings.length > 50 };
}

export async function traceEvidence(workspace: string, id: string, input: { path: string }, topic?: string) {
  const { root } = await manifest(workspace, id);
  const document = await readPaperText(root, input.path);
  const { tracePaperEvidence } = await import('./evidence.ts');
  return tracePaperEvidence(workspace, root, id, document.path, document.hash, topic);
}
