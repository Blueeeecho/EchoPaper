import fs from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import type { ReferenceEntry, ReferenceIndex } from '../shared/reference-types.ts';
import type { BibAuditItem, BibAuditReport, PreprintUpgradeCandidate } from '../shared/literature-types.ts';
import { HttpError, assertNoSymlinks, registeredRoot } from './security.ts';
import { document, listFiles, saveDocument } from './files.ts';
import {
  applyBibEntryReplacements,
  extractEntryArxivId,
  formatBibTeXEntry,
  generateCitekey,
  isPreprintBibEntry,
  localBibIntegrityIssues,
  normalizeBibTeX,
  normalizeDoi,
  normalizeTitleKey,
  parseBibTeXBlocks,
  stripBibMarkup,
} from './bibtex.ts';
import {
  findPublishedVersion,
  lookupArxivById,
  lookupCrossrefByDoi,
  lookupOpenAlexByDoi,
  searchOpenAlex,
  titlesMatchStrongly,
} from './workspace/literature.ts';
import type { WorkspaceService } from './workspace/index.ts';

export function parseBibTeX(content: string, file: string): { entries: ReferenceEntry[]; warnings: string[] } {
  const parsed = parseBibTeXBlocks(content, file, { rejectDuplicateFields: true, maxEntries: 20000 });
  return {
    entries: parsed.entries.map(e => ({
      key: e.key,
      type: e.type,
      title: stripBibMarkup(e.fields.title || ''),
      author: stripBibMarkup(e.fields.author || ''),
      year: stripBibMarkup(e.fields.year || e.fields.date || ''),
      doi: stripBibMarkup(e.fields.doi || ''),
      file,
      line: e.line,
    })),
    warnings: parsed.warnings,
  };
}

export async function referenceIndex(root: string): Promise<ReferenceIndex> {
  const result: ReferenceIndex = { entries: [], labels: [], warnings: [] };
  for (const entry of await listFiles(root)) {
    if (entry.type !== 'file' || !(/\.(bib|tex)$/i.test(entry.path)) || (entry.size || 0) > 2 * 1024 * 1024) continue;
    if (!entry.path.startsWith('manuscript/') && !/^reviews\/[^/]+\/response\//.test(entry.path) && !entry.path.startsWith('literature/')) continue;
    const text = await fs.readFile(await assertNoSymlinks(root, entry.path), 'utf8');
    if (entry.path.toLowerCase().endsWith('.bib')) {
      const parsed = parseBibTeX(text, entry.path);
      const remaining = 20000 - result.entries.length - result.labels.length;
      result.entries.push(...parsed.entries.slice(0, remaining));
      result.warnings.push(...parsed.warnings);
    } else {
      for (const [line, raw] of text.split('\n').entries()) {
        const code = raw.replace(/(?<!\\)%.*/, '');
        for (const m of code.matchAll(/\\label\s*\{([^{}]+)\}/g)) {
          if (result.entries.length + result.labels.length >= 20000) break;
          result.labels.push({ key: m[1], file: entry.path, line: line + 1, context: code.trim().slice(0, 180) });
        }
      }
    }
    if (result.entries.length + result.labels.length >= 20000) { result.warnings.push('条目达到 20000，索引已截断。'); break; }
  }
  for (const [name, values] of [['引用键', result.entries], ['标签', result.labels]] as const) {
    const counts = new Map<string, number>();
    for (const v of values) counts.set(v.key, (counts.get(v.key) || 0) + 1);
    for (const [k, count] of counts) if (count > 1) result.warnings.push(`${name} ${k} 重复 ${count} 次，请核对。`);
  }
  return result;
}

function defaultBibPath(files: ReadonlyArray<{ type: string; path: string }>): string {
  const manuscriptBibs = files.filter(f => f.type === 'file' && f.path.startsWith('manuscript/') && f.path.toLowerCase().endsWith('.bib'));
  return manuscriptBibs[0]?.path || 'manuscript/references.bib';
}

function validateBibPath(bibPath: unknown): string {
  if (typeof bibPath !== 'string' || !bibPath.startsWith('manuscript/') || !bibPath.toLowerCase().endsWith('.bib')) {
    throw new HttpError(400, '请选择 manuscript/ 下的 .bib 文件。');
  }
  return bibPath;
}

async function scanManuscriptCitations(root: string): Promise<{ citedCounts: Map<string, number>; allCitations: Array<{ key: string; file: string; line: number }> }> {
  const citedCounts = new Map<string, number>();
  const allCitations: Array<{ key: string; file: string; line: number }> = [];
  const citeRe = /\\(?:[a-zA-Z]*cite[a-zA-Z]*)\*?(?:\[[^\]]*\]){0,2}\{([^{}]+)\}/g;
  for (const entry of await listFiles(root)) {
    if (entry.type !== 'file' || !entry.path.startsWith('manuscript/') || !entry.path.toLowerCase().endsWith('.tex') || (entry.size || 0) > 2 * 1024 * 1024) continue;
    const text = await fs.readFile(await assertNoSymlinks(root, entry.path), 'utf8');
    for (const [idx, rawLine] of text.split('\n').entries()) {
      const code = rawLine.replace(/(?<!\\)%.*/, '');
      for (const m of code.matchAll(citeRe)) {
        for (const rawKey of m[1].split(',')) {
          const key = rawKey.trim();
          if (!key) continue;
          citedCounts.set(key, (citedCounts.get(key) || 0) + 1);
          allCitations.push({ key, file: entry.path, line: idx + 1 });
        }
      }
    }
  }
  return { citedCounts, allCitations };
}

