import fs from 'node:fs/promises';
import type { ReadingDocument } from '../../shared/reading.ts';
import type { Resource } from '../../shared/workspace-types.ts';
import { paperTitle } from '../../shared/resource-order.ts';
import { assertNoSymlinks, HttpError } from '../security.ts';
import { formatBibTeXEntry, generateCitekey } from '../bibtex.ts';
import { readTopicNotebook } from '../workspace/topic-notebook.ts';
import { cachedLiteratureText, createAnalysisStore } from '../workspace/analysis.ts';
import { extractReadingCardPersistNotes } from '../workspace/reading-cards.ts';
import {
  findPublishedVersion,
  lookupArxivById,
  lookupCrossrefByDoi,
  lookupOpenAlexByDoi,
  searchOpenAlex,
  titlesMatchStrongly,
} from '../workspace/literature.ts';
import type { WorkspaceService } from '../workspace/index.ts';

export interface AgentWorkspaceBridge {
  workspaceRoot: string;
  getWorkspace?: () => Pick<WorkspaceService, 'topics' | 'resources' | 'getResource'> | undefined;
}

const SAFE_ID = /^[a-zA-Z0-9_-]{1,100}$/;

async function readCardNotesSafe(workspaceRoot: string, resourceId: string): Promise<Record<string, string>> {
  if (!SAFE_ID.test(resourceId)) return {};
  try {
    const file = await assertNoSymlinks(workspaceRoot, `workspace/reading-cards/${resourceId}.md`);
    return extractReadingCardPersistNotes(await fs.readFile(file, 'utf8'));
  } catch {
    return {};
  }
}

async function readReadingDocSafe(workspaceRoot: string, resourceId: string): Promise<ReadingDocument | undefined> {
  if (!SAFE_ID.test(resourceId)) return undefined;
  try {
    const file = await assertNoSymlinks(workspaceRoot, `workspace/reading/${resourceId}.json`);
    const doc = JSON.parse(await fs.readFile(file, 'utf8')) as ReadingDocument;
    return doc?.version === 1 ? doc : undefined;
  } catch {
    return undefined;
  }
}

function linkedTopics(workspace: Pick<WorkspaceService, 'topics'>, projectId: string, topicId?: string) {
  const linked = workspace.topics().filter(t => !t.archived && t.paperIds.includes(projectId));
  if (topicId) {
    const exact = linked.find(t => t.id === topicId);
    if (!exact) throw new HttpError(404, '指定课题未关联当前论文，或课题不存在。');
    return [exact];
  }
  return linked;
}

