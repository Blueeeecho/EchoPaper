import type { PaperBibliography, ReadingStatus, VenueStatus } from '../../shared/literature-types.ts';
import type { PdfDuplicateHint, Resource } from '../../shared/workspace-types.ts';
import {
  baseArxivId,
  formatBibTeXEntry,
  generateCitekey,
  normalizeArxivId,
  normalizeDoi,
  normalizeTitleKey,
} from '../bibtex.ts';
import { HttpError } from '../security.ts';
import {
  extractIdentifiersFromPdfText,
  findPublishedVersion,
  lookupArxivById,
  lookupCrossrefByDoi,
  lookupOpenAlexByDoi,
  paperToBibliography,
  searchOpenAlex,
  titlesMatchStrongly,
} from './literature.ts';

const READING_STATUSES = new Set<ReadingStatus>(['unread', 'skimming', 'deep_read', 'cited']);
const VENUE_STATUSES = new Set<VenueStatus>(['preprint', 'published', 'journal', 'workshop', 'unknown']);

export function existingCitekeys(resources: readonly Resource[], excludeId?: string): Set<string> {
  const keys = new Set<string>();
  for (const r of resources) {
    if (r.id === excludeId) continue;
    if (r.bib?.citekey) keys.add(r.bib.citekey);
  }
  return keys;
}

export function mergeBibliography(
  existing: PaperBibliography | undefined,
  incoming: PaperBibliography | undefined,
  title: string | undefined,
  usedKeys: ReadonlySet<string>,
): PaperBibliography | undefined {
  if (!existing && !incoming) return undefined;
  const base = existing ?? {};
  const next = incoming ?? {};
  // Preserve already-pinned citekey unless incoming explicitly overrides via manual patch.
  const pinnedKey = base.citekey || next.citekey;
  const preferIncomingVenue = Boolean(
    next.venue
    && (
      !base.venue
      || base.venueStatus === 'preprint'
      || next.venueStatus === 'published'
      || next.venueStatus === 'journal'
    ),
  );
  const merged: PaperBibliography = {
    ...base,
    ...(next.doi ? { doi: normalizeDoi(next.doi) } : {}),
    ...(next.arxivId ? { arxivId: normalizeArxivId(next.arxivId) } : {}),
    ...(next.openAlexId ? { openAlexId: next.openAlexId } : {}),
    ...(next.authors?.length && (!base.authors?.length || next.authors.length >= base.authors.length) ? { authors: next.authors } : {}),
    ...(next.affiliations?.length && (!base.affiliations?.length || next.affiliations.length >= base.affiliations.length) ? { affiliations: next.affiliations } : {}),
    ...(next.abstract && (!base.abstract || next.abstract.length > base.abstract.length) ? { abstract: next.abstract } : {}),
    ...(next.abstractZh ? { abstractZh: next.abstractZh } : {}),
    ...(preferIncomingVenue ? { venue: next.venue, venueStatus: next.venueStatus ?? base.venueStatus } : {}),
    ...(next.year && (!base.year || preferIncomingVenue) ? { year: next.year } : {}),
    ...(next.url && !base.url ? { url: next.url } : {}),
    ...(next.pdfUrl && !base.pdfUrl ? { pdfUrl: next.pdfUrl } : {}),
    ...(typeof next.citationCount === 'number' ? { citationCount: next.citationCount } : {}),
    ...(next.retracted !== undefined ? { retracted: next.retracted } : {}),
    ...(next.entryType && (!base.entryType || preferIncomingVenue) ? { entryType: next.entryType } : {}),
    ...(base.readingStatus || next.readingStatus ? { readingStatus: base.readingStatus ?? next.readingStatus } : {}),
    ...(next.verifiedSource ? { verifiedSource: next.verifiedSource } : {}),
    ...(next.verifiedAt ? { verifiedAt: next.verifiedAt } : {}),
  };
  const citekey = generateCitekey({ ...merged, citekey: pinnedKey, title }, usedKeys);
  merged.citekey = citekey;
  merged.bibtex = formatBibTeXEntry({ ...merged, title }, citekey);
  return merged;
}

