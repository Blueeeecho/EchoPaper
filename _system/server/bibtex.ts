import type { PaperBibliography, VenueStatus } from '../shared/literature-types.ts';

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

const CITEKEY_STOPWORDS = new Set([
  'a', 'an', 'the', 'of', 'in', 'on', 'for', 'to', 'with', 'via', 'from', 'into', 'by', 'at', 'as', 'and', 'or',
  'towards', 'toward', 'using', 'based', 'when', 'how', 'why', 'what', 'which', 'are', 'is', 'be', 'can', 'do',
  'study', 'paper', 'survey', 'review', 'approach', 'method', 'framework', 'system', 'learning', 'improving',
]);

const FIELD_ORDER = [
  'author', 'title', 'booktitle', 'journal', 'year', 'volume', 'number', 'pages',
  'publisher', 'doi', 'eprint', 'archiveprefix', 'primaryclass', 'url', 'note',
];

const KNOWN_ACRONYMS = /\b(?:[A-Z]{2,}[0-9a-z]*|[A-Z][a-z]+[A-Z][A-Za-z0-9]*|arXiv|LoRA|RoPE|NeRF|ResNet|ViT|CLIP|DeBERTa|RoBERTa|LLaMA|ChatGPT|DeepSeek|Qwen|Claude|Gemini|OpenAI|PyTorch|LaTeX|BibTeX|AutoGen|LangGraph|Fastify)\b/g;

export function normalizeDoi(value: string | undefined): string {
  if (!value) return '';
  return value
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\/+/i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[.,;)\]]+$/, '')
    .toLowerCase();
}

export function isValidModernArxivYymm(yymm: string): boolean {
  const yy = Number(yymm.slice(0, 2));
  const mm = Number(yymm.slice(2, 4));
  return yy >= 7 && yy <= 39 && mm >= 1 && mm <= 12;
}

