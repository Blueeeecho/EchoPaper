import {internalRoot} from '../layout.ts';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { HeroFigureMeta, PaperBibliography, ReadingCardResponse } from '../../shared/literature-types.ts';
import type { Resource } from '../../shared/workspace-types.ts';
import { ANALYSIS_FIELDS, type ArticleAnalysis } from '../../shared/literature-analysis.ts';
import { paperTitle } from '../../shared/resource-order.ts';
import { assertNoSymlinks, HttpError } from '../security.ts';
import { atomicWrite, hash, withLock } from '../storage.ts';
import { workspaceMaintenance } from '../agents/maintenance.ts';
import { layoutStore } from './document-layout.ts';
import { decodeImageDataUrl, extractPaperFigures } from './hero-figure.ts';
import { createAnalysisStore } from './analysis.ts';
import type { WorkspaceService } from './index.ts';

const SAFE_ID = /^[a-zA-Z0-9_-]{1,100}$/;
const SYNC_START = '<!-- echopaper:sync:start -->';
const SYNC_END = '<!-- echopaper:sync:end -->';

interface PersistBlockDef {
  id: 'quick-read' | 'deep-read' | 'notes';
  heading: string;
  quickDefault: string;
  deepDefault: string;
}

const PERSIST_BLOCKS: readonly PersistBlockDef[] = [
  {
    id: 'quick-read',
    heading: '## 粗读速记（Quick Read）',
    quickDefault: '- **研究问题**：\n- **核心思路**：\n- **主要结论**：\n- **与本课题关系**：',
    deepDefault: '- **研究问题**：\n- **核心贡献**：\n- **主要结论**：\n- **与本课题差异**：',
  },
  {
    id: 'deep-read',
    heading: '## 深读拆解（Deep Read）',
    quickDefault: '_需要深读时补充方法假设、实验对比与局限边界。_',
    deepDefault: '- **方法与关键假设**：\n- **核心公式 / 算法机制**：\n- **实验设置与主要证据**：\n- **适用边界与局限性**：\n- **可证伪对比 / 复现要点**：',
  },
  {
    id: 'notes',
    heading: '## 作者与 Agent 批注',
    quickDefault: '',
    deepDefault: '',
  },
];

function yamlQuote(value: string): string {
  return JSON.stringify(value.replace(/\r?\n/g, ' ').trim());
}

function renderFrontmatter(resource: Resource, bib?: PaperBibliography): string {
  const title = paperTitle(resource);
  const lines = [
    '---',
    `resourceId: ${yamlQuote(resource.id)}`,
    `title: ${yamlQuote(title)}`,
  ];
  if (bib?.citekey) lines.push(`citekey: ${yamlQuote(bib.citekey)}`);
  if (bib?.authors?.length) lines.push(`authors: [${bib.authors.slice(0, 12).map(yamlQuote).join(', ')}]`);
  if (bib?.affiliations?.length) lines.push(`affiliations: [${bib.affiliations.slice(0, 8).map(yamlQuote).join(', ')}]`);
  if (bib?.venue || resource.venue) lines.push(`venue: ${yamlQuote(bib?.venue || resource.venue || '')}`);
  if (bib?.year || resource.year) lines.push(`year: ${yamlQuote(bib?.year || resource.year || '')}`);
  if (bib?.doi) lines.push(`doi: ${yamlQuote(bib.doi)}`);
  if (bib?.arxivId) lines.push(`arxivId: ${yamlQuote(bib.arxivId)}`);
  if (bib?.readingStatus) lines.push(`readingStatus: ${yamlQuote(bib.readingStatus)}`);
  if (resource.tags.length) lines.push(`tags: [${resource.tags.map(yamlQuote).join(', ')}]`);
  lines.push(`updatedAt: ${yamlQuote(new Date().toISOString())}`);
  lines.push('---');
  return lines.join('\n');
}

