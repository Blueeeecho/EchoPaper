export interface ParsedBibEntry {
  key: string;
  type: string;
  fields: Record<string, string>;
  raw: string;
  start: number;
  end: number;
  line: number;
}

export interface ParseBibOptions {
  rejectDuplicateFields?: boolean;
  maxEntries?: number;
}

export function normalizeDoi(value: string | undefined): string {
  if (!value) return '';
  return value
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\/+/i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[.,;)\]]+$/, '')
    .toLowerCase();
}

export function stripBibMarkup(value: string): string {
  return value
    .replace(/[{}]/g, '')
    .replace(/\\(?:textit|textbf|emph|textrm|texttt)\b/g, '')
    .replace(/\\([&%_$#])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function skipWs(text: string, start: number): number {
  let i = start;
  while (i < text.length) {
    if (/\s/.test(text[i])) { i++; continue; }
    if (text[i] === '%') {
      const next = text.indexOf('\n', i);
      i = next < 0 ? text.length : next + 1;
      continue;
    }
    break;
  }
  return i;
}

const FIELD_NAME_RE = /([A-Za-z][A-Za-z0-9_-]*)\s*=\s*/y;
const ENTRY_HEAD_RE = /@([A-Za-z]+)\s*([{(])/y;

function parseFields(body: string, rejectDuplicateFields = false): { values: Record<string, string>; error?: string } {
  const values: Record<string, string> = Object.create(null);
  let i = 0;
  while (i < body.length) {
    i = skipWs(body, i);
    while (body[i] === ',') i = skipWs(body, i + 1);
    if (i >= body.length) break;
    FIELD_NAME_RE.lastIndex = i;
    const match = FIELD_NAME_RE.exec(body);
    if (!match) return { values, error: '字段格式无效' };
    const name = match[1].toLowerCase();
    if (rejectDuplicateFields && Object.hasOwn(values, name)) return { values, error: `字段 ${name} 重复` };
    i = FIELD_NAME_RE.lastIndex;
    const parts: string[] = [];
    for (;;) {
      i = skipWs(body, i);
      if (i >= body.length) return { values, error: `字段 ${name} 缺少值` };
      if (body[i] === '{') {
        const start = ++i;
        let depth = 1;
        while (i < body.length && depth) {
          if (body[i] === '\\') { i += 2; continue; }
          if (body[i] === '{') depth++;
          else if (body[i] === '}') depth--;
          i++;
        }
        if (depth) return { values, error: `字段 ${name} 大括号未闭合` };
        parts.push(body.slice(start, i - 1));
      } else if (body[i] === '"') {
        const start = ++i;
        let braces = 0;
        let closed = false;
        while (i < body.length) {
          const c = body[i];
          if (c === '\\') { i += 2; continue; }
          if (c === '{') braces++;
          else if (c === '}') braces--;
          if (braces < 0) return { values, error: `字段 ${name} 大括号不匹配` };
          if (c === '"' && !braces) { closed = true; break; }
          i++;
        }
        if (!closed) return { values, error: `字段 ${name} 引号未闭合` };
        parts.push(body.slice(start, i));
        i++;
      } else {
        const start = i;
        while (i < body.length && !/[\s,#]/.test(body[i])) i++;
        const bare = body.slice(start, i);
        if (!bare || /[{}()="\\]/.test(bare)) return { values, error: `字段 ${name} 的值无效` };
        parts.push(bare);
      }
      i = skipWs(body, i);
      if (body[i] === '#') { i++; continue; }
      break;
    }
    values[name] = parts.join('');
    if (i < body.length && body[i] !== ',') return { values, error: `字段 ${name} 后缺少逗号` };
  }
  return { values };
}

export function parseBibTeXBlocks(
  content: string,
  file = 'references.bib',
  options: ParseBibOptions = {},
): { entries: ParsedBibEntry[]; warnings: string[]; hasMacros: boolean } {
  const entries: ParsedBibEntry[] = [];
  const warnings: string[] = [];
  const maxEntries = options.maxEntries ?? 20000;
  let hasMacros = false;
  let cursor = 0;
  let accounted = 0;
  let line = 1;
  while (cursor < content.length) {
    if (content[cursor] === '%') {
      const next = content.indexOf('\n', cursor);
      cursor = next < 0 ? content.length : next + 1;
      continue;
    }
    if (content[cursor] !== '@') { cursor++; continue; }
    ENTRY_HEAD_RE.lastIndex = cursor;
    const match = ENTRY_HEAD_RE.exec(content);
    if (!match) { cursor++; continue; }
    const start = cursor;
    const type = match[1].toLowerCase();
    const curly = match[2] === '{';
    const baseline = curly ? 1 : 0;
    line += (content.slice(accounted, start).match(/\n/g) || []).length;
    accounted = start;
    const entryLine = line;
    let i = ENTRY_HEAD_RE.lastIndex;
    let braces = baseline;
    let quoted = false;
    let closed = false;
    const bodyStart = i;
    while (i < content.length) {
      const c = content[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '%' && type !== 'comment' && !quoted && braces === baseline) {
        const next = content.indexOf('\n', i);
        i = next < 0 ? content.length : next + 1;
        continue;
      }
      if (c === '"' && type !== 'comment' && braces === baseline) quoted = !quoted;
      if (c === '{') braces++;
      else if (c === '}') {
        if (braces > baseline) braces--;
        else if (curly && !quoted) { closed = true; break; }
        else { warnings.push(`${file}:${entryLine} BibTeX 大括号不匹配`); return { entries, warnings, hasMacros }; }
      } else if (c === ')' && !curly && !quoted && braces === 0) {
        closed = true;
        break;
      }
      i++;
    }
    cursor = i + 1;
    if (!closed || quoted || braces !== baseline) {
      warnings.push(`${file}:${entryLine} BibTeX 条目未闭合`);
      break;
    }
    if (['preamble', 'string'].includes(type)) { hasMacros = true; continue; }
    if (type === 'comment') continue;
    const body = content.slice(bodyStart, i);
    const comma = body.indexOf(',');
    if (comma < 0) { warnings.push(`${file}:${entryLine} BibTeX 缺少引用键或字段分隔符`); continue; }
    const key = body.slice(0, comma).trim();
    if (!key || /[\s{}(),#=%"\\]/.test(key)) { warnings.push(`${file}:${entryLine} 存在无效引用键`); continue; }
    const parsed = parseFields(body.slice(comma + 1), options.rejectDuplicateFields);
    if (parsed.error) { warnings.push(`${file}:${entryLine} ${parsed.error}`); continue; }
    entries.push({ key, type, fields: parsed.values, raw: content.slice(start, cursor), start, end: cursor, line: entryLine });
    if (entries.length >= maxEntries) {
      warnings.push(`文献条目达到 ${maxEntries} 上限，请拆分导入。`);
      break;
    }
  }
  return { entries, warnings, hasMacros };
}

export function isPreprintBibEntry(entry: Pick<ParsedBibEntry, 'type' | 'fields'>): boolean {
  const f = entry.fields;
  const venue = `${f.journal || ''} ${f.booktitle || ''} ${f.howpublished || ''} ${f.note || ''} ${f.url || ''} ${f.doi || ''}`;
  if (f.eprint || /arxiv/i.test(f.archiveprefix || '')) {
    const hasPublishedVenue = Boolean(
      (f.booktitle && !/arxiv|preprint/i.test(f.booktitle))
      || (f.journal && !/arxiv|preprint|corr/i.test(f.journal)),
    );
    return !hasPublishedVenue;
  }
  if (/10\.48550\/arxiv/i.test(f.doi || '')) return true;
  if (/\b(?:arxiv|corr|preprint)\b/i.test(venue)) {
    const hasPublishedVenue = Boolean(
      (f.booktitle && !/arxiv|preprint|corr/i.test(f.booktitle))
      || (f.journal && !/arxiv|preprint|corr/i.test(f.journal)),
    );
    return !hasPublishedVenue;
  }
  return false;
}

export function localBibIntegrityIssues(entry: ParsedBibEntry): string[] {
  const issues: string[] = [];
  const f = entry.fields;
  if (!stripBibMarkup(f.title || '')) issues.push('缺少标题 (title)');
  if (!stripBibMarkup(f.author || '') && !stripBibMarkup(f.editor || '')) issues.push('缺少作者 (author)');
  const year = stripBibMarkup(f.year || f.date || '');
  if (!year) issues.push('缺少发表年份 (year)');
  else if (!/^(?:19|20)\d{2}/.test(year)) issues.push(`年份格式异常：${year}`);
  if (entry.type === 'inproceedings' && !stripBibMarkup(f.booktitle || '')) {
    issues.push('会议条目缺少 booktitle');
  }
  if (entry.type === 'article' && !stripBibMarkup(f.journal || '')) {
    issues.push('期刊条目缺少 journal');
  }
  for (const field of ['title', 'booktitle', 'journal', 'author']) {
    const val = f[field] || '';
    if (/(?<!\\)[&%]/.test(val)) issues.push(`${field} 含未转义的 & 或 %`);
  }
  if (f.doi && !/^10\.\d{4,9}\/\S+$/.test(normalizeDoi(f.doi))) {
    issues.push(`DOI 格式异常：${f.doi}`);
  }
  return issues;
}
