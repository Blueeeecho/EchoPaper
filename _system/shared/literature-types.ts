export type LiteratureSource = 'all' | 'openalex' | 'arxiv' | 'crossref' | 'dblp';
export type ConcreteLiteratureSource = Exclude<LiteratureSource, 'all'>;
export type VenueStatus = 'preprint' | 'published' | 'journal' | 'workshop' | 'unknown';
export type ReadingStatus = 'unread' | 'skimming' | 'deep_read' | 'cited';

export interface PaperBibliography {
  doi?: string;
  arxivId?: string;
  openAlexId?: string;
  authors?: string[];
  affiliations?: string[];
  abstract?: string;
  abstractZh?: string;
  venue?: string;
  venueStatus?: VenueStatus;
  year?: string;
  url?: string;
  pdfUrl?: string;
  citationCount?: number;
  retracted?: boolean;
  citekey?: string;
  bibtex?: string;
  entryType?: string;
  readingStatus?: ReadingStatus;
  verifiedSource?: string;
  verifiedAt?: string;
}

export interface HeroFigureMeta {
  layoutId: string;
  page: number;
  caption: string;
  rect?: [number, number, number, number];
  pageWidth?: number;
  pageHeight?: number;
  sourceHash: string;
  hasImage: boolean;
}

export interface LiteratureSearchPaper {
  id: string;
  source: ConcreteLiteratureSource;
  title: string;
  summary: string;
  authors: string[];
  affiliations?: string[];
  published: string;
  year?: string;
  venue?: string;
  venueStatus?: VenueStatus;
  url: string;
  pdfUrl?: string;
  doi?: string;
  arxivId?: string;
  openAlexId?: string;
  citationCount?: number;
  retracted?: boolean;
  entryType?: string;
  bibtex?: string;
}

export interface DetectedLiteratureInput {
  kind: 'doi' | 'arxiv' | 'url' | 'query';
  raw: string;
  value: string;
}

export interface LiteratureSearchResult {
  papers: LiteratureSearchPaper[];
  source: LiteratureSource;
  detected?: DetectedLiteratureInput;
  warnings?: string[];
}

export interface BatchImportItemResult {
  input: string;
  status: 'imported' | 'reused' | 'already_linked' | 'no_pdf' | 'failed';
  title?: string;
  resourceId?: string;
  url?: string;
  error?: string;
}

export interface ReadingCardResponse {
  resourceId: string;
  markdown: string;
  hash: string | null;
  exists: boolean;
  template: 'quick' | 'deep';
  heroFigure?: HeroFigureMeta;
  bib?: PaperBibliography;
  sourceHash?: string;
}

export type BibAuditStatus =
  | 'verified_doi'
  | 'verified_published'
  | 'verified_preprint'
  | 'preprint_upgradable'
  | 'metadata_mismatch'
  | 'retracted'
  | 'unverified'
  | 'local_only';

export interface BibAuditItem {
  key: string;
  file: string;
  line: number;
  title: string;
  author: string;
  year: string;
  doi: string;
  citedCount: number;
  isPreprint: boolean;
  status: BibAuditStatus;
  issues: string[];
  source?: string;
  retracted?: boolean;
  matchedTitle?: string;
  matchedVenue?: string;
  matchedYear?: string;
  matchedDoi?: string;
  suggestedBibtex?: string;
}

export interface BibAuditReport {
  checkedAt: string;
  online: boolean;
  summary: {
    total: number;
    verified: number;
    preprintUpgradable: number;
    issues: number;
    retracted: number;
    unverified: number;
    missingCitations: number;
    uncitedEntries: number;
  };
  entries: BibAuditItem[];
  missingCitations: Array<{ key: string; file: string; line: number }>;
  warnings: string[];
  boundary: string;
}

export interface PreprintUpgradeCandidate {
  key: string;
  file: string;
  line: number;
  title: string;
  fromVenue: string;
  toVenue: string;
  toYear: string;
  toDoi?: string;
  source: string;
  beforeBibtex: string;
  afterBibtex: string;
}
