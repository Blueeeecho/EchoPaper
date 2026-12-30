import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { entryStates, type ResearchEntry } from '../../shared/research-entries.ts';
import { safeWorkId } from '../../shared/research-targets.ts';
import { validTopicNotebook } from '../../shared/topic-notebook.ts';
import type { ResearchTopic, Resource } from '../../shared/workspace-types.ts';
import { internalRoot, isPortable, topicDirectories } from '../layout.ts';
import { assertNoSymlinks, HttpError, projectId } from '../security.ts';
import { PORTABLE_NOTE_FOLDERS, sameFsPath, topicRelative, type CatalogSourceRoot } from '../workspace/paths.ts';
import { loadSqlite } from './evidence.ts';
import { paperPath, readBytes } from './paths.ts';
import { assertBindingWorkspace, scopedPaperIds, scopedPaperRoot, type Binding } from './profile.ts';

type Kind = 'overview' | 'experiment' | 'evidence' | 'literature';
type Args = { projectId: string; topicId?: string; kind?: Kind; id?: string; offset?: number; limit?: number };
type NoteKind = 'experiment' | 'evidence';
// Portable public builds can open catalogs created by an installation with additional metadata.
type WritingTopic = ResearchTopic & { noteMetadata?: Record<string, { customTitle?: string }> };
type WritingResource = Resource & {
  abstract?: string;
  archived?: boolean;
  bib?: { authors?: string[]; arxivId?: string; abstract?: string; citekey?: string; doi?: string; retracted?: boolean; venue?: string; verifiedAt?: string; year?: string };
};
type WritingRoot = CatalogSourceRoot & { literatureTopicId?: string };
type Catalog = { topics: WritingTopic[]; resources: WritingResource[]; roots: WritingRoot[]; truncated: boolean };
type Filters = { project?: string; topic?: string; kind?: Kind; id?: string };
type Item = { id: string; topicId: string; title: string; type: 'topic' | 'entry' | 'note' | 'reference' } & Record<string, unknown>;
type Candidate = { item: Item; detail?: () => object | Promise<object> };
type Result = { projectId: string; kind: Kind; topicId?: string; offset: number; limit: number; truncated: boolean; items: Item[]; nextOffset?: number };