export function sanitizeBibPatch(
  raw: unknown,
  current: PaperBibliography | undefined,
  title: string | undefined,
  usedKeys: ReadonlySet<string>,
): PaperBibliography {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, '书目元数据格式无效。');
  const input = raw as Record<string, unknown>;
  const next: PaperBibliography = { ...(current ?? {}) };

  const setString = (key: keyof PaperBibliography, max: number, normalize?: (v: string) => string) => {
    if (!Object.hasOwn(input, key)) return;
    const val = input[key];
    if (val === null || val === '') { delete next[key]; return; }
    if (typeof val !== 'string' || val.length > max) throw new HttpError(400, `书目字段 ${String(key)} 无效。`);
    const cleaned = normalize ? normalize(val) : val.trim();
    if (cleaned) (next as Record<string, unknown>)[key] = cleaned;
    else delete next[key];
  };

  setString('doi', 300, normalizeDoi);
  setString('arxivId', 60, v => normalizeArxivId(v) || v.trim());
  setString('venue', 300);
  setString('year', 20);
  setString('abstract', 20000);
  setString('abstractZh', 20000);
  setString('url', 1000);
  setString('bibtex', 20000);

  if (Object.hasOwn(input, 'citekey')) {
    const val = input.citekey;
    if (val === null || val === '') delete next.citekey;
    else if (typeof val !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:._-]{0,79}$/.test(val.trim())) {
      throw new HttpError(400, '引用键仅支持字母、数字及 :._- 字符。');
    } else next.citekey = val.trim();
  }
  if (Object.hasOwn(input, 'readingStatus')) {
    const val = input.readingStatus;
    if (val === null || val === '') delete next.readingStatus;
    else if (typeof val !== 'string' || !READING_STATUSES.has(val as ReadingStatus)) {
      throw new HttpError(400, '阅读状态无效。');
    } else next.readingStatus = val as ReadingStatus;
  }
  if (Object.hasOwn(input, 'venueStatus')) {
    const val = input.venueStatus;
    if (val === null || val === '') delete next.venueStatus;
    else if (typeof val !== 'string' || !VENUE_STATUSES.has(val as VenueStatus)) {
      throw new HttpError(400, '发表状态无效。');
    } else next.venueStatus = val as VenueStatus;
  }
  for (const listKey of ['authors', 'affiliations'] as const) {
    if (!Object.hasOwn(input, listKey)) continue;
    const val = input[listKey];
    if (val === null) { delete next[listKey]; continue; }
    if (!Array.isArray(val) || val.length > 100 || val.some(v => typeof v !== 'string' || v.length > 200)) {
      throw new HttpError(400, `书目字段 ${listKey} 必须是字符串数组。`);
    }
    const cleaned = [...new Set(val.map(v => v.trim()).filter(Boolean))];
    if (cleaned.length) next[listKey] = cleaned;
    else delete next[listKey];
  }

  if (!next.citekey) next.citekey = generateCitekey({ ...next, title }, usedKeys);
  if (!Object.hasOwn(input, 'bibtex') || !next.bibtex) {
    next.bibtex = formatBibTeXEntry({ ...next, title }, next.citekey);
  }
  return next;
}

export function findCompoundDuplicate(
  resources: readonly Resource[],
  candidate: { id?: string; hash?: string; title?: string; bib?: PaperBibliography },
): PdfDuplicateHint | undefined {
  const doi = normalizeDoi(candidate.bib?.doi);
  const arx = baseArxivId(candidate.bib?.arxivId);
  const titleKey = normalizeTitleKey(candidate.title);

  for (const r of resources) {
    if (r.id === candidate.id || r.missing || r.kind !== 'file' || !/\.pdf$/i.test(r.name)) continue;
    if (candidate.hash && r.hash === candidate.hash) continue;
    if (doi && normalizeDoi(r.bib?.doi) === doi) {
      return { resourceId: r.id, match: 'doi', title: r.title, name: r.name };
    }
    if (arx && baseArxivId(r.bib?.arxivId) === arx) {
      return { resourceId: r.id, match: 'arxiv', title: r.title, name: r.name };
    }
    if (titleKey && titleKey.length >= 16 && normalizeTitleKey(r.title) === titleKey) {
      return { resourceId: r.id, match: 'title', title: r.title, name: r.name };
    }
  }
  return undefined;
}

