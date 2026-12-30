import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import type { ResearchEntry, ResearchEntrySource, ResearchSourceStatus, ResearchUsage } from '../../shared/research-entries.ts';
import { USAGE_PURPOSES } from '../../shared/research-entries.ts';
import { normalizeWorkTarget, safeWorkId } from '../../shared/research-targets.ts';
import type { ResearchTopic, Resource } from '../../shared/workspace-types.ts';
import { internalRoot, isPortable } from '../layout.ts';
import { assertNoSymlinks, HttpError } from '../security.ts';
import { contains, protectedPath, sourcePath, type CatalogSourceRoot } from '../workspace/paths.ts';
import { chainSummary, checkSourceChain } from '../workspace/source-chain.ts';
import { captureWorkTarget } from '../workspace/research-targets.ts';
import { isPrivateOutline, paperPath, readBytes, readPaperText, withBoundedFile } from './paths.ts';

const MAX_CATALOG = 64 * 1024 * 1024;
const MAX_SOURCE = 32 * 1024 * 1024;
const MAX_TOPICS = 50;
const MAX_ENTRIES = 20;
const MAX_RESOURCES = 500;
const CATALOG = 'workspace/catalog.sqlite';
const JSON_CATALOG = 'workspace/catalog.json';
const noFile = (error: unknown) => (error as HttpError)?.statusCode === 404 || (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const snapshotProblem = () => new HttpError(409, '证据目录当前无法稳定读取。');
const outOfScope = () => new HttpError(403, '来源超出当前论文的授权读取范围。');

type Catalog = { version: 1; topics: ResearchTopic[]; resources: Resource[]; roots: CatalogSourceRoot[]; truncated?: boolean };

async function catalogStat(workspace: string, relative: string) {
  try {
    const filename = await assertNoSymlinks(workspace, relative);
    const stat = await fs.lstat(filename, { bigint: true });
    if (!stat.isFile()) throw snapshotProblem();
    return stat;
  } catch (error) {
    if (!noFile(error)) throw error;
  }
}

export async function loadSqlite<T>(workspace: string, read: (db: DatabaseSync) => T) {
  const base = await catalogStat(workspace, CATALOG);
  if (!base) return;
  const filename = await assertNoSymlinks(workspace, CATALOG);
  const extra = [`${CATALOG}-wal`, `${CATALOG}-shm`, `${CATALOG}-journal`];
  const [wal, shm, journal] = await Promise.all(extra.map(file => catalogStat(workspace, file)));
  if (journal?.size) throw snapshotProblem();
  const { DatabaseSync } = await import('node:sqlite');
  function open(database: string) {
    const db = new DatabaseSync(database, { readOnly: true, allowExtension: false });
    try {
      db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF;');
      return read(db);
    } finally {
      db.close();
    }
  }
  async function checkStable() {
    const files = [CATALOG, extra[0], extra[2]];
    const before = [base, wal, journal];
    for (const [index, file] of files.entries()) {
      const after = await catalogStat(workspace, file);
      const expected = before[index];
      if (after?.dev !== expected?.dev || after?.ino !== expected?.ino || after?.size !== expected?.size ||
          after?.mtimeNs !== expected?.mtimeNs || after?.ctimeNs !== expected?.ctimeNs) throw snapshotProblem();
    }
  }
  if (!wal && !shm) {
    return withBoundedFile(workspace, CATALOG, Number.MAX_SAFE_INTEGER, async () => {
      const uri = pathToFileURL(filename);
      uri.searchParams.set('immutable', '1');
      const result = open(uri.href);
      await checkStable();
      return result;
    });
  }

  // SQLite may update read marks in a shared memory sidecar even on a read-only
  // connection. With WAL present, copy a stable snapshot and open only the copy.
  if (base.size + (wal?.size ?? 0n) > MAX_CATALOG) throw snapshotProblem();
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'echopaper-evidence-'));
  try {
    const copy = path.join(temporary, 'catalog.sqlite');
    await fs.writeFile(copy, await readBytes(workspace, CATALOG, MAX_CATALOG), { mode: 0o600 });
    if (wal) await fs.writeFile(copy + '-wal', await readBytes(workspace, extra[0], MAX_CATALOG), { mode: 0o600 });
    await checkStable();
    return open(copy);
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

function parseCatalog(raw: string): Catalog {
  const catalog = JSON.parse(raw);
  if (catalog?.version !== 1 || !Array.isArray(catalog.topics) || !Array.isArray(catalog.resources) || !Array.isArray(catalog.roots))
    throw snapshotProblem();
  return catalog;
}

function catalogFromSQLite(db: DatabaseSync, id: string, topic?: string): Catalog {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  if (tables.has('catalog')) {
    const row = db.prepare('SELECT payload FROM catalog WHERE id=1 AND length(CAST(payload AS BLOB)) <= ?').get(MAX_CATALOG);
    if (typeof row?.payload !== 'string') throw snapshotProblem();
    return parseCatalog(row.payload);
  }
  if (!['meta', 'topics', 'resources', 'roots'].every(table => tables.has(table)) ||
      db.prepare("SELECT value FROM meta WHERE key='schema_version'").get()?.value !== '2') throw snapshotProblem();

  function rows<T>(query: string, ...args: (string | number | null)[]): T[] {
    let bytes = 0;
    const results: T[] = [];
    for (const row of db.prepare(query).iterate(...args)) {
      if (typeof row.data !== 'string') throw snapshotProblem();
      bytes += Buffer.byteLength(row.data);
      if (bytes > MAX_CATALOG) throw snapshotProblem();
      results.push(JSON.parse(row.data));
    }
    return results;
  }
  const topics = rows<ResearchTopic>(`
    SELECT CASE WHEN length(CAST(data AS BLOB)) <= ? THEN data END AS data
    FROM topics WHERE EXISTS (SELECT 1 FROM json_each(topics.data, '$.paperIds') WHERE value = ?)
    AND (? IS NULL OR id = ?)
    ORDER BY ord LIMIT ?
  `, MAX_CATALOG, id, topic ?? null, topic ?? null, MAX_TOPICS + 1);
  const resourceIds = new Set<string>();
  function addSources(entry: { sources?: ResearchEntrySource[] }) {
    for (const source of entry.sources ?? []) {
      if (source?.target?.kind === 'resource' && safeWorkId(source.target.resourceId)) resourceIds.add(source.target.resourceId);
    }
  }
  for (const topic of topics.slice(0, MAX_TOPICS)) {
    if (topic.archived) continue;
    for (const entry of topic.workEntries ?? []) {
      addSources(entry);
      for (const version of entry.history ?? []) addSources(version);
    }
  }
  const query = (table: 'resources' | 'roots') => `
    SELECT CASE WHEN length(CAST(data AS BLOB)) <= ? THEN data END AS data
    FROM ${table} WHERE id IN (SELECT value FROM json_each(?))
  `;
  const resources = rows<Resource>(query('resources'), MAX_CATALOG, JSON.stringify([...resourceIds].slice(0, MAX_RESOURCES)));
  const roots = rows<CatalogSourceRoot>(query('roots'), MAX_CATALOG, JSON.stringify([...new Set(resources.map(item => item.rootId))]));
  return { version: 1, topics: topics.slice(0, MAX_TOPICS), resources, roots,
    truncated: topics.length > MAX_TOPICS || resourceIds.size > MAX_RESOURCES };
}

async function loadCatalog(workspace: string, id: string, topic?: string) {
  const home = internalRoot(workspace);
  const sql = await loadSqlite(home, db => catalogFromSQLite(db, id, topic));
  if (sql) return sql;
  try { return parseCatalog((await readBytes(home, JSON_CATALOG, MAX_CATALOG)).toString('utf8')); }
  catch (error) { if (!noFile(error)) throw error; }
}

const short = (value: unknown, limit: number) => typeof value === 'string' ? value.slice(0, limit) : '';
const digestField = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : undefined;
const revision = (value: number) => Number.isSafeInteger(value) && value > 0 ? value : undefined;

type TraceNode = {
  state: ResearchSourceStatus['state'];
  target?: ResearchEntrySource['target'];
  recordedHash?: string;
  currentHash?: string;
  recordedVersion?: number;
  currentVersion?: number;
  children?: TraceNode[];
};

export async function tracePaperEvidence(workspace: string, root: string, id: string, file: string, hash: string, topicId?: string) {
  const base = { projectId: id, path: file, hash };
  let catalog: Catalog | undefined;
  try { catalog = await loadCatalog(workspace, id, topicId); }
  catch { return { ...base, state: 'catalog_unavailable' as const, reason: 'unreadable' as const, entries: [], truncated: false }; }
  if (!catalog) return { ...base, state: 'catalog_unavailable' as const, reason: 'missing' as const, entries: [], truncated: false };

  const canonicalWorkspace = await fs.realpath(workspace);
  const portable = isPortable(canonicalWorkspace);
  let remainingBytes = 4 * MAX_SOURCE;
  let remainingOutput = 100;
  let remainingCaptures = 150;
  let truncated = catalog.truncated === true;
  const entries = [];
  const topics = catalog.topics.filter(topic => safeWorkId(topic?.id) && (!topicId || topic.id === topicId) && !topic.archived &&
    Array.isArray(topic.paperIds) && topic.paperIds.includes(id));
  if (topics.length > MAX_TOPICS) truncated = true;
  for (const topic of topics.slice(0, MAX_TOPICS)) {
    if (!Array.isArray(topic.workEntries)) continue;
    const context = { root: workspace, topic, resources: catalog.resources, roots: catalog.roots };
    const capture: typeof captureWorkTarget = async (_context, raw) => {
      const target = normalizeWorkTarget(raw);
      if (!target) throw outOfScope();
      if (--remainingCaptures < 0) { truncated = true; throw snapshotProblem(); }
      if (target.kind === 'topic-note' || target.kind === 'research-entry') return captureWorkTarget(context, target);

      let scope = root;
      let relative: string;
      if (target.kind === 'resource') {
        if (!Array.isArray(topic.resourceIds) || !topic.resourceIds.includes(target.resourceId)) throw outOfScope();
        const source = catalog.resources.find(item => item?.id === target.resourceId);
        const sourceRoot = catalog.roots.find(item => item?.id === source?.rootId);
        if (!source || source.kind !== 'file' || source.missing || !sourceRoot) throw outOfScope();
        if (portable && (!sourceRoot.location || (sourceRoot.location.kind === 'note' && sourceRoot.location.topicId !== topic.id)))
          throw outOfScope();
        const resolvedSource = sourcePath(canonicalWorkspace, sourceRoot);
        if (typeof resolvedSource !== 'string' || !path.isAbsolute(resolvedSource)) throw outOfScope();
        const declaredRoot = path.resolve(resolvedSource);
        if (!contains(canonicalWorkspace, declaredRoot) || declaredRoot === canonicalWorkspace ||
            (!portable && protectedPath(canonicalWorkspace, declaredRoot))) throw outOfScope();
        const joined = path.join(declaredRoot, paperPath(source.path));
        const scopedNoteRoot = path.join(canonicalWorkspace, 'workspace', 'research-notes', topic.id);
        if (!contains(declaredRoot, joined) || (!portable && protectedPath(canonicalWorkspace, joined))) throw outOfScope();
        const workspacePath = path.relative(canonicalWorkspace, joined).split(path.sep).join('/');
        if (!contains(scopedNoteRoot, joined)) {
          const first = workspacePath.split('/')[0].toLowerCase();
          if (['papers', 'shared', 'workspace'].includes(first)) throw outOfScope();
          paperPath(workspacePath);
        }
        scope = canonicalWorkspace;
        relative = workspacePath;
      } else {
        if (target.paperId !== id) throw outOfScope();
        relative = target.kind === 'review' ? `${paperPath(`reviews/${target.reviewId}`)}/round.json` : paperPath(target.path);
      }
      const fingerprint = await withBoundedFile(scope, relative, MAX_SOURCE, async (_file, handle, size) => {
        remainingBytes -= size;
        if (remainingBytes < 0) { truncated = true; throw snapshotProblem(); }
        if (path.posix.basename(relative).toLowerCase() === '00_core.tex') {
          const head = Buffer.alloc(Math.min(96, size));
          await handle.read(head, 0, head.length, 0);
          if (isPrivateOutline(relative, head)) throw outOfScope();
        }
        const digest = createHash('sha256');
        let bytes = 0;
        for await (const chunk of handle.createReadStream({ autoClose: false })) {
          bytes += chunk.length;
          if (bytes > size) throw snapshotProblem();
          digest.update(chunk);
        }
        if (bytes !== size) throw snapshotProblem();
        return digest.digest('hex');
      });
      return { target, label: '', fingerprint, capturedAt: new Date().toISOString() };
    };

    function present(source: ResearchEntrySource, checked: ResearchSourceStatus): TraceNode {
      const node: TraceNode = { state: checked.state };
      if (checked.current) {
        node.target = checked.current.target;
        node.recordedHash = digestField(source.fingerprint);
        node.currentHash = digestField(checked.current.fingerprint);
        node.recordedVersion = source.version === undefined ? undefined : revision(source.version);
        node.currentVersion = checked.current.version === undefined ? undefined : revision(checked.current.version);
      }
      if (checked.children?.length) {
        node.children = [];
        for (const child of checked.children) {
          if (--remainingOutput < 0) { truncated = true; break; }
          node.children.push(present(child.source, child.status));
        }
      }
      return node;
    }

    for (const entry of topic.workEntries) {
      if (!entry || entry.kind !== 'evidence' || entry.archived || !safeWorkId(entry.id) || !Array.isArray(entry.usages)) continue;
      const matching = entry.usages.filter(usage => usage?.paperId === id && usage.path === file);
      if (!matching.length) continue;
      if (entries.length >= MAX_ENTRIES) { truncated = true; break; }
      if (matching.length > 10) truncated = true;
      const usages = matching.slice(0, 10).map((usage: ResearchUsage) => ({
        purpose: Object.hasOwn(USAGE_PURPOSES, usage.purpose) ? usage.purpose : undefined,
        location: short(usage.location, 300),
        recordedHash: digestField(usage.fingerprint),
        state: !digestField(usage.fingerprint) ? 'unavailable' as const :
          usage.fingerprint === hash ? 'current' as const : 'changed' as const,
      }));
      const sources: TraceNode[] = [];
      let sourceState;
      try {
        if (!Array.isArray(entry.sources) || entry.sources.length > 20) throw snapshotProblem();
        const statuses = await checkSourceChain(context, entry, entry.id, capture);
        sourceState = chainSummary(statuses).state;
        for (const [index, checked] of statuses.entries()) {
          if (--remainingOutput < 0) { truncated = true; break; }
          sources.push(present(entry.sources[index], checked));
        }
      } catch {
        sourceState = 'unavailable';
      }
      entries.push({ topicId: topic.id, entryId: entry.id, title: short(entry.title, 200), revision: revision(entry.revision),
        evidenceState: safeEvidenceState(entry), usages, sourceState, sources });
    }
  }
  if ((await readPaperText(root, file)).hash !== hash) throw new HttpError(409, '证据核查期间论文文件已变化，请重新读取。');
  return { ...base, state: entries.length ? 'linked' as const : truncated ? 'incomplete' as const : 'unlinked' as const, entries, truncated };
}

function safeEvidenceState(entry: ResearchEntry) {
  return ['unassessed', 'supports', 'mixed', 'refutes'].includes(entry.state) ? entry.state : undefined;
}