function renderSyncBody(
  resource: Resource,
  data: { bib?: PaperBibliography; heroFigure?: HeroFigureMeta; analysis?: ArticleAnalysis },
): string {
  const bib = data.bib ?? resource.bib;
  const title = paperTitle(resource);
  const parts: string[] = [`# ${title}`];
  if (resource.titleZh) parts.push(`> ${resource.titleZh}`);

  const rows: string[] = [];
  if (bib?.authors?.length) rows.push(`| 作者 | ${bib.authors.slice(0, 12).join(', ')}${bib.authors.length > 12 ? ' 等' : ''} |`);
  if (bib?.affiliations?.length) rows.push(`| 机构 | ${bib.affiliations.slice(0, 6).join(' · ')} |`);
  const venueYear = [bib?.venue || resource.venue, bib?.year || resource.year].filter(Boolean).join(' ');
  if (venueYear) rows.push(`| 出处 | ${venueYear}${bib?.venueStatus === 'preprint' ? '（预印本）' : ''}${bib?.retracted ? ' ⚠️ 已撤稿' : ''} |`);
  if (bib?.citekey) rows.push(`| 引用键 | \`${bib.citekey}\` |`);
  if (bib?.doi) rows.push(`| DOI | [${bib.doi}](https://doi.org/${bib.doi}) |`);
  if (bib?.arxivId) rows.push(`| arXiv | [${bib.arxivId}](https://arxiv.org/abs/${bib.arxivId}) |`);
  if (typeof bib?.citationCount === 'number') rows.push(`| 被引 | ${bib.citationCount} |`);
  if (rows.length) {
    parts.push(['| 字段 | 内容 |', '|---|---|', ...rows].join('\n'));
  }

  if (data.heroFigure?.hasImage) {
    const caption = data.heroFigure.caption.replace(/[[\]]/g, '');
    parts.push(
      `### 核心方法图（p.${data.heroFigure.page}）\n\n![${caption}](/api/workspace/resources/${encodeURIComponent(resource.id)}/hero-figure)\n\n*${data.heroFigure.caption}*`,
    );
  }

  const absZh = bib?.abstractZh || resource.abstractZh;
  const absEn = bib?.abstract || resource.abstract;
  if (absEn || absZh) {
    const absLines = ['### 摘要'];
    if (absZh) absLines.push(absZh);
    if (absEn) absLines.push(absZh ? `<details><summary>英文原摘要</summary>\n\n${absEn}\n\n</details>` : absEn);
    parts.push(absLines.join('\n\n'));
  }

  if (data.analysis?.facts?.length) {
    const verifiedFacts = data.analysis.facts.filter(f => f.verified).slice(0, 8);
    const chosen = verifiedFacts.length ? verifiedFacts : data.analysis.facts.slice(0, 6);
    const factLines = chosen.map(f => {
      const label = ANALYSIS_FIELDS[f.field] || f.field;
      const entity = f.entity ? `**${f.entity}**：` : '';
      return `- [${label} · p.${f.page}${f.verified ? ' ✓' : ''}] ${entity}${f.value}`;
    });
    parts.push(`### 已提取事实摘要\n\n${factLines.join('\n')}`);
  }

  return `${SYNC_START}\n${parts.join('\n\n')}\n${SYNC_END}`;
}

function extractPersistBlock(markdown: string, id: string): string | undefined {
  const startMarker = `<!-- echopaper:persist:${id}:start -->`;
  const endMarker = `<!-- echopaper:persist:${id}:end -->`;
  const start = markdown.indexOf(startMarker);
  if (start < 0) return undefined;
  const bodyStart = start + startMarker.length;
  const end = markdown.indexOf(endMarker, bodyStart);
  if (end < 0) return undefined;
  return markdown.slice(bodyStart, end).replace(/^\n|\n$/g, '');
}

/**
 * Refresh YAML frontmatter and machine-synced region while preserving every `echopaper:persist:*`
 * user/agent section verbatim (inspired by obsidian-zotero-integration persist blocks).
 * Refuses with 409 if non-empty user content has lost all persist markers so notes are never overwritten.
 */