/** Annotation-first query over topics linked to this paper (starred refs, reading cards, excerpts, verified facts). */
export async function queryTopicLibrary(
  bridge: AgentWorkspaceBridge,
  projectId: string,
  args: { query?: string; topicId?: string; limit?: number },
) {
  const workspace = bridge.getWorkspace?.();
  if (!workspace) {
    return { topics: [], papers: [], boundary: '当前工作区文献库服务未连接，无法检索课题文献。' };
  }
  const topics = linkedTopics(workspace, projectId, args.topicId);
  if (!topics.length) {
    return {
      topics: [],
      papers: [],
      boundary: '当前论文尚未关联任何研究课题（topic.paperIds）；请先在学术工作台将论文关联到课题后再查询课题文献库。',
    };
  }

  const analysisStore = createAnalysisStore(bridge.workspaceRoot);
  const starred = new Set<string>();
  const factCountByRes = new Map<string, number>();
  const resourceIds = new Set<string>();

  for (const topic of topics) {
    for (const rid of topic.resourceIds) resourceIds.add(rid);
    try {
      const { notebook } = await readTopicNotebook(bridge.workspaceRoot, topic.id);
      for (const ref of notebook.keyRefs) starred.add(ref.resourceId);
    } catch { /* ignore */ }
    try {
      const analysis = await analysisStore.read(topic.id);
      for (const article of analysis.document.articles) {
        factCountByRes.set(article.resourceId, (factCountByRes.get(article.resourceId) || 0) + article.facts.length);
      }
    } catch { /* ignore */ }
  }

  const terms = (args.query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const limit = Math.min(30, Math.max(1, args.limit ?? 15));
  const candidates = workspace.resources().filter(r => resourceIds.has(r.id) && r.kind === 'file' && /\.pdf$/i.test(r.name));

  const enriched: Array<{
    matched: boolean;
    starred: boolean;
    resourceId: string;
    citekey?: string;
    title: string;
    authors?: string[];
    venue?: string;
    year?: string;
    doi?: string;
    arxivId?: string;
    readingStatus?: string;
    retracted?: boolean;
    tags: string[];
    factCount: number;
    excerptCount: number;
    hasCardNotes: boolean;
    cardNotesPreview?: string;
  }> = [];
  const BATCH = 12;
  for (let i = 0; i < candidates.length; i += BATCH) {
    const slice = candidates.slice(i, i + BATCH);
    const batch = await Promise.all(slice.map(async (r: Resource) => {
      const [cardNotes, reading] = await Promise.all([
        readCardNotesSafe(bridge.workspaceRoot, r.id),
        readReadingDocSafe(bridge.workspaceRoot, r.id),
      ]);
      const cardPreview = [cardNotes['quick-read'], cardNotes['deep-read'], cardNotes['notes']].filter(Boolean).join('\n').slice(0, 600);
      const haystack = [
        paperTitle(r),
        r.titleZh || '',
        r.bib?.authors?.join(' ') || '',
        r.bib?.affiliations?.join(' ') || '',
        r.bib?.venue || r.venue || '',
        r.bib?.year || r.year || '',
        r.bib?.citekey || '',
        r.bib?.doi || '',
        r.bib?.arxivId || '',
        r.bib?.abstract || '',
        r.tags.join(' '),
        cardPreview,
        reading?.content || '',
        ...(reading?.notes.map(n => `${n.quote} ${n.comment}`) || []),
      ].join(' ').toLowerCase();

      const matched = !terms.length || terms.every(t => haystack.includes(t));
      return {
        matched,
        starred: starred.has(r.id),
        resourceId: r.id,
        citekey: r.bib?.citekey,
        title: paperTitle(r),
        authors: r.bib?.authors?.slice(0, 6),
        venue: r.bib?.venue || r.venue,
        year: r.bib?.year || r.year,
        doi: r.bib?.doi,
        arxivId: r.bib?.arxivId,
        readingStatus: r.bib?.readingStatus,
        retracted: r.bib?.retracted,
        tags: r.tags,
        factCount: factCountByRes.get(r.id) || 0,
        excerptCount: reading?.notes.length || 0,
        hasCardNotes: !!cardPreview,
        ...(cardPreview ? { cardNotesPreview: cardPreview.slice(0, 320) } : {}),
      };
    }));
    enriched.push(...batch);
  }

  const filtered = enriched
    .filter(item => item.matched)
    .sort((a, b) => Number(b.starred) - Number(a.starred) || (b.factCount - a.factCount) || (b.excerptCount - a.excerptCount))
    .slice(0, limit)
    .map(({ matched: _m, ...rest }) => rest);

  return {
    topics: topics.map(t => ({ id: t.id, title: t.title, paperCount: t.resourceIds.length })),
    totalMatched: enriched.filter(i => i.matched).length,
    papers: filtered,
    boundary: '以上为关联课题文献库的批注优先索引（重点标记、文献卡笔记、摘录与已核验事实计数）；引用具体结论前须调用 read_paper_evidence 核对页码与原文片段。',
  };
}

/** PaperQA2-style evidence reader returning grounded facts, card notes, excerpts, and matched PDF page snippets. */
export async function readPaperEvidence(
  bridge: AgentWorkspaceBridge,
  projectId: string,
  args: { resourceId: string; query?: string; page?: number },
) {
  const workspace = bridge.getWorkspace?.();
  if (!workspace) throw new HttpError(503, '当前工作区文献库服务未连接。');
  const topics = linkedTopics(workspace, projectId);
  const allowedIds = new Set(topics.flatMap(t => t.resourceIds));
  if (!allowedIds.has(args.resourceId)) {
    throw new HttpError(403, '该文献不属于当前论文关联的研究课题，无法读取。');
  }
  const resource = workspace.getResource(args.resourceId);
  if (!resource) throw new HttpError(404, '文献资源不存在。');

  const analysisStore = createAnalysisStore(bridge.workspaceRoot);
  const facts: Array<{ field: string; entity?: string; value: string; page: number; quote: string; verified: boolean }> = [];
  for (const topic of topics) {
    if (!topic.resourceIds.includes(resource.id)) continue;
    try {
      const file = await analysisStore.read(topic.id);
      const article = file.document.articles.find(a => a.resourceId === resource.id);
      if (article) {
        for (const f of article.facts) {
          facts.push({ field: f.field, entity: f.entity, value: f.value, page: f.page, quote: f.quote, verified: f.verified });
        }
      }
    } catch { /* ignore */ }
  }

  const [cardNotes, reading, pages] = await Promise.all([
    readCardNotesSafe(bridge.workspaceRoot, resource.id),
    readReadingDocSafe(bridge.workspaceRoot, resource.id),
    resource.hash ? cachedLiteratureText(bridge.workspaceRoot, resource.hash).catch(() => undefined) : Promise.resolve(undefined),
  ]);

  const excerpts = (reading?.notes || []).slice(0, 20).map(n => ({
    page: n.page,
    quote: n.quote.slice(0, 600),
    comment: n.comment.slice(0, 400),
  }));

  const pageSnippets: Array<{ page: number; snippet: string }> = [];
  if (pages?.length) {
    if (args.page !== undefined) {
      const hit = pages.find(p => p.page === args.page);
      if (hit) pageSnippets.push({ page: hit.page, snippet: hit.text.slice(0, 3500) });
    } else if (args.query?.trim()) {
      const terms = args.query.trim().toLowerCase().split(/\s+/).filter(t => t.length >= 2);
      const scored = pages.map(p => {
        const lower = p.text.toLowerCase();
        let score = 0;
        let firstPos = -1;
        for (const t of terms) {
          const idx = lower.indexOf(t);
          if (idx >= 0) { score++; if (firstPos < 0 || idx < firstPos) firstPos = idx; }
        }
        return { page: p.page, text: p.text, score, firstPos };
      }).filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.page - b.page).slice(0, 4);
      for (const hit of scored) {
        const start = Math.max(0, hit.firstPos - 250);
        pageSnippets.push({ page: hit.page, snippet: hit.text.slice(start, start + 1400) });
      }
    } else {
      pageSnippets.push({ page: pages[0].page, snippet: pages[0].text.slice(0, 2000) });
    }
  }

  return {
    resourceId: resource.id,
    title: paperTitle(resource),
    bib: resource.bib,
    cardNotes,
    readingContent: reading?.content?.slice(0, 2000) || '',
    excerpts,
    facts: facts.slice(0, 30),
    pageSnippets,
    totalCachedPages: pages?.length || 0,
    boundary: !facts.length && !excerpts.length && !pageSnippets.length
      ? '该文献尚未建立本地全文缓存或文献分析事实；请勿凭记忆臆测原文细节，应先在工作台执行文献分析或告知作者缺少原文证据。'
      : '仅可依据上述已返回页码与原文片段（verified=true 优先）做论断；未出现的数值、实验设置或结论须明确标示为未知。',
  };
}