/** Reverse-lookup a local PDF's metadata via DOI -> arXiv ID -> title across OpenAlex, Crossref, DBLP, and arXiv. */
export async function enrichResourceBibliography(
  resource: Resource,
  pdfText: string | undefined,
  usedKeys: ReadonlySet<string>,
  options: { upstream?: typeof fetch; workspaceRoot?: string } = {},
): Promise<{ bib: PaperBibliography; title?: string; matched: boolean }> {
  const extracted = pdfText ? extractIdentifiersFromPdfText(pdfText) : {};
  const doi = normalizeDoi(resource.bib?.doi || extracted.doi);
  const arxivFromName = !/^doi-/i.test(resource.name)
    ? (/(?:arxiv[_:-]|^)(?<!\d)(\d{4}\.\d{4,5}(?:v\d+)?)(?!\d)/i.exec(resource.name)?.[1])
    : undefined;
  const arx = normalizeArxivId(resource.bib?.arxivId || extracted.arxivId || arxivFromName);
  const queryTitle = resource.title?.trim() || '';

  let paper = null;
  if (doi && !doi.startsWith('10.48550/arxiv.')) {
    paper = (await lookupOpenAlexByDoi(doi, options).catch(() => null))
      || (await lookupCrossrefByDoi(doi, options).catch(() => null));
  }
  if (!paper && arx) {
    paper = (await lookupArxivById(arx, options).catch(() => null))
      || (await lookupOpenAlexByDoi(`10.48550/arXiv.${baseArxivId(arx)}`, options).catch(() => null));
  }
  if (!paper && queryTitle.length >= 10) {
    const candidates = await searchOpenAlex(queryTitle, { ...options, limit: 5 }).catch(() => []);
    paper = candidates.find(c => titlesMatchStrongly(queryTitle, c.title)) ?? null;
  }

  // If only a preprint was found, check DBLP/OpenAlex/Crossref for an archival published version.
  if (paper && paper.venueStatus === 'preprint') {
    const published = await findPublishedVersion(paper.title || queryTitle, options).catch(() => null);
    if (published) {
      paper = {
        ...paper,
        venue: published.venue || paper.venue,
        venueStatus: published.venueStatus || paper.venueStatus,
        year: published.year || paper.year,
        doi: published.doi || paper.doi,
        entryType: published.entryType || paper.entryType,
        url: published.url || paper.url,
      };
    }
  }

  if (paper) {
    const incoming = paperToBibliography(paper, usedKeys, resource.bib?.citekey);
    if (!incoming.affiliations?.length && extracted.affiliations?.length) {
      incoming.affiliations = extracted.affiliations;
    }
    const resolvedTitle = resource.title || paper.title;
    const merged = mergeBibliography(resource.bib, incoming, resolvedTitle, usedKeys)!;
    return { bib: merged, title: resolvedTitle, matched: true };
  }

  // Even when offline or unmatched, persist locally extracted identifiers/affiliations + deterministic citekey.
  const localBib: PaperBibliography = {
    ...(doi ? { doi } : {}),
    ...(arx ? { arxivId: arx } : {}),
    ...(extracted.affiliations?.length ? { affiliations: extracted.affiliations } : {}),
  };
  const merged = mergeBibliography(resource.bib, localBib, resource.title || resource.name, usedKeys)!;
  return { bib: merged, title: resource.title, matched: false };
}