export function syncReadingCardMarkdown(
  existingMarkdown: string | undefined,
  resource: Resource,
  data: { bib?: PaperBibliography; heroFigure?: HeroFigureMeta; analysis?: ArticleAnalysis; template?: 'quick' | 'deep' },
): string {
  const template = data.template ?? 'quick';
  if (existingMarkdown && existingMarkdown.trim()) {
    const anyIntact = PERSIST_BLOCKS.some(b => extractPersistBlock(existingMarkdown, b.id) !== undefined);
    if (!anyIntact) {
      throw new HttpError(409, '文献卡缺少 persist 分区标记，为防止覆盖手写内容已取消自动同步；请恢复标记或手动合并。');
    }
  }
  const frontmatter = renderFrontmatter(resource, data.bib ?? resource.bib);
  const syncBlock = renderSyncBody(resource, data);

  const persistSections = PERSIST_BLOCKS.map(block => {
    const preserved = existingMarkdown ? extractPersistBlock(existingMarkdown, block.id) : undefined;
    const body = preserved !== undefined
      ? preserved
      : `${block.heading}\n\n${template === 'deep' ? block.deepDefault : block.quickDefault}`.trimEnd();
    return `<!-- echopaper:persist:${block.id}:start -->\n${body}\n<!-- echopaper:persist:${block.id}:end -->`;
  });

  // Preserve any custom trailing content added by the author after the last persist block.
  let trailing = '';
  if (existingMarkdown) {
    const lastEndMarker = `<!-- echopaper:persist:${PERSIST_BLOCKS[PERSIST_BLOCKS.length - 1].id}:end -->`;
    const idx = existingMarkdown.indexOf(lastEndMarker);
    if (idx >= 0) {
      const rest = existingMarkdown.slice(idx + lastEndMarker.length).trim();
      if (rest) trailing = `\n\n${rest}`;
    }
  }

  return `${frontmatter}\n\n${syncBlock}\n\n${persistSections.join('\n\n')}${trailing}\n`;
}

export function extractReadingCardPersistNotes(markdown: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const block of PERSIST_BLOCKS) {
    const body = extractPersistBlock(markdown, block.id);
    if (body && body.trim()) out[block.id] = body.trim();
  }
  return out;
}

