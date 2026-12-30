import {internalRoot} from '../layout.ts';
import fs from 'node:fs/promises';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { DOMParser } from '@xmldom/xmldom';
import type {
  ConcreteLiteratureSource,
  DetectedLiteratureInput,
  LiteratureSearchPaper,
  LiteratureSearchResult,
  LiteratureSource,
  PaperBibliography,
} from '../../shared/literature-types.ts';
import {
  baseArxivId,
  classifyVenueStatus,
  formatBibTeXEntry,
  generateCitekey,
  normalizeArxivId,
  normalizeDoi,
  normalizeTitleKey,
} from '../bibtex.ts';
import { HttpError, assertNoSymlinks } from '../security.ts';
import { atomicWrite } from '../storage.ts';

const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const NEGATIVE_CACHE_TTL_MS = 5 * 60 * 1000;
const USER_AGENT = 'EchoPaper/1.0 (Local Academic Workbench)';
const sourceQueues = new WeakMap<typeof fetch, Map<string, { tail: Promise<void>; lastAt: number }>>();
const memCache = new WeakMap<typeof fetch, Map<string, { at: number; ttl: number; value: unknown }>>();

const SOURCE_INTERVAL_MS: Record<string, number> = {
  arxiv: 1500,
  dblp: 800,
  crossref: 150,
  openalex: 100,
};

export interface LiteratureFetchOptions {
  limit?: number;
  upstream?: typeof fetch;
  workspaceRoot?: string;
  signal?: AbortSignal;
}

function httpUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!/^https?:\/\/\S+$/i.test(trimmed)) return undefined;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

function safeJsonParse(raw: string, sourceLabel: string): any {
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(502, `${sourceLabel} 返回了非 JSON 响应，请稍后重试。`);
  }
}

function combineSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export function arxivId(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}\.\d{4,5}(v\d+)?$/.test(value)) {
    throw new HttpError(400, '仅支持有效的现代 arXiv 编号。');
  }
  return value;
}