export async function auditProjectBibliography(
  root: string,
  options: { online?: boolean; upstream?: typeof fetch; workspaceRoot?: string } = {},
): Promise<BibAuditReport> {
  const files = await listFiles(root);
  const bibFiles = files.filter(f => f.type === 'file' && f.path.startsWith('manuscript/') && f.path.toLowerCase().endsWith('.bib') && (f.size || 0) <= 2 * 1024 * 1024);
  const { citedCounts, allCitations } = await scanManuscriptCitations(root);
  const warnings: string[] = [];
  const parsedAll: Array<{ file: string; entry: ReturnType<typeof parseBibTeXBlocks>['entries'][number] }> = [];
  const keyCounts = new Map<string, number>();

  for (const bf of bibFiles) {
    const content = await fs.readFile(await assertNoSymlinks(root, bf.path), 'utf8');
    const parsed = parseBibTeXBlocks(content, bf.path);
    warnings.push(...parsed.warnings);
    for (const entry of parsed.entries) {
      parsedAll.push({ file: bf.path, entry });
      keyCounts.set(entry.key, (keyCounts.get(entry.key) || 0) + 1);
    }
  }

  const definedKeys = new Set(parsedAll.map(p => p.entry.key));
  const missingSeen = new Set<string>();
  const missingCitations: Array<{ key: string; file: string; line: number }> = [];
  for (const c of allCitations) {
    if (!definedKeys.has(c.key) && !missingSeen.has(`${c.key}:${c.file}:${c.line}`)) {
      missingSeen.add(`${c.key}:${c.file}:${c.line}`);
      missingCitations.push(c);
    }
  }

  const online = options.online === true;
  const entries: BibAuditItem[] = [];
  const BATCH = 4;

  for (let i = 0; i < parsedAll.length; i += BATCH) {
    const slice = parsedAll.slice(i, i + BATCH);
    const batchItems = await Promise.all(slice.map(async ({ file, entry }): Promise<BibAuditItem> => {
      const title = stripBibMarkup(entry.fields.title || '');
      const author = stripBibMarkup(entry.fields.author || entry.fields.editor || '');
      const year = stripBibMarkup(entry.fields.year || entry.fields.date || '');
      const doi = normalizeDoi(entry.fields.doi);
      const isPreprint = isPreprintBibEntry(entry);
      const issues = localBibIntegrityIssues(entry);
      if ((keyCounts.get(entry.key) || 0) > 1) issues.push(`引用键 ${entry.key} 重复出现`);
      const citedCount = citedCounts.get(entry.key) || 0;

      if (!online) {
        return {
          key: entry.key, file, line: entry.line, title, author, year, doi, citedCount, isPreprint,
          status: 'local_only', issues,
        };
      }

      try {
        const arxiv = extractEntryArxivId(entry);
        let matched = null;
        if (doi && !doi.startsWith('10.48550/arxiv.')) {
          matched = (await lookupCrossrefByDoi(doi, options).catch(() => null))
            || (await lookupOpenAlexByDoi(doi, options).catch(() => null));
        }
        if (!matched && arxiv) {
          matched = await lookupArxivById(arxiv, options).catch(() => null);
        }
        if (!matched && title.length >= 10) {
          const candidates = await searchOpenAlex(title, { ...options, limit: 5 }).catch(() => []);
          matched = candidates.find(c => titlesMatchStrongly(title, c.title)) ?? null;
        }

        if (!matched) {
          return {
            key: entry.key, file, line: entry.line, title, author, year, doi, citedCount, isPreprint,
            status: 'unverified', issues: [...issues, '未在 Crossref / OpenAlex / arXiv 找到匹配记录（请人工核对是否虚构或拼写有误）'],
          };
        }

        if (matched.retracted) {
          return {
            key: entry.key, file, line: entry.line, title, author, year, doi, citedCount, isPreprint,
            status: 'retracted', retracted: true, source: matched.url || matched.source,
            matchedTitle: matched.title, matchedVenue: matched.venue, matchedYear: matched.year, matchedDoi: matched.doi,
            issues: [...issues, '来源标记该文献已撤稿（retracted）'],
          };
        }

        if (title && !titlesMatchStrongly(title, matched.title)) {
          issues.push(`标题与权威记录差异较大：${matched.title}`);
        }
        if (year && matched.year && Math.abs(Number(year.slice(0, 4)) - Number(matched.year.slice(0, 4))) > 1) {
          issues.push(`年份与来源记录（${matched.year}）不一致`);
        }

        // Check if preprint can be upgraded to published archival venue
        if (isPreprint) {
          const published = await findPublishedVersion(matched.title || title, options).catch(() => null);
          if (published) {
            const suggestedBibtex = formatBibTeXEntry({ ...published, title: published.title }, entry.key);
            return {
              key: entry.key, file, line: entry.line, title, author, year, doi, citedCount, isPreprint: true,
              status: 'preprint_upgradable', source: published.url || published.source,
              matchedTitle: published.title, matchedVenue: published.venue, matchedYear: published.year, matchedDoi: published.doi,
              suggestedBibtex, issues,
            };
          }
          return {
            key: entry.key, file, line: entry.line, title, author, year, doi, citedCount, isPreprint: true,
            status: issues.some(s => s.includes('差异') || s.includes('不一致')) ? 'metadata_mismatch' : 'verified_preprint',
            source: matched.url || matched.source,
            matchedTitle: matched.title, matchedVenue: matched.venue, matchedYear: matched.year, matchedDoi: matched.doi,
            issues,
          };
        }

        const hasMismatch = issues.some(s => s.includes('差异') || s.includes('不一致'));
        return {
          key: entry.key, file, line: entry.line, title, author, year, doi, citedCount, isPreprint: false,
          status: hasMismatch ? 'metadata_mismatch' : doi ? 'verified_doi' : 'verified_published',
          source: matched.url || matched.source,
          matchedTitle: matched.title, matchedVenue: matched.venue, matchedYear: matched.year, matchedDoi: matched.doi,
          issues,
        };
      } catch {
        return {
          key: entry.key, file, line: entry.line, title, author, year, doi, citedCount, isPreprint,
          status: 'unverified', issues: [...issues, '联网核验暂时失败，请稍后重试'],
        };
      }
    }));
    entries.push(...batchItems);
  }

  return {
    checkedAt: new Date().toISOString(),
    online,
    summary: {
      total: entries.length,
      verified: entries.filter(e => ['verified_doi', 'verified_published', 'verified_preprint'].includes(e.status)).length,
      preprintUpgradable: entries.filter(e => e.status === 'preprint_upgradable').length,
      issues: entries.filter(e => e.issues.length > 0).length,
      retracted: entries.filter(e => e.status === 'retracted').length,
      unverified: entries.filter(e => e.status === 'unverified').length,
      missingCitations: missingCitations.length,
      uncitedEntries: entries.filter(e => e.citedCount === 0).length,
    },
    entries,
    missingCitations,
    warnings,
    boundary: online
      ? '联网审计核对书目元数据存在性、撤稿标记与预印本正式发表状态；未核实不必然等于文献不存在，也不证明论断内容被原文支持。'
      : '离线审计仅检查 BibTeX 语法完整性、重复键与正文 \\cite{} 覆盖，不替代联网元数据核验。',
  };
}