export function registerReadingCardRoutes(
  app: FastifyInstance,
  workspaceRoot: string,
  workspace: Pick<WorkspaceService, 'resourceFile' | 'topics' | 'getResource' | 'resources'>,
) {
  const store = layoutStore(workspaceRoot);
  const analysisStore = createAnalysisStore(workspaceRoot);

  const cardFile = async (id: string) => {
    if (!SAFE_ID.test(id)) throw new HttpError(400, '资料 ID 无效。');
    return assertNoSymlinks(internalRoot(workspaceRoot),`workspace/reading-cards/${id}.md`, true);
  };

  async function findArticleAnalysis(resourceId: string): Promise<ArticleAnalysis | undefined> {
    for (const topic of workspace.topics()) {
      if (!topic.resourceIds.includes(resourceId)) continue;
      try {
        const file = await analysisStore.read(topic.id);
        const found = file.document.articles.find(a => a.resourceId === resourceId);
        if (found) return found;
      } catch { /* ignore unreadable analysis */ }
    }
    return undefined;
  }

  async function resolveFigures(resourceId: string) {
    const own = await store.readLayout(resourceId).catch(() => undefined);
    if (own) return extractPaperFigures(own);
    const target = workspace.getResource(resourceId);
    if (target?.hash) {
      for (const peer of workspace.resources()) {
        if (peer.id === resourceId || peer.hash !== target.hash || !SAFE_ID.test(peer.id)) continue;
        const peerLayout = await store.readLayout(peer.id).catch(() => undefined);
        if (peerLayout) return extractPaperFigures(peerLayout);
      }
    }
    return [];
  }

  async function resolveHero(resourceId: string) {
    const all = await resolveFigures(resourceId);
    return all[0];
  }

  async function readCard(id: string): Promise<{ content?: string; hash: string | null }> {
    const file = await cardFile(id);
    try {
      const raw = await fs.readFile(file, 'utf8');
      return { content: raw, hash: hash(raw) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { content: undefined, hash: null };
      throw error;
    }
  }

  app.get<{ Params: { id: string }; Querystring: { meta?: string; list?: string; layoutId?: string } }>(
    '/api/workspace/resources/:id/hero-figure',
    async (request, reply) => {
      const id = request.params.id;
      if (!SAFE_ID.test(id)) throw new HttpError(400, '资料 ID 无效。');
      const figures = await resolveFigures(id);
      if (request.query.list === '1') {
        return { figures: figures.filter(f => f.meta.hasImage).map(({meta,fullCaption}) =>
          fullCaption ? {...meta, caption:fullCaption} : meta) };
      }
      const chosen = request.query.layoutId
        ? figures.find(f => f.meta.layoutId === request.query.layoutId)
        : figures[0];
      if (!chosen) throw new HttpError(404, '尚未提取到该文献的核心方法图（需先完成版面解析）。');
      if (request.query.meta === '1') return chosen.meta;
      if (!chosen.dataUrl) throw new HttpError(404, '版面中未缓存该插图图像数据。');
      const decoded = decodeImageDataUrl(chosen.dataUrl);
      if (!decoded) throw new HttpError(404, '插图编码格式不受支持。');
      reply
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', "default-src 'none'; sandbox")
        .header('Cache-Control', 'private, max-age=300')
        .type(decoded.mimeType);
      return reply.send(decoded.bytes);
    },
  );

  app.get<{ Params: { id: string }; Querystring: { template?: string } }>(
    '/api/workspace/resources/:id/card',
    async (request): Promise<ReadingCardResponse> => {
      const id = request.params.id;
      const template = request.query.template === 'deep' ? 'deep' : 'quick';
      const current = await readCard(id);
      const resource = workspace.getResource(id) ?? (await workspace.resourceFile(id)).resource;
      const [hero, analysis] = await Promise.all([resolveHero(id), findArticleAnalysis(id)]);
      const markdown = current.content ?? syncReadingCardMarkdown(undefined, resource, { heroFigure: hero?.meta, analysis, template });
      return {
        resourceId: id,
        markdown,
        hash: current.hash,
        exists: current.hash !== null,
        template,
        ...(hero?.meta ? { heroFigure: hero.meta } : {}),
        ...(resource.bib ? { bib: resource.bib } : {}),
        ...(resource.hash ? { sourceHash: resource.hash } : {}),
      };
    },
  );

  app.put<{ Params: { id: string }; Body: { markdown?: unknown; expectedHash?: unknown } }>(
    '/api/workspace/resources/:id/card',
    { bodyLimit: 2 * 1024 * 1024 },
    async request => {
      const id = request.params.id;
      const markdown = request.body?.markdown;
      const expectedHash = request.body?.expectedHash;
      if (typeof markdown !== 'string' || markdown.length > 500_000 || markdown.includes('\0')) {
        throw new HttpError(400, '文献卡 Markdown 内容无效。');
      }
      if (expectedHash !== null && (typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHash))) {
        throw new HttpError(400, '保存文献卡需要有效的 expectedHash（新建为 null）。');
      }
      return withLock(`reading-card:${workspaceRoot}:${id}`, async () => {
        workspaceMaintenance(workspaceRoot).assertAvailable();
        const resource = workspace.getResource(id);
        if (!resource) throw new HttpError(404, '资源不存在，无法保存文献卡。');
        const current = await readCard(id);
        if (expectedHash !== current.hash) {
          throw new HttpError(409, '文献卡已有其他修改，请刷新比较后保存。', { currentHash: current.hash, currentMarkdown: current.content });
        }
        const file = await cardFile(id);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await atomicWrite(file, markdown);
        const hero = await resolveHero(id);
        return {
          resourceId: id,
          markdown,
          hash: hash(markdown),
          exists: true,
          template: 'quick' as const,
          ...(hero?.meta ? { heroFigure: hero.meta } : {}),
          ...(resource.bib ? { bib: resource.bib } : {}),
          ...(resource.hash ? { sourceHash: resource.hash } : {}),
        };
      });
    },
  );

  app.post<{ Params: { id: string }; Body: { expectedHash?: unknown; template?: unknown } }>(
    '/api/workspace/resources/:id/card/sync',
    async request => {
      const id = request.params.id;
      const expectedHash = request.body?.expectedHash;
      const template = request.body?.template === 'deep' ? 'deep' : 'quick';
      if (expectedHash !== null && (typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHash))) {
        throw new HttpError(400, '同步文献卡需要有效的 expectedHash（新建为 null）。');
      }
      return withLock(`reading-card:${workspaceRoot}:${id}`, async () => {
        workspaceMaintenance(workspaceRoot).assertAvailable();
        const current = await readCard(id);
        if (expectedHash !== current.hash) {
          throw new HttpError(409, '文献卡已有其他修改，请刷新比较后再同步。', { currentHash: current.hash, currentMarkdown: current.content });
        }
        const resource = workspace.getResource(id) ?? (await workspace.resourceFile(id)).resource;
        const [hero, analysis] = await Promise.all([resolveHero(id), findArticleAnalysis(id)]);
        const synced = syncReadingCardMarkdown(current.content, resource, { heroFigure: hero?.meta, analysis, template });
        const file = await cardFile(id);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await atomicWrite(file, synced);
        return {
          resourceId: id,
          markdown: synced,
          hash: hash(synced),
          exists: true,
          template,
          ...(hero?.meta ? { heroFigure: hero.meta } : {}),
          ...(resource.bib ? { bib: resource.bib } : {}),
          ...(resource.hash ? { sourceHash: resource.hash } : {}),
        };
      });
    },
  );
}