export function detectLiteratureInput(raw: string): DetectedLiteratureInput {
  const trimmed = raw.trim();
  const doiFromUrl = /^https?:\/\/(?:dx\.)?doi\.org\/+(10\.\d{4,9}\/[^\s<>#?]+)/i.exec(trimmed);
  if (doiFromUrl) return { kind: 'doi', raw: trimmed, value: normalizeDoi(doiFromUrl[1]) };
  const bareDoi = /^(?:doi:\s*)?(10\.\d{4,9}\/[^\s<>]+)$/i.exec(trimmed);
  if (bareDoi) return { kind: 'doi', raw: trimmed, value: normalizeDoi(bareDoi[1]) };

  const arxivFromUrl = /^https?:\/\/(?:export\.)?arxiv\.org\/(?:abs|pdf|html)\/((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?)(?:\.pdf)?(?:[?#].*)?$/i.exec(trimmed);
  if (arxivFromUrl) {
    const norm = normalizeArxivId(arxivFromUrl[1]);
    if (norm) return { kind: 'arxiv', raw: trimmed, value: norm };
  }
  const bareArxiv = /^(?:arxiv:\s*)?(\d{4}\.\d{4,5}(?:v\d+)?)$/i.exec(trimmed);
  if (bareArxiv) {
    const norm = normalizeArxivId(bareArxiv[1]);
    if (norm) return { kind: 'arxiv', raw: trimmed, value: norm };
  }

  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    let decoded = trimmed;
    try { decoded = decodeURIComponent(trimmed); } catch { /* keep raw URL on malformed percent encoding */ }
    const embeddedDoi = /(10\.\d{4,9}\/[^\s<>#?]+)/i.exec(decoded);
    if (embeddedDoi) return { kind: 'doi', raw: trimmed, value: normalizeDoi(embeddedDoi[1]) };
    const acl = /aclanthology\.org\/([A-Za-z0-9.-]+?)(?:\.pdf|\/|$)/i.exec(trimmed);
    if (acl) return { kind: 'url', raw: trimmed, value: acl[1] };
    return { kind: 'url', raw: trimmed, value: trimmed };
  }
  return { kind: 'query', raw: trimmed, value: trimmed };
}

export function parseBatchInputs(raw: string, maxItems = 30): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of raw.split(/[\r\n,;]+/)) {
    const item = line.trim().replace(/^[-*•\d.)\s]+(?=(?:10\.|https?:|arxiv:|\d{4}\.\d{4,5}))/i, '').trim();
    if (!item || item.length > 500) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function extractIdentifiersFromPdfText(text: string): { doi?: string; arxivId?: string; affiliations?: string[] } {
  const head = text.slice(0, 6000);
  const allDois: string[] = [];
  const doiRe = /\b(?:doi\s*[:.]?\s*|https?:\/\/(?:dx\.)?doi\.org\/+)?(10\.\d{4,9}\/[^\s<>\]"';,]{4,120})/gi;
  for (const m of head.matchAll(doiRe)) {
    const candidate = normalizeDoi(m[1]);
    if (candidate && !allDois.includes(candidate)) allDois.push(candidate);
  }
  const doi = allDois.find(d => !d.startsWith('10.48550/arxiv.')) || allDois[0];

  let arxiv: string | undefined;
  const arxivMatch = head.match(/\barXiv\s*[:.]?\s*(?<!\d)(\d{4}\.\d{4,5}(?:v\d+)?)(?!\d)/i)
    || head.match(/10\.48550\/arXiv\.(\d{4}\.\d{4,5}(?:v\d+)?)/i);
  if (arxivMatch) arxiv = normalizeArxivId(arxivMatch[1]) || undefined;

  const affiliations: string[] = [];
  const affRe = /\b((?:[A-Z][A-Za-z&.-]+\s+){0,4}(?:University|Institute\s+of\s+[A-Z][A-Za-z\s]{2,35}|Institute|Laboratory|Lab|College|Academy\s+of\s+[A-Z][A-Za-z\s]{2,30}|Research|DeepMind|Google|Microsoft|Meta|OpenAI|Anthropic|Tsinghua|Peking|Stanford|MIT|CMU|Berkeley|ETH\s+Zurich))\b/g;
  const seenAff = new Set<string>();
  const firstPage = head.slice(0, 2200).split(/\babstract\b/i)[0] || head.slice(0, 1200);
  for (const m of firstPage.matchAll(affRe)) {
    const cleaned = m[1].replace(/\s+/g, ' ').trim();
    if (cleaned.length < 4 || cleaned.length > 80) continue;
    const key = cleaned.toLowerCase();
    if (seenAff.has(key)) continue;
    seenAff.add(key);
    affiliations.push(cleaned);
    if (affiliations.length >= 6) break;
  }
  return {
    ...(doi ? { doi } : {}),
    ...(arxiv ? { arxivId: arxiv } : {}),
    ...(affiliations.length ? { affiliations } : {}),
  };
}

async function paced<T>(source: string, upstream: typeof fetch, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  if (signal?.aborted) throw new DOMException('已取消来源请求。', 'AbortError');
  if (upstream !== fetch) return work();
  let map = sourceQueues.get(upstream);
  if (!map) { map = new Map(); sourceQueues.set(upstream, map); }
  let state = map.get(source);
  if (!state) { state = { tail: Promise.resolve(), lastAt: 0 }; map.set(source, state); }
  const prev = state.tail;
  let release!: () => void;
  state.tail = new Promise<void>(resolve => { release = resolve; });
  await prev;
  try {
    if (signal?.aborted) throw new DOMException('已取消来源请求。', 'AbortError');
    const gap = (SOURCE_INTERVAL_MS[source] ?? 100) - (Date.now() - state.lastAt);
    if (gap > 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, gap);
        const onAbort = () => { clearTimeout(timer); reject(new DOMException('已取消来源请求。', 'AbortError')); };
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
    state.lastAt = Date.now();
    return await work();
  } finally {
    release();
  }
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let out = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) throw new HttpError(502, '检索结果过大。');
      out += decoder.decode(value, { stream: true });
    }
    return out + decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function cachedFetch<T>(
  cacheKey: string,
  upstream: typeof fetch,
  workspaceRoot: string | undefined,
  loader: () => Promise<T>,
): Promise<T> {
  let cache = memCache.get(upstream);
  if (!cache) { cache = new Map(); memCache.set(upstream, cache); }
  const mem = cache.get(cacheKey);
  if (mem && Date.now() - mem.at < mem.ttl) return mem.value as T;

  let diskPath: string | undefined;
  if (workspaceRoot && upstream === fetch) {
    const digest = createHash('sha256').update(cacheKey).digest('hex');
    try {
      diskPath = await assertNoSymlinks(internalRoot(workspaceRoot),`workspace/literature-meta-cache/${digest}.json`, true);
      const raw = JSON.parse(await fs.readFile(diskPath, 'utf8')) as { at?: number; value?: T };
      if (raw && typeof raw.at === 'number' && Date.now() - raw.at < CACHE_TTL_MS && raw.value !== undefined && raw.value !== null) {
        cache.set(cacheKey, { at: raw.at, ttl: CACHE_TTL_MS, value: raw.value });
        return raw.value;
      }
    } catch { /* cache miss */ }
  }

  const value = await loader();
  const now = Date.now();
  const isNegative = value === null || (Array.isArray(value) && value.length === 0);
  const ttl = isNegative ? NEGATIVE_CACHE_TTL_MS : CACHE_TTL_MS;
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
  cache.set(cacheKey, { at: now, ttl, value });
  // Never persist negative/empty lookups to disk so transient misses don't linger across restarts.
  if (diskPath && !isNegative) {
    try {
      await fs.mkdir(path.dirname(diskPath), { recursive: true });
      await atomicWrite(diskPath, JSON.stringify({ at: now, value }));
    } catch { /* best-effort disk cache */ }
  }
  return value;
}

function reconstructAbstract(invertedIndex: Record<string, number[]> | null | undefined): string {
  if (!invertedIndex || typeof invertedIndex !== 'object') return '';
  const words: string[] = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (Number.isInteger(pos) && pos >= 0 && pos < 5000) words[pos] = word;
    }
  }
  return words.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

function mapOpenAlexWork(work: any): LiteratureSearchPaper | null {
  const title = typeof work?.title === 'string' ? work.title.replace(/\s+/g, ' ').trim() : '';
  if (!title) return null;
  const openAlexId = typeof work.id === 'string' ? work.id.replace(/^https?:\/\/openalex\.org\//i, '') : undefined;
  const doi = normalizeDoi(work.doi);
  let arxiv: string | undefined;
  const locations = [work.primary_location, work.best_oa_location, ...(Array.isArray(work.locations) ? work.locations : [])].filter(Boolean);
  for (const loc of locations) {
    const candidate = normalizeArxivId(loc?.landing_page_url || loc?.pdf_url || '');
    if (candidate) { arxiv = candidate; break; }
  }
  if (!arxiv && doi.startsWith('10.48550/arxiv.')) {
    arxiv = normalizeArxivId(doi.slice('10.48550/arxiv.'.length)) || undefined;
  }
  const authors: string[] = [];
  const affiliations: string[] = [];
  const seenAff = new Set<string>();
  for (const item of Array.isArray(work.authorships) ? work.authorships : []) {
    const name = item?.author?.display_name?.trim();
    if (name) authors.push(name);
    for (const inst of Array.isArray(item?.institutions) ? item.institutions : []) {
      const instName = inst?.display_name?.trim();
      if (instName && !seenAff.has(instName.toLowerCase())) {
        seenAff.add(instName.toLowerCase());
        affiliations.push(instName);
      }
    }
  }
  const REPOSITORY_NOISE = /arxiv|preprint|biorxiv|medrxiv|ssrn|zenodo|repository|figshare|osf\b|\bhal\b|researchgate|escholarship|handle\.net|cern\s+document/i;
  const primaryVenue = work.primary_location?.source?.display_name?.trim() || '';
  const publishedLocation = locations.find(
    loc => loc?.source?.display_name && !REPOSITORY_NOISE.test(loc.source.display_name),
  );
  const cleanPrimary = primaryVenue && !REPOSITORY_NOISE.test(primaryVenue) ? primaryVenue : '';
  const venue = publishedLocation?.source?.display_name?.trim() || cleanPrimary || (arxiv ? 'arXiv' : primaryVenue || undefined);
  const year = work.publication_year ? String(work.publication_year) : (typeof work.publication_date === 'string' ? work.publication_date.slice(0, 4) : undefined);
  const pdfUrl = httpUrl(work.best_oa_location?.pdf_url)
    || httpUrl(work.open_access?.oa_url)
    || httpUrl(locations.find(loc => httpUrl(loc?.pdf_url))?.pdf_url)
    || (arxiv ? `https://arxiv.org/pdf/${arxiv}` : undefined);
  const url = (doi ? `https://doi.org/${doi}` : undefined)
    || httpUrl(work.primary_location?.landing_page_url)
    || (arxiv ? `https://arxiv.org/abs/${arxiv}` : undefined)
    || httpUrl(work.id)
    || '';
  const type = work.type === 'proceedings-article' ? 'inproceedings' : work.type === 'article' ? 'article' : undefined;
  const venueStatus = classifyVenueStatus(venue, type, arxiv);
  const summary = reconstructAbstract(work.abstract_inverted_index);
  const paper: LiteratureSearchPaper = {
    id: arxiv || (doi ? `doi:${doi}` : `openalex:${openAlexId || createHash('sha1').update(title).digest('hex').slice(0, 12)}`),
    source: 'openalex',
    title,
    summary,
    authors,
    ...(affiliations.length ? { affiliations: affiliations.slice(0, 10) } : {}),
    published: typeof work.publication_date === 'string' ? work.publication_date : (year ? `${year}-01-01` : ''),
    ...(year ? { year } : {}),
    ...(venue ? { venue } : {}),
    venueStatus,
    url,
    ...(pdfUrl ? { pdfUrl } : {}),
    ...(doi ? { doi } : {}),
    ...(arxiv ? { arxivId: arxiv } : {}),
    ...(openAlexId ? { openAlexId } : {}),
    ...(typeof work.cited_by_count === 'number' ? { citationCount: work.cited_by_count } : {}),
    ...(work.is_retracted ? { retracted: true } : {}),
    ...(type ? { entryType: type } : {}),
  };
  paper.bibtex = formatBibTeXEntry({ ...paper, title: paper.title });
  return paper;
}

function mapCrossrefWork(item: any): LiteratureSearchPaper | null {
  const title = Array.isArray(item?.title) ? String(item.title[0] || '').replace(/\s+/g, ' ').trim() : '';
  if (!title) return null;
  const doi = normalizeDoi(item.DOI);
  const arxiv = doi.startsWith('10.48550/arxiv.') ? normalizeArxivId(doi.slice('10.48550/arxiv.'.length)) || undefined : undefined;
  const authors: string[] = [];
  const affiliations: string[] = [];
  const seenAff = new Set<string>();
  for (const a of Array.isArray(item.author) ? item.author : []) {
    const name = [a?.given, a?.family].filter(Boolean).join(' ').trim() || a?.name?.trim();
    if (name) authors.push(name);
    for (const aff of Array.isArray(a?.affiliation) ? a.affiliation : []) {
      const affName = aff?.name?.trim();
      if (affName && !seenAff.has(affName.toLowerCase())) {
        seenAff.add(affName.toLowerCase());
        affiliations.push(affName);
      }
    }
  }
  const dateParts = item.published?.['date-parts']?.[0]
    || item['published-print']?.['date-parts']?.[0]
    || item['published-online']?.['date-parts']?.[0]
    || item.issued?.['date-parts']?.[0]
    || item.created?.['date-parts']?.[0];
  const year = dateParts?.[0] ? String(dateParts[0]) : undefined;
  const published = Array.isArray(dateParts)
    ? dateParts.map((n: number, idx: number) => idx === 0 ? String(n) : String(n).padStart(2, '0')).join('-')
    : '';
  const venue = (Array.isArray(item['container-title']) ? item['container-title'][0] : '')?.trim()
    || (Array.isArray(item['short-container-title']) ? item['short-container-title'][0] : '')?.trim()
    || (arxiv ? 'arXiv' : undefined);
  const summary = typeof item.abstract === 'string'
    ? item.abstract.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    : '';
  const retracted = Boolean(
    Array.isArray(item['update-to']) && item['update-to'].some((u: any) => /retract/i.test(String(u?.type || u?.label || '')))
    || Array.isArray(item.relation?.['is-retracted-by']) && item.relation['is-retracted-by'].length > 0,
  );
  const pdfLink = Array.isArray(item.link)
    ? httpUrl(item.link.find((l: any) => /pdf/i.test(String(l?.['content-type'] || '')) && httpUrl(l?.URL))?.URL)
    : undefined;
  const entryType = item.type === 'proceedings-article' ? 'inproceedings' : item.type === 'journal-article' ? 'article' : undefined;
  const venueStatus = classifyVenueStatus(venue, entryType, arxiv);
  const paper: LiteratureSearchPaper = {
    id: arxiv || (doi ? `doi:${doi}` : `crossref:${createHash('sha1').update(title).digest('hex').slice(0, 12)}`),
    source: 'crossref',
    title,
    summary,
    authors,
    ...(affiliations.length ? { affiliations: affiliations.slice(0, 10) } : {}),
    published,
    ...(year ? { year } : {}),
    ...(venue ? { venue } : {}),
    venueStatus,
    url: httpUrl(item.URL) || (doi ? `https://doi.org/${doi}` : ''),
    ...(pdfLink ? { pdfUrl: pdfLink } : arxiv ? { pdfUrl: `https://arxiv.org/pdf/${arxiv}` } : {}),
    ...(doi ? { doi } : {}),
    ...(arxiv ? { arxivId: arxiv } : {}),
    ...(typeof item['is-referenced-by-count'] === 'number' ? { citationCount: item['is-referenced-by-count'] } : {}),
    ...(retracted ? { retracted: true } : {}),
    ...(entryType ? { entryType } : {}),
  };
  paper.bibtex = formatBibTeXEntry({ ...paper, title: paper.title });
  return paper;
}

function mapDblpHit(hit: any): LiteratureSearchPaper | null {
  const info = hit?.info;
  const title = typeof info?.title === 'string' ? info.title.replace(/\.$/, '').replace(/\s+/g, ' ').trim() : '';
  if (!title) return null;
  const rawAuthors = info.authors?.author;
  const authorList = Array.isArray(rawAuthors) ? rawAuthors : rawAuthors ? [rawAuthors] : [];
  const authors = authorList.map((a: any) => typeof a === 'string' ? a : String(a?.text || '')).filter(Boolean);
  const venue = typeof info.venue === 'string' ? info.venue.trim() : undefined;
  const year = info.year ? String(info.year) : undefined;
  const doi = normalizeDoi(info.doi);
  const ee = httpUrl(typeof info.ee === 'string' ? info.ee : Array.isArray(info.ee) ? info.ee[0] : '');
  const arxiv = (ee ? normalizeArxivId(ee) : '') || (doi.startsWith('10.48550/arxiv.') ? normalizeArxivId(doi.slice('10.48550/arxiv.'.length)) : '') || undefined;
  const entryType = /journal/i.test(String(info.type || '')) ? 'article' : /conference|workshop/i.test(String(info.type || '')) ? 'inproceedings' : undefined;
  const venueStatus = classifyVenueStatus(venue, entryType, arxiv);
  const paper: LiteratureSearchPaper = {
    id: arxiv || (doi ? `doi:${doi}` : `dblp:${String(info.key || createHash('sha1').update(title).digest('hex').slice(0, 12))}`),
    source: 'dblp',
    title,
    summary: '',
    authors,
    published: year ? `${year}-01-01` : '',
    ...(year ? { year } : {}),
    ...(venue ? { venue } : {}),
    venueStatus,
    url: ee || (doi ? `https://doi.org/${doi}` : httpUrl(info.url) || ''),
    ...(arxiv ? { pdfUrl: `https://arxiv.org/pdf/${arxiv}` } : {}),
    ...(doi ? { doi } : {}),
    ...(arxiv ? { arxivId: arxiv } : {}),
    ...(entryType ? { entryType } : {}),
  };
  paper.bibtex = formatBibTeXEntry({ ...paper, title: paper.title });
  return paper;
}

function parseArxivXml(xml: string): LiteratureSearchPaper[] {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  return Array.from(doc.getElementsByTagName('entry')).flatMap(entry => {
    const text = (tag: string) => entry.getElementsByTagName(tag)[0]?.textContent?.replace(/\s+/g, ' ').trim() || '';
    const idRaw = text('id').split('/abs/')[1];
    const norm = normalizeArxivId(idRaw);
    if (!norm) return [];
    const authors = Array.from(entry.getElementsByTagName('author'))
      .map(a => a.getElementsByTagName('name')[0]?.textContent?.trim() || '')
      .filter(Boolean);
    const affiliations = [...new Set(
      Array.from(entry.getElementsByTagName('arxiv:affiliation'))
        .map(node => node.textContent?.replace(/\s+/g, ' ').trim() || '')
        .filter(Boolean),
    )];
    const published = text('published');
    const year = published.slice(0, 4) || undefined;
    const doi = normalizeDoi(text('arxiv:doi'));
    const journalRef = text('arxiv:journal_ref');
    const venue = journalRef || 'arXiv';
    const venueStatus = journalRef ? classifyVenueStatus(journalRef, undefined, norm) : 'preprint';
    const paper: LiteratureSearchPaper = {
      id: norm,
      source: 'arxiv',
      title: text('title'),
      summary: text('summary'),
      authors,
      ...(affiliations.length ? { affiliations } : {}),
      published,
      ...(year ? { year } : {}),
      venue,
      venueStatus,
      url: `https://arxiv.org/abs/${norm}`,
      pdfUrl: `https://arxiv.org/pdf/${norm}`,
      ...(doi ? { doi } : {}),
      arxivId: norm,
      entryType: venueStatus === 'published' ? 'inproceedings' : 'article',
    };
    paper.bibtex = formatBibTeXEntry({ ...paper, title: paper.title });
    return [paper];
  });
}

export async function searchArxiv(query: string, options: LiteratureFetchOptions = {}): Promise<LiteratureSearchPaper[]> {
  const upstream = options.upstream ?? fetch;
  const limit = Math.min(25, Math.max(1, options.limit ?? 8));
  const cleaned = query.replace(/["\n]/g, ' ').trim();
  const url = `https://export.arxiv.org/api/query?search_query=${encodeURIComponent('all:' + cleaned)}&max_results=${limit}&sortBy=relevance`;
  return cachedFetch(`arxiv:q:${limit}:${cleaned}`, upstream, options.workspaceRoot, () =>
    paced('arxiv', upstream, options.signal, async () => {
      const response = await upstream(url, { signal: combineSignal(options.signal, 30000), redirect: 'error' });
      if (!response.ok) throw new HttpError(502, 'arXiv 检索暂时不可用，请稍后重试。');
      const xml = await readBoundedText(response, 2_000_000);
      return parseArxivXml(xml);
    }),
  );
}

export async function lookupArxivById(id: string, options: LiteratureFetchOptions = {}): Promise<LiteratureSearchPaper | null> {
  const norm = normalizeArxivId(id);
  if (!norm) return null;
  const upstream = options.upstream ?? fetch;
  const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(norm)}`;
  const papers = await cachedFetch(`arxiv:id:${norm}`, upstream, options.workspaceRoot, () =>
    paced('arxiv', upstream, options.signal, async () => {
      const response = await upstream(url, { signal: combineSignal(options.signal, 25000), redirect: 'error' });
      if (response.status === 404) return [];
      if (!response.ok) throw new HttpError(502, `arXiv 查询返回 HTTP ${response.status}。`);
      const xml = await readBoundedText(response, 1_000_000);
      return parseArxivXml(xml);
    }),
  );
  return papers[0] ?? null;
}

export async function searchOpenAlex(query: string, options: LiteratureFetchOptions = {}): Promise<LiteratureSearchPaper[]> {
  const upstream = options.upstream ?? fetch;
  const limit = Math.min(25, Math.max(1, options.limit ?? 10));
  const cleaned = query.trim();
  const url = `https://api.openalex.org/works?search=${encodeURIComponent(cleaned)}&per-page=${limit}`;
  return cachedFetch(`openalex:q:${limit}:${cleaned}`, upstream, options.workspaceRoot, () =>
    paced('openalex', upstream, options.signal, async () => {
      const response = await upstream(url, {
        signal: combineSignal(options.signal, 25000),
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      });
      if (!response.ok) throw new HttpError(502, `OpenAlex 检索返回 HTTP ${response.status}。`);
      const data = safeJsonParse(await readBoundedText(response, 3_000_000), 'OpenAlex') as { results?: any[] };
      return (data.results || []).map(mapOpenAlexWork).filter((p): p is LiteratureSearchPaper => !!p);
    }),
  );
}

export async function lookupOpenAlexByDoi(doi: string, options: LiteratureFetchOptions = {}): Promise<LiteratureSearchPaper | null> {
  const norm = normalizeDoi(doi);
  if (!norm) return null;
  const upstream = options.upstream ?? fetch;
  const url = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(norm)}`;
  return cachedFetch(`openalex:doi:${norm}`, upstream, options.workspaceRoot, () =>
    paced('openalex', upstream, options.signal, async () => {
      const response = await upstream(url, {
        signal: combineSignal(options.signal, 20000),
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new HttpError(502, `OpenAlex 查询返回 HTTP ${response.status}。`);
      const work = safeJsonParse(await readBoundedText(response, 2_000_000), 'OpenAlex');
      return mapOpenAlexWork(work);
    }),
  );
}

export async function searchCrossref(query: string, options: LiteratureFetchOptions = {}): Promise<LiteratureSearchPaper[]> {
  const upstream = options.upstream ?? fetch;
  const limit = Math.min(20, Math.max(1, options.limit ?? 8));
  const cleaned = query.trim();
  const url = `https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(cleaned)}&rows=${limit}`;
  return cachedFetch(`crossref:q:${limit}:${cleaned}`, upstream, options.workspaceRoot, () =>
    paced('crossref', upstream, options.signal, async () => {
      const response = await upstream(url, {
        signal: combineSignal(options.signal, 25000),
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      });
      if (!response.ok) throw new HttpError(502, `Crossref 检索返回 HTTP ${response.status}。`);
      const data = safeJsonParse(await readBoundedText(response, 3_000_000), 'Crossref') as { message?: { items?: any[] } };
      return (data.message?.items || []).map(mapCrossrefWork).filter((p): p is LiteratureSearchPaper => !!p);
    }),
  );
}

export async function lookupCrossrefByDoi(doi: string, options: LiteratureFetchOptions = {}): Promise<LiteratureSearchPaper | null> {
  const norm = normalizeDoi(doi);
  if (!norm) return null;
  const upstream = options.upstream ?? fetch;
  const url = `https://api.crossref.org/works/${encodeURIComponent(norm)}`;
  return cachedFetch(`crossref:doi:${norm}`, upstream, options.workspaceRoot, () =>
    paced('crossref', upstream, options.signal, async () => {
      const response = await upstream(url, {
        signal: combineSignal(options.signal, 20000),
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new HttpError(502, `Crossref 查询返回 HTTP ${response.status}。`);
      const data = safeJsonParse(await readBoundedText(response, 2_000_000), 'Crossref') as { message?: any };
      return mapCrossrefWork(data.message);
    }),
  );
}

export async function searchDblp(query: string, options: LiteratureFetchOptions = {}): Promise<LiteratureSearchPaper[]> {
  const upstream = options.upstream ?? fetch;
  const limit = Math.min(20, Math.max(1, options.limit ?? 8));
  const cleaned = query.trim();
  const url = `https://dblp.org/search/publ/api?q=${encodeURIComponent(cleaned)}&format=json&h=${limit}`;
  return cachedFetch(`dblp:q:${limit}:${cleaned}`, upstream, options.workspaceRoot, () =>
    paced('dblp', upstream, options.signal, async () => {
      const response = await upstream(url, {
        signal: combineSignal(options.signal, 25000),
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      });
      if (!response.ok) throw new HttpError(502, `DBLP 检索返回 HTTP ${response.status}。`);
      const data = safeJsonParse(await readBoundedText(response, 2_000_000), 'DBLP') as { result?: { hits?: { hit?: any[] } } };
      const hits = data.result?.hits?.hit;
      return (Array.isArray(hits) ? hits : []).map(mapDblpHit).filter((p): p is LiteratureSearchPaper => !!p);
    }),
  );
}

function mergePaper(primary: LiteratureSearchPaper, secondary: LiteratureSearchPaper): LiteratureSearchPaper {
  const primaryPublished = primary.venueStatus === 'published' || primary.venueStatus === 'journal';
  const secondaryPublished = secondary.venueStatus === 'published' || secondary.venueStatus === 'journal';
  const winnerVenue = (!primaryPublished && secondaryPublished) ? secondary : primary;
  const merged: LiteratureSearchPaper = {
    ...secondary,
    ...primary,
    summary: primary.summary.length >= secondary.summary.length ? primary.summary : secondary.summary,
    authors: primary.authors.length >= secondary.authors.length ? primary.authors : secondary.authors,
    affiliations: (primary.affiliations?.length || 0) >= (secondary.affiliations?.length || 0)
      ? (primary.affiliations || secondary.affiliations)
      : secondary.affiliations,
    venue: winnerVenue.venue || primary.venue || secondary.venue,
    venueStatus: winnerVenue.venueStatus || primary.venueStatus || secondary.venueStatus,
    year: winnerVenue.year || primary.year || secondary.year,
    doi: primary.doi || secondary.doi,
    arxivId: primary.arxivId || secondary.arxivId,
    openAlexId: primary.openAlexId || secondary.openAlexId,
    pdfUrl: primary.pdfUrl || secondary.pdfUrl,
    citationCount: primary.citationCount ?? secondary.citationCount,
    retracted: primary.retracted || secondary.retracted || undefined,
    entryType: winnerVenue.entryType || primary.entryType || secondary.entryType,
  };
  merged.bibtex = formatBibTeXEntry({ ...merged, title: merged.title });
  return merged;
}

export function deduplicateSearchPapers(papers: LiteratureSearchPaper[]): LiteratureSearchPaper[] {
  const byKey = new Map<string, number>();
  const merged: LiteratureSearchPaper[] = [];
  for (const paper of papers) {
    const keys: string[] = [];
    if (paper.doi) keys.push(`doi:${normalizeDoi(paper.doi)}`);
    const baseArx = baseArxivId(paper.arxivId);
    if (baseArx) keys.push(`arxiv:${baseArx}`);
    const titleKey = normalizeTitleKey(paper.title);
    if (titleKey && titleKey.length >= 12) keys.push(`title:${titleKey}`);

    let existingIndex: number | undefined;
    for (const k of keys) {
      if (byKey.has(k)) { existingIndex = byKey.get(k); break; }
    }
    if (existingIndex !== undefined) {
      merged[existingIndex] = mergePaper(merged[existingIndex], paper);
      for (const k of keys) byKey.set(k, existingIndex);
    } else {
      const idx = merged.length;
      merged.push(paper);
      for (const k of keys) byKey.set(k, idx);
    }
  }
  return merged;
}

export function paperToBibliography(
  paper: LiteratureSearchPaper,
  existingKeys?: ReadonlySet<string>,
  pinnedKey?: string,
): PaperBibliography {
  const bib: PaperBibliography = {
    ...(paper.doi ? { doi: normalizeDoi(paper.doi) } : {}),
    ...(paper.arxivId ? { arxivId: normalizeArxivId(paper.arxivId) } : {}),
    ...(paper.openAlexId ? { openAlexId: paper.openAlexId } : {}),
    ...(paper.authors?.length ? { authors: paper.authors } : {}),
    ...(paper.affiliations?.length ? { affiliations: paper.affiliations } : {}),
    ...(paper.summary ? { abstract: paper.summary } : {}),
    ...(paper.venue ? { venue: paper.venue } : {}),
    ...(paper.venueStatus ? { venueStatus: paper.venueStatus } : {}),
    ...(paper.year ? { year: paper.year } : {}),
    ...(paper.url ? { url: paper.url } : {}),
    ...(paper.pdfUrl ? { pdfUrl: paper.pdfUrl } : {}),
    ...(typeof paper.citationCount === 'number' ? { citationCount: paper.citationCount } : {}),
    ...(paper.retracted ? { retracted: true } : {}),
    ...(paper.entryType ? { entryType: paper.entryType } : {}),
    verifiedSource: paper.source,
    verifiedAt: new Date().toISOString(),
  };
  const key = generateCitekey({ ...bib, citekey: pinnedKey, title: paper.title }, existingKeys);
  bib.citekey = key;
  bib.bibtex = formatBibTeXEntry({ ...bib, title: paper.title }, key);
  return bib;
}

/** Backwards-compatible arXiv search signature preserved for existing callers & tests. */
export async function searchLiterature(query: string, upstream: typeof fetch = fetch): Promise<LiteratureSearchPaper[]> {
  return searchArxiv(query, { limit: 8, upstream });
}

export async function resolveLiteratureInput(
  rawInput: string,
  options: LiteratureFetchOptions = {},
): Promise<LiteratureSearchResult> {
  const detected = detectLiteratureInput(rawInput);
  const warnings: string[] = [];
  const limit = Math.min(20, Math.max(1, options.limit ?? 10));

  if (detected.kind === 'doi') {
    const [oa, cr] = await Promise.allSettled([
      lookupOpenAlexByDoi(detected.value, options),
      lookupCrossrefByDoi(detected.value, options),
    ]);
    const found: LiteratureSearchPaper[] = [];
    if (oa.status === 'fulfilled' && oa.value) found.push(oa.value);
    if (cr.status === 'fulfilled' && cr.value) found.push(cr.value);
    const merged = deduplicateSearchPapers(found);
    if (merged[0]?.arxivId && !merged[0].pdfUrl) {
      merged[0].pdfUrl = `https://arxiv.org/pdf/${merged[0].arxivId}`;
    }
    return { papers: merged, source: 'all', detected, ...(warnings.length ? { warnings } : {}) };
  }

  if (detected.kind === 'arxiv') {
    const [arx, oa] = await Promise.allSettled([
      lookupArxivById(detected.value, options),
      lookupOpenAlexByDoi(`10.48550/arXiv.${baseArxivId(detected.value)}`, options),
    ]);
    const found: LiteratureSearchPaper[] = [];
    if (arx.status === 'fulfilled' && arx.value) found.push(arx.value);
    if (oa.status === 'fulfilled' && oa.value) found.push(oa.value);
    const merged = deduplicateSearchPapers(found);
    if (merged[0] && merged[0].venueStatus === 'preprint') {
      const published = await findPublishedVersion(merged[0].title, options).catch(() => null);
      if (published) merged[0] = mergePaper(published, merged[0]);
    }
    return { papers: merged, source: 'all', detected, ...(warnings.length ? { warnings } : {}) };
  }

  if (detected.kind === 'url') {
    const [oa, cr] = await Promise.allSettled([
      searchOpenAlex(detected.value, { ...options, limit: 5 }),
      searchCrossref(detected.value, { ...options, limit: 5 }),
    ]);
    const found: LiteratureSearchPaper[] = [];
    if (oa.status === 'fulfilled') found.push(...oa.value);
    if (cr.status === 'fulfilled') found.push(...cr.value);
    return { papers: deduplicateSearchPapers(found).slice(0, limit), source: 'all', detected };
  }

  return searchMultiSource(detected.value, { source: 'all', ...options, limit });
}

export async function searchMultiSource(
  query: string,
  options: LiteratureFetchOptions & { source?: LiteratureSource } = {},
): Promise<LiteratureSearchResult> {
  const source: LiteratureSource = options.source ?? 'all';
  const limit = Math.min(25, Math.max(1, options.limit ?? 12));
  const detected = detectLiteratureInput(query);
  if (detected.kind === 'doi' || detected.kind === 'arxiv') {
    return resolveLiteratureInput(query, options);
  }

  const warnings: string[] = [];
  if (source === 'arxiv') return { papers: await searchArxiv(query, { ...options, limit }), source, detected };
  if (source === 'openalex') return { papers: await searchOpenAlex(query, { ...options, limit }), source, detected };
  if (source === 'crossref') return { papers: await searchCrossref(query, { ...options, limit }), source, detected };
  if (source === 'dblp') return { papers: await searchDblp(query, { ...options, limit }), source, detected };

  const perSource = Math.min(10, Math.max(6, Math.ceil(limit * 0.75)));
  const settled = await Promise.allSettled([
    searchOpenAlex(query, { ...options, limit: perSource }),
    searchArxiv(query, { ...options, limit: perSource }),
    searchDblp(query, { ...options, limit: Math.min(6, perSource) }),
  ]);
  const labels: ConcreteLiteratureSource[] = ['openalex', 'arxiv', 'dblp'];
  const combined: LiteratureSearchPaper[] = [];
  settled.forEach((res, idx) => {
    if (res.status === 'fulfilled') combined.push(...res.value);
    else warnings.push(`${labels[idx]} 暂时不可用`);
  });
  if (!combined.length && warnings.length === labels.length) {
    throw new HttpError(502, '所有文献源均暂时不可用，请检查网络连接后重试。');
  }
  return {
    papers: deduplicateSearchPapers(combined).slice(0, limit),
    source: 'all',
    detected,
    ...(warnings.length ? { warnings } : {}),
  };
}

export function titlesMatchStrongly(a: string, b: string): boolean {
  const na = normalizeTitleKey(a);
  const nb = normalizeTitleKey(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.length >= 20 && nb.length >= 20 && (na.includes(nb) || nb.includes(na))) {
    return Math.min(na.length, nb.length) / Math.max(na.length, nb.length) >= 0.88;
  }
  const ta = new Set(na.split(' ').filter(w => w.length >= 2));
  const tb = new Set(nb.split(' ').filter(w => w.length >= 2));
  if (ta.size < 3 || tb.size < 3) return false;
  let overlap = 0;
  for (const w of ta) if (tb.has(w)) overlap++;
  return overlap / Math.max(ta.size, tb.size) >= 0.9;
}

/** Look up a peer-reviewed published version of a preprint by title via DBLP + OpenAlex + Crossref. */
export async function findPublishedVersion(
  title: string,
  options: LiteratureFetchOptions = {},
): Promise<LiteratureSearchPaper | null> {
  if (!title.trim() || title.trim().length < 10) return null;
  const [dblp, oa, cr] = await Promise.allSettled([
    searchDblp(title, { ...options, limit: 5 }),
    searchOpenAlex(title, { ...options, limit: 5 }),
    searchCrossref(title, { ...options, limit: 5 }),
  ]);
  const candidates: LiteratureSearchPaper[] = [];
  for (const res of [dblp, oa, cr]) {
    if (res.status !== 'fulfilled') continue;
    for (const p of res.value) {
      if (!titlesMatchStrongly(title, p.title)) continue;
      if (p.venueStatus === 'published' || p.venueStatus === 'journal' || p.venueStatus === 'workshop') {
        candidates.push(p);
      }
    }
  }
  if (!candidates.length) return null;
  const merged = deduplicateSearchPapers(candidates);
  merged.sort((a, b) => {
    const score = (p: LiteratureSearchPaper) =>
      (p.source === 'dblp' ? 3 : p.source === 'crossref' ? 2 : 1)
      + (p.doi && !p.doi.startsWith('10.48550/arxiv.') ? 2 : 0)
      + (p.venueStatus === 'published' || p.venueStatus === 'journal' ? 2 : 0);
    return score(b) - score(a);
  });
  return merged[0] ?? null;
}

/** Backwards-compatible arXiv PDF downloader preserved for existing callers & tests. */
export async function downloadLiterature(id: string, upstream: typeof fetch = fetch): Promise<Buffer> {
  arxivId(id);
  const response = await upstream(`https://arxiv.org/pdf/${id}`, { signal: AbortSignal.timeout(60000), redirect: 'error' });
  if (!response.ok) throw new HttpError(502, 'PDF 下载失败，可打开来源页面后手动下载并拖入。');
  return readPdfBuffer(response);
}

async function readPdfBuffer(response: Response): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  if (!reader) throw new HttpError(502, '来源没有返回 PDF 文件。');
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 50 * 1024 * 1024) throw new HttpError(413, 'PDF 超过 50 MB。');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const bytes = Buffer.concat(chunks);
  if (!bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'))) {
    throw new HttpError(502, '来源没有返回 PDF 文件。');
  }
  return bytes;
}

export function isPrivateIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, '').toLowerCase().split('%')[0];
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return true; // Link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    if (/^::ffff:/i.test(ip)) {
      const tail = ip.slice('::ffff:'.length);
      if (net.isIPv4(tail)) return isPrivateIpAddress(tail);
      // Hex-encoded IPv4-mapped IPv6 e.g. ::ffff:7f00:1
      const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
      if (hex) {
        const hi = parseInt(hex[1], 16);
        const lo = parseInt(hex[2], 16);
        return isPrivateIpAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
      }
      return true;
    }
    if (/^(?:fc|fd)[0-9a-f]{2}:/.test(ip) || /^fe[89ab][0-9a-f]:/.test(ip) || /^ff[0-9a-f]{2}:/.test(ip)) return true;
    return false;
  }
  return false;
}