const MAX_CATALOG = 64 * 1024 * 1024;
const MAX_ROWS = 24 * 1024 * 1024;
const MAX_TOPICS = 100;
const MAX_LINKS = 5000;
const MAX_BODY = 12_000;
const TOPIC_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/;
const NOTES = {
  experiment: { section: 'experiments', field: 'experimentPlan', folder: '方案与实验' },
  evidence: { section: 'results', field: 'resultSummary', folder: '结果与证据' },
} as const;
const missing = (error: unknown) => (error as HttpError)?.statusCode === 404 || (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const outside = () => new HttpError(403, '写作资料超出当前绑定范围。');
const unavailable = () => new HttpError(409, '写作资料目录当前无法读取。');

function text(value: unknown, size: number) {
  if (typeof value !== 'string') return undefined;
  const bounded = value.slice(0, size).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
  // Preserve public URLs. Omit absolute local paths and trailing path text.
  return bounded.replace(/https?:\/\/[^\s<>]+|(^|[\s([<="'\x60：:])(?:file:\/{2,}|[A-Za-z]:[\\/]|\\\\|\/(?=[^/\s]))[^\r\n]*/gim,
    (match, prefix) => prefix === undefined ? match : prefix + '[本地路径]').trim() || undefined;
}

function eligible(topic: ResearchTopic, { project, topic: topicId }: Filters) {
  return typeof topic?.id === 'string' && TOPIC_ID.test(topic.id) && !topic.archived &&
    (!topicId || topic.id === topicId) && Array.isArray(topic.paperIds) && (!project || topic.paperIds.includes(project));
}

function linkedResources(topics: ResearchTopic[], filters: Filters) {
  const ids = new Set<string>();
  if (filters.kind && filters.kind !== 'overview') {
    for (const topic of topics) {
      if (!Array.isArray(topic.resourceIds)) continue;
      for (const id of topic.resourceIds) {
        if (!safeWorkId(id) || (filters.id && filters.id !== id)) continue;
        if (!ids.has(id) && ids.size === MAX_LINKS) return { ids, truncated: true };
        ids.add(id);
      }
    }
  }
  return { ids, truncated: false };
}

function fromLegacy(raw: unknown, filters: Filters): Catalog {
  const catalog = raw as { version: number } & Catalog;
  if (catalog?.version !== 1 || !Array.isArray(catalog.topics) ||
      !Array.isArray(catalog.resources) || !Array.isArray(catalog.roots)) throw unavailable();
  const matches = catalog.topics.filter(topic => eligible(topic, filters));
  const topics = matches.slice(0, MAX_TOPICS);
  const { ids, truncated } = linkedResources(topics, filters);
  const resources = catalog.resources.filter(item => ids.has(item?.id)).slice(0, MAX_LINKS);
  const rootIds = new Set(resources.map(item => item.rootId));
  return { topics, resources, roots: catalog.roots.filter(item => rootIds.has(item?.id)).slice(0, MAX_LINKS),
    truncated: truncated || matches.length > MAX_TOPICS };
}

function fromSQLite(db: DatabaseSync, filters: Filters): Catalog {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  if (tables.has('catalog')) {
    const row = db.prepare('SELECT payload FROM catalog WHERE id=1 AND length(CAST(payload AS BLOB)) <= ?').get(MAX_CATALOG);
    if (typeof row?.payload !== 'string') throw unavailable();
    return fromLegacy(JSON.parse(row.payload), filters);
  }
  if (!['meta', 'topics', 'resources', 'roots'].every(table => tables.has(table)) ||
      db.prepare("SELECT value FROM meta WHERE key='schema_version'").get()?.value !== '2') throw unavailable();
  let bytes = 0;
  function rows<T>(sql: string, ...params: (string | number | null)[]): T[] {
    const result: T[] = [];
    for (const row of db.prepare(sql).iterate(MAX_ROWS, ...params)) {
      if (typeof row.data !== 'string') throw unavailable();
      bytes += Buffer.byteLength(row.data);
      if (bytes > MAX_ROWS) throw unavailable();
      result.push(JSON.parse(row.data) as T);
    }
    return result;
  }
  const topicData = filters.kind ? 'data'
    : "json_object('id', id, 'title', json_extract(data, '$.title'), 'paperIds', json_extract(data, '$.paperIds'))";
  const top = rows<WritingTopic>(
    'SELECT CASE WHEN length(CAST(' + topicData + ' AS BLOB)) <= ? THEN ' + topicData + ' END AS data' +
    " FROM topics WHERE (? IS NULL OR id = ?) AND COALESCE(json_extract(data, '$.archived'), 0) = 0" +
    " AND (? IS NULL OR EXISTS (SELECT 1 FROM json_each(topics.data, '$.paperIds') WHERE value = ?)) ORDER BY ord LIMIT ?",
    filters.topic ?? null, filters.topic ?? null, filters.project ?? null, filters.project ?? null, MAX_TOPICS + 1);
  const topics = top.filter(topic => eligible(topic, filters)).slice(0, MAX_TOPICS);
  const { ids, truncated } = linkedResources(topics, filters);
  const query = (table: 'resources' | 'roots') => 'SELECT CASE WHEN length(CAST(data AS BLOB)) <= ? THEN data END AS data FROM ' +
    table + ' WHERE id IN (SELECT value FROM json_each(?))';
  const resources = ids.size ? rows<WritingResource>(query('resources'), JSON.stringify([...ids])) : [];
  const roots = resources.length
    ? rows<WritingRoot>(query('roots'), JSON.stringify([...new Set(resources.map(item => item?.rootId))])) : [];
  return { topics, resources, roots, truncated: truncated || top.length > MAX_TOPICS };
}

async function readCatalog(workspace: string, filters: Filters): Promise<Catalog> {
  const home = internalRoot(workspace);
  try {
    const sql = await loadSqlite(home, db => fromSQLite(db, filters));
    if (sql) return sql;
  } catch { throw unavailable(); }
  try {
    const bytes = await readBytes(home, 'workspace/catalog.json', MAX_CATALOG);
    return fromLegacy(JSON.parse(bytes.toString('utf8')), filters);
  } catch (error) {
    if (missing(error)) return { topics: [], resources: [], roots: [], truncated: false };
    throw unavailable();
  }
}

async function paperScope(binding: Binding, project: string) {
  const root = await scopedPaperRoot(binding, project);
  let manifest: { id?: string; archived?: boolean; trashed?: boolean };
  try { manifest = JSON.parse((await readBytes(root, 'project.json', 256 * 1024)).toString('utf8')); }
  catch (error) { if (missing(error)) throw error; throw new HttpError(409, '论文配置当前无法读取。'); }
  if (manifest?.id !== project || manifest.archived || manifest.trashed) throw new HttpError(404, '论文不存在或已归档。');
  if (binding.topic) return binding.topic;
  if (!binding.project || !isPortable(binding.workspace)) return;
  const owner = path.dirname(path.dirname(root));
  const topic = [...topicDirectories(binding.workspace)].find(([, directory]) => sameFsPath(directory, owner))?.[0];
  if (!topic) throw outside();
  return topic;
}

async function assertScope(binding: Binding) {
  if (!binding || typeof binding.workspace !== 'string' || !path.isAbsolute(binding.workspace)) throw outside();
  await assertBindingWorkspace(binding);
  await assertNoSymlinks(binding.workspace);
}

export async function writingTopics(binding: Binding, requestedTopic?: string): Promise<Array<{ id: string; title: string; paperIds: string[]; archived?: boolean }>> {
  await assertScope(binding);
  const topic = binding.project ? await paperScope(binding, binding.project) : binding.topic;
  const allowed = binding.project ? new Set([binding.project]) : topic ? new Set(scopedPaperIds(binding.workspace, topic)) : undefined;
  if (topic && requestedTopic && requestedTopic !== topic) throw outside();
  const catalog = await readCatalog(binding.workspace, { project: binding.project, topic: topic ?? requestedTopic });
  if (catalog.truncated || catalog.topics.some(t => t.paperIds.length > MAX_LINKS))
    throw new HttpError(409, '项目目录超过定位范围，请提供准确论文 ID 或缩小绑定范围。');
  return catalog.topics.map(t => ({
    id: t.id,
    title: text(t.title, 200) ?? t.id,
    paperIds: [...new Set(t.paperIds.filter(id => safeWorkId(id) && (!allowed || allowed.has(id))))].slice(0, MAX_LINKS),
  }));
}

function item(topic: ResearchTopic, id: string, type: Item['type'], title: unknown): Item {
  return { id, topicId: topic.id, type, title: text(title, 240) ?? id };
}

function researchEntries(topic: ResearchTopic, kind: NoteKind, project: string): ResearchEntry[] {
  if (!Array.isArray(topic.workEntries)) return [];
  const entries = topic.workEntries.filter(entry => safeWorkId(entry?.id) && (entry.kind === 'experiment' || entry.kind === 'evidence'));
  const key = (entry: ResearchEntry) => entry.kind + '/' + entry.id;
  const blocked = new Set<string>();
  const dependent = new Map<string, string[]>();
  for (const entry of entries) {
    const id = key(entry);
    if (entry.archived || (Array.isArray(entry.usages) && entry.usages.length && !entry.usages.some(usage => usage?.paperId === project)))
      blocked.add(id);
    if (!Array.isArray(entry.sources)) continue;
    for (const source of entry.sources) {
      const target = source?.target;
      if ((target?.kind === 'review' || target?.kind === 'paper-file') && target.paperId !== project) blocked.add(id);
      if (target?.kind === 'research-entry') {
        const parent = target.entryKind + '/' + target.entryId;
        const children = dependent.get(parent) ?? [];
        children.push(id);
        dependent.set(parent, children);
      }
    }
  }
  // A derivative entry cannot expose material through a sibling paper's entry.
  for (const id of blocked) for (const child of dependent.get(id) ?? []) blocked.add(child);
  return entries.filter(entry => entry.kind === kind && !blocked.has(key(entry)));
}

function notePath(workspace: string, portable: boolean, topic: ResearchTopic, kind: NoteKind, resource: Resource, root?: CatalogSourceRoot) {
  if (!root || resource.path !== resource.name || typeof resource.name !== 'string' ||
      /[/\\]/.test(resource.name) || !/\.md$/i.test(resource.name) ||
      /^(?:AGENTS|SKILL|CLAUDE|GEMINI)\.md$/i.test(resource.name)) return;
  try { paperPath(resource.name); } catch { return; }
  const { section, folder } = NOTES[kind];
  if (portable) {
    const location = root.location;
    if (location?.kind !== 'note' || location.topicId !== topic.id || location.section !== section) return;
    try { return topicRelative(workspace, topic.id, PORTABLE_NOTE_FOLDERS[section]) + '/' + resource.name; }
    catch (error) { if (!missing(error)) throw error; return; }
  }
  const relative = 'workspace/research-notes/' + topic.id + '/' + folder;
  if (typeof root.path === 'string' && sameFsPath(root.path, path.join(workspace, relative))) return relative + '/' + resource.name;
}

async function noteContent(workspace: string, relative: string) {
  try {
    const bytes = await readBytes(workspace, relative, 2 * 1024 * 1024);
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (content.includes('\0')) throw new Error();
    return { content: text(content, MAX_BODY), contentTruncated: content.length > MAX_BODY };
  } catch (error) {
    if (missing(error)) throw new HttpError(404, '写作笔记不存在。');
    throw new HttpError(409, '写作笔记当前无法读取。');
  }
}

async function referenceDetail(workspace: string, topic: ResearchTopic, resource: WritingResource) {
  let keyReferenceNote: string | undefined;
  if (/^[A-Za-z0-9_-]{1,100}$/.test(topic.id)) {
    try {
      const relative = 'workspace/topic-notebooks/' + topic.id + '.json';
      const bytes = await readBytes(internalRoot(workspace), relative, 4 * 1024 * 1024);
      const notebook: unknown = JSON.parse(bytes.toString('utf8'));
      if (validTopicNotebook(notebook, topic.id))
        keyReferenceNote = text(notebook.keyRefs.find(ref => ref.resourceId === resource.id)?.note, 2000);
    } catch { /* The independent bibliography entry is still readable. */ }
  }
  return { abstract: text(resource.bib?.abstract || resource.abstract, 4000), keyReferenceNote };
}

function date(value: unknown) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\d(?:T[\d:.+-]+Z?)?$/.test(value) && value.length < 40 ? value : undefined;
}

function referenceCandidate(workspace: string, topic: ResearchTopic, resource: WritingResource, root?: WritingRoot): Candidate | undefined {
  if (typeof resource.name !== 'string' || !/\.pdf$/i.test(resource.name)) return;
  const location = root?.location;
  if (!root || (location && 'topicId' in location && location.topicId !== topic.id) ||
      (root.literatureTopicId && root.literatureTopicId !== topic.id)) return;
  try { paperPath(resource.path); } catch { return; }
  const bib = resource.bib;
  const authors = Array.isArray(bib?.authors) ? bib.authors.slice(0, 10).map(author => text(author, 120)).filter(Boolean) : undefined;
  const title = resource.title || path.basename(resource.name.replaceAll('\\', '/'), path.extname(resource.name));
  return { item: {
    ...item(topic, resource.id, 'reference', title),
    authors, venue: text(bib?.venue || resource.venue, 160), year: text(bib?.year || resource.year, 12),
    doi: text(bib?.doi, 180), arxivId: text(bib?.arxivId, 80), citekey: text(bib?.citekey, 100),
    verifiedAt: date(bib?.verifiedAt), retracted: bib?.retracted === true,
  }, detail: () => referenceDetail(workspace, topic, resource) };
}

function* candidates(workspace: string, project: string, scope: Catalog, kind: Kind): Generator<Candidate> {
  const portable = isPortable(workspace);
  const resources = new Map(scope.resources.map(row => [row?.id, row]));
  const roots = new Map(scope.roots.map(row => [row?.id, row]));
  for (const topic of scope.topics) {
    if (kind === 'overview') {
      yield { item: { ...item(topic, topic.id, 'topic', topic.title), summary: text(topic.description, 400), updatedAt: date(topic.updatedAt) },
        detail: () => ({ description: text(topic.description, 3000), researchBasis: text(topic.researchBasis, MAX_BODY),
          contentTruncated: (topic.researchBasis?.length ?? 0) > MAX_BODY }) };
      continue;
    }
    if (kind !== 'literature') {
      for (const entry of researchEntries(topic, kind, project)) {
        const state = typeof entry.state === 'string' && Object.hasOwn(entryStates(kind), entry.state) ? entry.state : undefined;
        yield { item: { ...item(topic, entry.id, 'entry', entry.title), state,
          revision: Number.isSafeInteger(entry.revision) ? entry.revision : undefined,
          summary: text(entry.question || entry.conclusion, 360), updatedAt: date(entry.updatedAt) },
          detail: () => ({ question: text(entry.question, 2000), protocol: text(entry.protocol, 3000),
            observation: text(entry.observation, 3000), conclusion: text(entry.conclusion, 3000), limitations: text(entry.limitations, 2000) }) };
      }
      const { field, section } = NOTES[kind];
      const legacy = topic[field];
      if (typeof legacy === 'string' && legacy.trim()) {
        const title = topic.noteMetadata?.[section + ':overview']?.customTitle || '原有记录';
        yield { item: { ...item(topic, 'overview', 'note', title), summary: text(legacy, 360), updatedAt: date(topic.updatedAt) },
          detail: () => ({ content: text(legacy, MAX_BODY), contentTruncated: legacy.length > MAX_BODY }) };
      }
    }
    for (const id of new Set(Array.isArray(topic.resourceIds) ? topic.resourceIds : [])) {
      const resource = resources.get(id);
      if (!resource || resource.kind !== 'file' || resource.missing || resource.archived || !safeWorkId(resource.id)) continue;
      const root = roots.get(resource.rootId);
      if (kind === 'literature') {
        const reference = referenceCandidate(workspace, topic, resource, root);
        if (reference) yield reference;
        continue;
      }
      const relative = notePath(workspace, portable, topic, kind, resource, root);
      if (!relative) continue;
      const title = topic.noteMetadata?.[NOTES[kind].section + ':' + id]?.customTitle || resource.title || resource.name;
      yield { item: { ...item(topic, id, 'note', title), summary: text(resource.snippet, 360), updatedAt: date(resource.modifiedAt) },
        detail: () => noteContent(workspace, relative) };
    }
  }
}

export async function writingSources(binding: Binding, args: Args): Promise<Result> {
  const project = projectId(args?.projectId);
  const { topicId, id, kind = 'overview', offset = 0, limit = 10 } = args;
  if (!['overview', 'experiment', 'evidence', 'literature'].includes(kind) ||
      (topicId !== undefined && (typeof topicId !== 'string' || !TOPIC_ID.test(topicId))) ||
      (id !== undefined && !(typeof id === 'string' && (kind === 'overview' ? TOPIC_ID.test(id) : safeWorkId(id)))) ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > MAX_LINKS ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 20) throw new HttpError(400, '写作资料查询参数无效。');
  await assertScope(binding);
  const fence = await paperScope(binding, project);
  if (topicId && fence && topicId !== fence) throw outside();
  const catalog = await readCatalog(binding.workspace, { project, topic: fence ?? topicId, kind, id });
  if (topicId && !catalog.topics.length) throw new HttpError(404, '未找到当前论文关联的课题。');
  const results = candidates(binding.workspace, project, catalog, kind);
  const base = { projectId: project, kind, topicId: fence ?? topicId, offset, limit, truncated: catalog.truncated };
  if (id !== undefined) {
    let match: Candidate | undefined;
    for (const result of results) {
      if (result.item.id !== id) continue;
      if (match) throw new HttpError(409, '记录在多个课题中存在，请提供课题 ID。');
      match = result;
    }
    if (!match) throw new HttpError(404, '未找到当前论文关联的写作资料。');
    return { ...base, items: [{ ...match.item, ...await match.detail?.() }] };
  }
  const items: Item[] = [];
  let skipped = 0;
  for (const { item } of results) {
    if (skipped++ < offset) continue;
    if (items.length === limit) {
      const nextOffset = offset + limit;
      return nextOffset <= MAX_LINKS ? { ...base, items, nextOffset } : { ...base, items, truncated: true };
    }
    items.push(item);
  }
  return { ...base, items };
}