export async function findPreprintUpgradesInFile(
  root: string,
  bibPath: string,
  options: { upstream?: typeof fetch; workspaceRoot?: string; keys?: string[] } = {},
): Promise<{ path: string; hash: string; candidates: PreprintUpgradeCandidate[]; nextContent: string }> {
  const doc = await document(root, bibPath);
  const parsed = parseBibTeXBlocks(doc.content, bibPath);
  const keyFilter = options.keys?.length ? new Set(options.keys) : undefined;
  const candidates: PreprintUpgradeCandidate[] = [];
  const replacements: Array<{ start: number; end: number; replacement: string }> = [];

  for (const entry of parsed.entries) {
    if (keyFilter && !keyFilter.has(entry.key)) continue;
    if (!isPreprintBibEntry(entry)) continue;
    const title = stripBibMarkup(entry.fields.title || '');
    if (title.length < 10) continue;
    const published = await findPublishedVersion(title, options).catch(() => null);
    if (!published || !published.venue) continue;
    // Strictly preserve original citekey!
    const afterBibtex = formatBibTeXEntry({ ...published, title: published.title }, entry.key);
    candidates.push({
      key: entry.key,
      file: bibPath,
      line: entry.line,
      title: published.title,
      fromVenue: stripBibMarkup(entry.fields.journal || entry.fields.booktitle || 'arXiv preprint'),
      toVenue: published.venue,
      toYear: published.year || stripBibMarkup(entry.fields.year || ''),
      ...(published.doi ? { toDoi: published.doi } : {}),
      source: published.url || published.source,
      beforeBibtex: entry.raw,
      afterBibtex,
    });
    replacements.push({ start: entry.start, end: entry.end, replacement: afterBibtex });
  }

  return {
    path: bibPath,
    hash: doc.hash,
    candidates,
    nextContent: applyBibEntryReplacements(doc.content, replacements),
  };
}