export async function assertSafeHttpsUrl(rawUrl: string, options: { checkDns?: boolean } = {}): Promise<URL> {
  let parsed: URL;
  try { parsed = new URL(rawUrl); } catch { throw new HttpError(400, '无效的 PDF 下载链接。'); }
  if (parsed.protocol !== 'https:') throw new HttpError(400, '仅允许 HTTPS 来源下载 PDF。');
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !host
    || host === 'localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || host.endsWith('.internal')
    || isPrivateIpAddress(host)
  ) {
    throw new HttpError(403, '禁止向内网或本机地址发起文献下载请求。');
  }
  if (options.checkDns && !net.isIP(host)) {
    let records: Array<{ address: string }>;
    try {
      records = await dns.lookup(host, { all: true });
    } catch {
      throw new HttpError(502, `无法解析域名：${host}`);
    }
    if (!records.length || records.some(r => isPrivateIpAddress(r.address))) {
      throw new HttpError(403, '目标域名解析到了本机或内网地址，已阻止请求。');
    }
  }
  return parsed;
}

async function fetchPdfFollowingSafeRedirects(url: string, upstream: typeof fetch): Promise<Buffer> {
  const checkDns = upstream === fetch;
  let current = (await assertSafeHttpsUrl(url, { checkDns })).href;
  for (let hop = 0; hop < 5; hop++) {
    const response = await upstream(current, {
      signal: AbortSignal.timeout(60000),
      redirect: 'manual',
      headers: { Accept: 'application/pdf,*/*;q=0.8', 'User-Agent': USER_AGENT },
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      if (!location) throw new HttpError(502, 'PDF 重定向缺少目标地址。');
      current = (await assertSafeHttpsUrl(new URL(location, current).href, { checkDns })).href;
      continue;
    }
    if (!response.ok) throw new HttpError(502, `PDF 下载失败（HTTP ${response.status}）。`);
    return readPdfBuffer(response);
  }
  throw new HttpError(502, 'PDF 重定向次数过多。');
}

/** Staged OA PDF download chain: explicit pdfUrl -> arXiv PDF -> OpenAlex OA PDF. Never creates PDF-less stubs. */
export async function downloadPaperPdf(
  paper: Pick<LiteratureSearchPaper, 'arxivId' | 'pdfUrl' | 'doi' | 'url'>,
  options: LiteratureFetchOptions = {},
): Promise<{ bytes: Buffer; filename: string; downloadedFrom: string }> {
  const upstream = options.upstream ?? fetch;
  const candidates: string[] = [];
  if (paper.pdfUrl && /^https:\/\//i.test(paper.pdfUrl)) candidates.push(paper.pdfUrl);
  const normArx = normalizeArxivId(paper.arxivId);
  if (normArx) {
    const arxUrl = `https://arxiv.org/pdf/${normArx}`;
    if (!candidates.includes(arxUrl)) candidates.push(arxUrl);
  }
  if (!candidates.length && paper.doi) {
    const oa = await lookupOpenAlexByDoi(paper.doi, options).catch(() => null);
    if (oa?.pdfUrl && /^https:\/\//i.test(oa.pdfUrl)) candidates.push(oa.pdfUrl);
    if (oa?.arxivId) candidates.push(`https://arxiv.org/pdf/${oa.arxivId}`);
  }
  if (!candidates.length) {
    throw new HttpError(422, '未找到开放获取（OA）PDF 直链，请打开来源页面手动下载后拖入。', {
      sourceUrl: paper.url || (paper.doi ? `https://doi.org/${paper.doi}` : ''),
    });
  }
  let lastError: Error | undefined;
  for (const url of candidates) {
    try {
      const bytes = await fetchPdfFollowingSafeRedirects(url, upstream);
      const baseName = normArx
        ? `arxiv-${normArx}.pdf`
        : paper.doi
          ? `doi-${paper.doi.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 80)}.pdf`
          : 'paper.pdf';
      return { bytes, filename: baseName, downloadedFrom: url };
    } catch (error) {
      if (error instanceof HttpError && (error.statusCode === 403 || error.statusCode === 400)) throw error;
      lastError = error as Error;
    }
  }
  throw new HttpError(502, lastError?.message || 'PDF 下载失败，可打开来源页面后手动下载并拖入。', {
    sourceUrl: paper.url || (paper.doi ? `https://doi.org/${paper.doi}` : ''),
  });
}