export function normalizeArxivId(value: string | undefined): string {
  if (!value) return '';
  const cleaned = value
    .trim()
    .replace(/^https?:\/\/(?:export\.)?arxiv\.org\/(?:abs|pdf|html)\//i, '')
    .replace(/^arxiv:\s*/i, '')
    .replace(/\.pdf$/i, '')
    .replace(/[/?#].*$/, '');
  const modern = /^(\d{4})\.(\d{4,5})(v\d+)?$/.exec(cleaned);
  if (modern && isValidModernArxivYymm(modern[1])) return `${modern[1]}.${modern[2]}${modern[3] || ''}`;
  const legacy = /^([a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)$/.exec(cleaned);
  return legacy ? legacy[1] : '';
}

export function baseArxivId(value: string | undefined): string {
  const norm = normalizeArxivId(value);
  return norm ? norm.replace(/v\d+$/, '') : '';
}

export function normalizeTitleKey(value: string | undefined): string {
  if (!value) return '';
  return value
    .normalize('NFKC')
    .replace(/[{}]/g, '')
    .replace(/\\(?:textit|textbf|emph|textrm|texttt)\b/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\p{Script=Han}]+/gu, ' ')
    .trim();
}

export function stripBibMarkup(value: string): string {
  return value
    .replace(/[{}]/g, '')
    .replace(/\\(?:textit|textbf|emph|textrm|texttt)\b/g, '')
    .replace(/\\([&%_$#])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function escapeLatexText(value: string): string {
  return value
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?<!\\)([&%#])/g, '\\$1');
}

export function protectBibTitleCase(title: string): string {
  const escaped = escapeLatexText(title);
  if (!escaped) return '';
  let result = '';
  let depth = 0;
  let i = 0;
  while (i < escaped.length) {
    const ch = escaped[i];
    if (ch === '\\' && i + 1 < escaped.length) {
      result += escaped.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === '{') {
      depth++;
      result += ch;
      i++;
      continue;
    }
    if (ch === '}') {
      depth = Math.max(0, depth - 1);
      result += ch;
      i++;
      continue;
    }
    if (depth === 0) {
      KNOWN_ACRONYMS.lastIndex = i;
      const m = KNOWN_ACRONYMS.exec(escaped);
      if (m && m.index === i) {
        result += `{${m[0]}}`;
        i += m[0].length;
        continue;
      }
    }
    result += ch;
    i++;
  }
  return result;
}

function asciiSlug(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '')
    .toLowerCase();
}

function firstAuthorSurname(authors?: string[]): string {
  const first = authors?.[0]?.trim();
  if (!first) return 'paper';
  if (first.includes(',')) {
    const surname = asciiSlug(first.split(',')[0]);
    if (surname) return surname.slice(0, 18);
  }
  const parts = first.split(/\s+/).filter(Boolean);
  const surname = asciiSlug(parts[parts.length - 1] || first);
  return surname ? surname.slice(0, 18) : 'paper';
}

function firstTitleKeyword(title?: string): string {
  const words = (title || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9\s]+/g, ' ')
    .split(/\s+/)
    .map(w => w.toLowerCase())
    .filter(w => w.length >= 2);
  const picked = words.find(w => !CITEKEY_STOPWORDS.has(w) && !/^\d+$/.test(w)) || words[0] || 'ref';
  return picked.slice(0, 18);
}

/** Deterministic Better-BibTeX-style citekey with strict pinning when bib.citekey is already set. */
export function generateCitekey(
  bib: Pick<PaperBibliography, 'citekey' | 'authors' | 'year'> & { title?: string },
  existingKeys: ReadonlySet<string> = new Set(),
): string {
  if (bib.citekey && /^[A-Za-z0-9][A-Za-z0-9:._-]{0,79}$/.test(bib.citekey.trim())) {
    return bib.citekey.trim();
  }
  const surname = firstAuthorSurname(bib.authors);
  const year = /\b((?:19|20)\d{2})\b/.exec(String(bib.year || ''))?.[1] || 'nd';
  const word = firstTitleKeyword(bib.title);
  const base = `${surname}${year}${word}`.replace(/[^a-z0-9]/g, '') || `ref${year}`;
  if (!existingKeys.has(base)) return base;
  for (let i = 0; i < 26; i++) {
    const candidate = `${base}${String.fromCharCode(97 + i)}`;
    if (!existingKeys.has(candidate)) return candidate;
  }
  let n = 2;
  while (existingKeys.has(`${base}${n}`)) n++;
  return `${base}${n}`;
}

export function inferEntryType(bib: Pick<PaperBibliography, 'entryType' | 'venue' | 'venueStatus' | 'arxivId'>): string {
  if (bib.entryType && /^[a-z]+$/.test(bib.entryType)) return bib.entryType;
  if (bib.venueStatus === 'published' || bib.venueStatus === 'workshop') return 'inproceedings';
  if (bib.venueStatus === 'journal') return 'article';
  if (bib.venue && /\b(?:journal|transactions|nature|science|tmlr|tacl|jmlr|tpami|letters|magazine)\b/i.test(bib.venue)) {
    return 'article';
  }
  if (bib.venue && !/^(?:arxiv|preprint)$/i.test(bib.venue)) return 'inproceedings';
  if (bib.arxivId) return 'article';
  return 'misc';
}

export function formatBibTeXEntry(
  bib: PaperBibliography & { title?: string },
  pinnedKey?: string,
  existingKeys?: ReadonlySet<string>,
): string {
  const key = pinnedKey || generateCitekey(bib, existingKeys);
  const type = inferEntryType(bib);
  const lines: string[] = [];
  const push = (field: string, value?: string) => {
    if (!value || !value.trim()) return;
    lines.push(`  ${field} = {${value.trim()}}`);
  };
  if (bib.authors?.length) {
    push('author', bib.authors.map(a => escapeLatexText(String(a))).join(' and '));
  }
  if (bib.title) push('title', protectBibTitleCase(String(bib.title)));
  if (type === 'inproceedings' && bib.venue && !/^arxiv$/i.test(bib.venue)) {
    push('booktitle', escapeLatexText(String(bib.venue)));
  } else if (type === 'article') {
    if (bib.venue && !/^arxiv$/i.test(bib.venue)) push('journal', escapeLatexText(String(bib.venue)));
    else if (bib.arxivId) push('journal', `arXiv preprint arXiv:${bib.arxivId}`);
  } else if (bib.venue) {
    push('howpublished', escapeLatexText(String(bib.venue)));
  }
  if (bib.year) push('year', String(bib.year).slice(0, 4));
  if (bib.doi) push('doi', normalizeDoi(String(bib.doi)));
  if (bib.arxivId && (bib.venueStatus === 'preprint' || !bib.venue || /^arxiv$/i.test(bib.venue))) {
    push('eprint', String(bib.arxivId));
    push('archivePrefix', 'arXiv');
  }
  if (bib.url) push('url', String(bib.url).trim());
  return `@${type}{${key},\n${lines.join(',\n')}\n}`;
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

/** Extract arXiv ID only from eprint or fields containing an explicit arXiv marker, with strict YYMM + digit boundaries. */
export function extractEntryArxivId(entry: Pick<ParsedBibEntry, 'fields'>): string {
  const f = entry.fields;
  if (f.eprint) {
    const direct = normalizeArxivId(f.eprint);
    if (direct) return direct;
  }
  for (const candidate of [f.url, f.doi, f.journal, f.note, f.howpublished]) {
    if (!candidate || !/arxiv/i.test(candidate)) continue;
    const m = candidate.match(/(?<!\d)(\d{4}\.\d{4,5}(?:v\d+)?)(?!\d)/);
    if (m) {
      const norm = normalizeArxivId(m[1]);
      if (norm) return norm;
    }
  }
  return '';
}

export function formatParsedBibEntry(entry: Pick<ParsedBibEntry, 'key' | 'type' | 'fields'>): string {
  const keys = Object.keys(entry.fields).filter(k => entry.fields[k]?.trim());
  keys.sort((a, b) => {
    const ia = FIELD_ORDER.indexOf(a);
    const ib = FIELD_ORDER.indexOf(b);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.localeCompare(b);
  });
  const formattedFields = keys.map(name => {
    const raw = entry.fields[name].trim();
    const val = name === 'title' ? protectBibTitleCase(raw) : name === 'doi' ? normalizeDoi(raw) : raw;
    return `  ${name} = {${val}}`;
  });
  return `@${entry.type}{${entry.key},\n${formattedFields.join(',\n')}\n}`;
}

/**
 * Deterministic bibtex-tidy style normalization + multi-signal deduplication.
 * Never removes an entry whose citekey is actively cited in manuscript/*.tex.
 */
export function normalizeBibTeX(content: string, citedKeys?: ReadonlySet<string>): {
  content: string;
  entriesCount: number;
  removedDuplicates: Array<{ key: string; reason: 'key' | 'doi' | 'title'; keptKey: string }>;
  warnings: string[];
  hasMacros: boolean;
} {
  const parsed = parseBibTeXBlocks(content);
  const warnings = [...parsed.warnings];
  const seenKeys = new Map<string, string>();
  const seenDois = new Map<string, string>();
  const seenTitles = new Map<string, string>();
  const kept: ParsedBibEntry[] = [];
  const removedDuplicates: Array<{ key: string; reason: 'key' | 'doi' | 'title'; keptKey: string }> = [];

  for (const entry of parsed.entries) {
    const keyLower = entry.key.toLowerCase();
    const doi = normalizeDoi(entry.fields.doi);
    const title = normalizeTitleKey(entry.fields.title);
    const year = stripBibMarkup(entry.fields.year || entry.fields.date || '').slice(0, 4);
    const titleSig = title && year ? `${title}|${year}` : '';

    if (seenKeys.has(keyLower)) {
      removedDuplicates.push({ key: entry.key, reason: 'key', keptKey: seenKeys.get(keyLower)! });
      continue;
    }
    if (doi && seenDois.has(doi)) {
      if (citedKeys?.has(entry.key)) {
        warnings.push(`条目 ${entry.key} 与 ${seenDois.get(doi)} 具有相同 DOI，但正文已引用，已保留未删除。`);
      } else {
        removedDuplicates.push({ key: entry.key, reason: 'doi', keptKey: seenDois.get(doi)! });
        continue;
      }
    }
    if (titleSig && seenTitles.has(titleSig)) {
      if (citedKeys?.has(entry.key)) {
        warnings.push(`条目 ${entry.key} 与 ${seenTitles.get(titleSig)} 标题年份重复，但正文已引用，已保留未删除。`);
      } else {
        removedDuplicates.push({ key: entry.key, reason: 'title', keptKey: seenTitles.get(titleSig)! });
        continue;
      }
    }
    seenKeys.set(keyLower, entry.key);
    if (doi && !seenDois.has(doi)) seenDois.set(doi, entry.key);
    if (titleSig && !seenTitles.has(titleSig)) seenTitles.set(titleSig, entry.key);
    kept.push(entry);
  }

  kept.sort((a, b) => a.key.localeCompare(b.key));
  const out = kept.map(formatParsedBibEntry).join('\n\n') + (kept.length ? '\n' : '');
  return { content: out, entriesCount: kept.length, removedDuplicates, warnings, hasMacros: parsed.hasMacros };
}

/** Replace specific entries in-place inside a .bib file while preserving citekeys and unrelated text. */
export function applyBibEntryReplacements(
  content: string,
  replacements: ReadonlyArray<{ start: number; end: number; replacement: string }>,
): string {
  const sorted = [...replacements].sort((a, b) => b.start - a.start);
  let next = content;
  for (const item of sorted) {
    next = next.slice(0, item.start) + item.replacement + next.slice(item.end);
  }
  return next;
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

export function classifyVenueStatus(venue?: string, type?: string, arxivId?: string): VenueStatus {
  const v = (venue || '').trim();
  if (!v) return arxivId ? 'preprint' : 'unknown';
  if (/^(?:arxiv|corr|preprint|biorxiv|medrxiv|ssrn)$/i.test(v) || /\barxiv\b|\bpreprint\b/i.test(v)) return 'preprint';
  if (/\bworkshop\b/i.test(v)) return 'workshop';
  if (type === 'article' || /\b(?:journal|transactions|nature|science|tmlr|tacl|jmlr|tpami|letters|magazine|communications|review)\b/i.test(v)) return 'journal';
  return 'published';
}