/** Deterministic BibTeX fetcher — prevents LLMs from fabricating BibTeX entries from memory. */
export async function fetchVerifiedBib(
  bridge: AgentWorkspaceBridge,
  projectId: string,
  args: { resourceId?: string; doi?: string; arxivId?: string; title?: string },
  signal?: AbortSignal,
  upstream: typeof fetch = fetch,
) {
  if (signal?.aborted) throw new DOMException('已取消来源请求。', 'AbortError');
  if (args.resourceId) {
    const workspace = bridge.getWorkspace?.();
    if (!workspace) throw new HttpError(503, '当前工作区文献库服务未连接。');
    const topics = linkedTopics(workspace, projectId);
    const allowedIds = new Set(topics.flatMap(t => t.resourceIds));
    if (!allowedIds.has(args.resourceId)) {
      throw new HttpError(403, '该文献不属于当前论文关联的研究课题，无法读取其书目记录。');
    }
    const res = workspace.getResource(args.resourceId);
    if (!res) throw new HttpError(404, '工作区文献库中未找到指定资源。');
    const title = paperTitle(res);
    const key = generateCitekey({ ...(res.bib ?? {}), title });
    const bibtex = res.bib?.bibtex || formatBibTeXEntry({ ...(res.bib ?? {}), title }, key);
    return {
      status: res.bib?.retracted ? 'retracted' : res.bib?.verifiedAt ? 'verified_workspace' : 'workspace_unverified',
      citekey: key,
      bibtex,
      bib: res.bib,
      boundary: res.bib?.verifiedAt
        ? '来自工作区已核验书目记录，请原样写入 .bib，不要自行改写作者/年份/会议字段。'
        : '来自工作区本地 PDF 元数据（尚未联网核验），建议同时按 DOI/标题复核。',
    };
  }

  const opts = { upstream, workspaceRoot: bridge.workspaceRoot, signal };
  let paper = null;
  if (args.doi) {
    paper = (await lookupCrossrefByDoi(args.doi, opts).catch(() => null))
      || (await lookupOpenAlexByDoi(args.doi, opts).catch(() => null));
  } else if (args.arxivId) {
    paper = await lookupArxivById(args.arxivId, opts).catch(() => null);
    if (paper && paper.venueStatus === 'preprint') {
      const published = await findPublishedVersion(paper.title, opts).catch(() => null);
      if (published) {
        paper = { ...paper, venue: published.venue, venueStatus: published.venueStatus, year: published.year, doi: published.doi || paper.doi, entryType: published.entryType, url: published.url || paper.url };
      }
    }
  } else if (args.title) {
    const found = await searchOpenAlex(args.title, { ...opts, limit: 5 }).catch(() => []);
    paper = found.find(c => titlesMatchStrongly(args.title!, c.title)) ?? null;
  } else {
    throw new HttpError(400, '请提供 resourceId、doi、arxivId 或 title 中的一项。');
  }

  if (signal?.aborted) throw new DOMException('已取消来源请求。', 'AbortError');
  if (!paper) {
    return {
      status: 'unverified',
      reason: '未在 OpenAlex / Crossref / arXiv / DBLP 找到匹配记录；严禁凭记忆编造 BibTeX。',
      boundary: '未核实不必然等于文献不存在，请向作者确认准确 DOI 或标题。',
    };
  }

  const key = generateCitekey({ authors: paper.authors, year: paper.year, title: paper.title });
  const bibtex = formatBibTeXEntry({ ...paper, title: paper.title }, key);
  return {
    status: paper.retracted
      ? 'retracted'
      : paper.venueStatus === 'preprint'
        ? 'verified_preprint'
        : paper.doi
          ? 'verified_doi'
          : 'verified_published',
    citekey: key,
    bibtex,
    source: paper.url || paper.source,
    title: paper.title,
    venue: paper.venue,
    year: paper.year,
    doi: paper.doi,
    retracted: paper.retracted || false,
    boundary: paper.retracted
      ? '警告：权威来源标记该文献已撤稿（retracted），请提醒作者审慎处理。'
      : '请将返回的 bibtex 原样写入 .bib 文件，仅核实了书目元数据存在性，不证明内容支持具体论断。',
  };
}