export async function registerReferenceRoutes(app: FastifyInstance, workspaceRoot: string, workspace?: WorkspaceService) {
  app.post<{ Params: { id: string }; Body: { content: unknown } }>('/api/projects/:id/references/validate', async request => {
    const root = await registeredRoot(workspaceRoot, request.params.id);
    if (typeof request.body?.content !== 'string' || Buffer.byteLength(request.body.content, 'utf8') > 2 * 1024 * 1024) {
      throw new HttpError(400, 'BibTeX 内容无效或超过 2 MB。');
    }
    const parsed = parseBibTeX(request.body.content, '导入内容');
    if (parsed.warnings.length || !parsed.entries.length) {
      throw new HttpError(400, parsed.warnings.join('；') || '未识别到文献条目。');
    }
    const existing = await referenceIndex(root), seen = new Set(existing.entries.map(e => e.key));
    for (const e of parsed.entries) {
      if (seen.has(e.key)) throw new HttpError(409, `引用键 ${e.key} 重复，未写入。`);
      seen.add(e.key);
    }
    return parsed;
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/references', async request => referenceIndex(await registeredRoot(workspaceRoot, request.params.id)));

  app.post<{ Params: { id: string }; Body: { resourceIds?: unknown; bibPath?: unknown; expectedHash?: unknown } }>(
    '/api/projects/:id/references/import-resources',
    async request => {
      if (!workspace) throw new HttpError(503, '工作区文献库服务尚未就绪。');
      const root = await registeredRoot(workspaceRoot, request.params.id);
      const body = request.body ?? {};
      if (!Array.isArray(body.resourceIds) || !body.resourceIds.length || body.resourceIds.length > 200 || body.resourceIds.some(v => typeof v !== 'string' || !v.trim())) {
        throw new HttpError(400, '请提供至少一个有效的文献资源 ID。');
      }
      const files = await listFiles(root);
      const bibPath = body.bibPath === undefined ? defaultBibPath(files) : validateBibPath(body.bibPath);

      let currentContent = '';
      let currentHash: string | null = null;
      try {
        const doc = await document(root, bibPath);
        currentContent = doc.content;
        currentHash = doc.hash;
      } catch (error) {
        if (!(error instanceof HttpError && error.statusCode === 404)) throw error;
      }
      if (body.expectedHash !== null && (typeof body.expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(body.expectedHash))) {
        throw new HttpError(400, '写入 .bib 必须提供 expectedHash（新建文件传 null）。');
      }
      if (body.expectedHash !== currentHash) {
        throw new HttpError(409, `${bibPath} 已有新修改，请刷新后重试。`, { currentHash });
      }

      const existingParsed = parseBibTeXBlocks(currentContent, bibPath);
      const existingKeys = new Set(existingParsed.entries.map(e => e.key));
      const existingDois = new Set(existingParsed.entries.map(e => normalizeDoi(e.fields.doi)).filter(Boolean));
      const existingTitles = new Set(existingParsed.entries.map(e => normalizeTitleKey(e.fields.title)).filter(t => t.length >= 12));

      const appendedBlocks: string[] = [];
      const imported: Array<{ resourceId: string; key: string; title: string }> = [];
      const skipped: Array<{ resourceId: string; reason: string; key?: string }> = [];

      for (const resourceId of [...new Set(body.resourceIds as string[])]) {
        const res = workspace.getResource(resourceId);
        if (!res) { skipped.push({ resourceId, reason: '资料库中未找到该文献' }); continue; }
        const title = res.title || res.name.replace(/\.pdf$/i, '');
        const doi = normalizeDoi(res.bib?.doi);
        const titleKey = normalizeTitleKey(title);
        if (res.bib?.citekey && existingKeys.has(res.bib.citekey)) {
          skipped.push({ resourceId, reason: '引用键已存在', key: res.bib.citekey });
          continue;
        }
        if (doi && existingDois.has(doi)) {
          skipped.push({ resourceId, reason: '相同 DOI 已存在' });
          continue;
        }
        if (titleKey && existingTitles.has(titleKey)) {
          skipped.push({ resourceId, reason: '相同标题文献已存在' });
          continue;
        }
        const key = generateCitekey({ ...(res.bib ?? {}), title }, existingKeys);
        const storedBib = res.bib?.bibtex ? parseBibTeXBlocks(res.bib.bibtex, 'stored', { rejectDuplicateFields: true }) : undefined;
        const entry = storedBib && !storedBib.warnings.length && storedBib.entries.length === 1 && storedBib.entries[0].key === key
          ? res.bib!.bibtex!.trim()
          : formatBibTeXEntry({ ...(res.bib ?? {}), title }, key, existingKeys);
        existingKeys.add(key);
        if (doi) existingDois.add(doi);
        if (titleKey) existingTitles.add(titleKey);
        appendedBlocks.push(entry);
        imported.push({ resourceId, key, title });
      }

      let savedHash = currentHash;
      if (appendedBlocks.length) {
        const prefix = currentContent.trimEnd();
        const nextContent = `${prefix ? prefix + '\n\n' : ''}${appendedBlocks.join('\n\n')}\n`;
        const saved = await saveDocument(root, bibPath, nextContent, currentHash);
        savedHash = saved.hash;
        await workspace.markResourcesCited(imported.map(i => i.resourceId));
      }
      return { path: bibPath, hash: savedHash, imported, skipped, index: await referenceIndex(root) };
    },
  );

  app.post<{ Params: { id: string }; Body: { online?: unknown } }>(
    '/api/projects/:id/references/audit',
    async request => {
      const root = await registeredRoot(workspaceRoot, request.params.id);
      const online = request.body?.online !== false;
      return auditProjectBibliography(root, { online, workspaceRoot });
    },
  );

  app.post<{ Params: { id: string }; Body: { bibPath?: unknown; apply?: unknown; expectedHash?: unknown; keys?: unknown } }>(
    '/api/projects/:id/references/upgrade-preprints',
    async request => {
      const root = await registeredRoot(workspaceRoot, request.params.id);
      const body = request.body ?? {};
      const files = await listFiles(root);
      const bibPath = body.bibPath === undefined ? defaultBibPath(files) : validateBibPath(body.bibPath);
      const keys = Array.isArray(body.keys) ? body.keys.filter((k): k is string => typeof k === 'string') : undefined;
      const result = await findPreprintUpgradesInFile(root, bibPath, { workspaceRoot, keys });
      if (body.apply === true) {
        if (typeof body.expectedHash !== 'string') throw new HttpError(400, '应用预印本升级需要 expectedHash。');
        if (body.expectedHash !== result.hash) throw new HttpError(409, `${bibPath} 已发生变化，请重新预览升级后再应用。`);
        if (result.candidates.length) {
          const saved = await saveDocument(root, bibPath, result.nextContent, body.expectedHash);
          return { ...result, applied: true, hash: saved.hash, index: await referenceIndex(root) };
        }
      }
      return { ...result, applied: false };
    },
  );

  app.post<{ Params: { id: string }; Body: { bibPath?: unknown; apply?: unknown; expectedHash?: unknown } }>(
    '/api/projects/:id/references/tidy',
    async request => {
      const root = await registeredRoot(workspaceRoot, request.params.id);
      const body = request.body ?? {};
      const files = await listFiles(root);
      const bibPath = body.bibPath === undefined ? defaultBibPath(files) : validateBibPath(body.bibPath);
      const doc = await document(root, bibPath);
      const { citedCounts } = await scanManuscriptCitations(root);
      const tidied = normalizeBibTeX(doc.content, new Set(citedCounts.keys()));
      const parseWarnings = parseBibTeXBlocks(doc.content, bibPath).warnings;
      const unsafeReason = parseWarnings.length
        ? `文件存在 BibTeX 语法告警（${parseWarnings[0]}），为防止丢失条目已禁止自动覆写，请先修复语法。`
        : tidied.hasMacros
          ? '文件包含 @string 或 @preamble 宏定义，为避免丢失宏定义已禁止自动覆写。'
          : undefined;
      const changed = tidied.content !== doc.content;
      if (body.apply === true) {
        if (unsafeReason) throw new HttpError(400, unsafeReason);
        if (typeof body.expectedHash !== 'string') throw new HttpError(400, '应用规范整理需要 expectedHash。');
        if (body.expectedHash !== doc.hash) throw new HttpError(409, `${bibPath} 已发生变化，请刷新后重试。`);
        if (changed) {
          const saved = await saveDocument(root, bibPath, tidied.content, body.expectedHash);
          return { path: bibPath, hash: saved.hash, applied: true, changed, ...tidied, index: await referenceIndex(root) };
        }
      }
      return { path: bibPath, hash: doc.hash, applied: false, changed, ...(unsafeReason ? { unsafeReason } : {}), ...tidied };
    },
  );
}
