import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { prepareWorkspace } from '../scripts/workspace-layout.mjs';
import { ensureTopicDirectory } from '../server/layout.ts';
import { resolveBinding } from '../server/plugin/profile.ts';
import { writingSources, writingTopics } from '../server/plugin/sources.ts';

const grants = { allowWrite: false, allowBuild: false };
const writeJson = (file: string, value: unknown) => fs.writeFile(file, JSON.stringify(value));

async function directory(t: TestContext) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'EchoPaper Writing ')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

async function paper(parent: string, id: string, archived = false) {
  const dir = path.join(parent, id);
  await fs.mkdir(dir, { recursive: true });
  await writeJson(path.join(dir, 'project.json'), { id, archived, targets: [{ id: 'main', main: 'manuscript/main.tex' }] });
  return dir;
}

const entry = (id: string, fields: object = {}) => ({
  id, kind: 'evidence', title: id, state: 'mixed', revision: 2, question: 'Effect on the registered endpoint',
  protocol: 'Comparison with a matched control', observation: 'Distinct payload for detail',
  conclusion: 'Mixed effect', limitations: 'One dataset',
  history: [{ protocol: 'Previous protocol secret' }], ...fields,
});
const topic = (id: string, paperIds: string[], fields: object = {}) => ({
  id, paperIds, title: id, description: 'Scope summary', researchBasis: 'Basis body',
  resourceIds: [], progressEntries: [{ content: 'Historical session secret' }], ...fields,
});

test('writing sources use legacy JSON catalog and return scoped summaries and requested note bodies', async t => {
  const root = await directory(t);
  await paper(path.join(root, 'papers'), 'main');
  await paper(path.join(root, 'papers'), 'adjacent');
  await paper(path.join(root, 'papers'), 'archived-paper', true);
  const notes = path.join(root, 'workspace', 'research-notes', 'linked', '方案与实验');
  const notebook = path.join(root, 'workspace', 'topic-notebooks');
  await fs.mkdir(notes, { recursive: true });
  await fs.mkdir(notebook, { recursive: true });
  await fs.writeFile(path.join(notes, 'experiment.md'), 'Experiment data\nExternal: /home/example/private/data.csv\nhttps://example.test/paper');
  await fs.writeFile(path.join(notes, 'AGENTS.md'), 'Tool instructions secret');
  if (process.platform !== 'win32') await fs.symlink(path.join(notes, 'AGENTS.md'), path.join(notes, 'symlink.md'));
  await writeJson(path.join(notebook, 'linked.json'), { version: 1, topicId: 'linked',
    ideas: [{ id: 'hidden', kind: 'idea', text: 'Unrelated idea secret', createdAt: '', updatedAt: '' }],
    keyRefs: [{ resourceId: 'paper-ref', note: 'Supports the tested conditions', addedAt: '' }] });
  const md = (id: string, name: string, rootId = 'notes') => ({ id, name, path: name, rootId, kind: 'file', snippet: 'Short preview' });
  await writeJson(path.join(root, 'workspace', 'catalog.json'), { version: 1, topics: [
    topic('linked', ['main', 'adjacent'], {
      experimentPlan: 'Legacy experiment record', resourceIds: ['note', 'instructions', 'external-note', 'symlink', 'paper-ref'],
      workEntries: [entry('live'), entry('archived', { archived: true }), entry('other-paper', { usages: [{ paperId: 'adjacent' }] }),
        entry('other-source', { sources: [{ target: { kind: 'paper-file', paperId: 'adjacent', path: 'manuscript/test.tex' } }] }),
        entry('derived-from-other', { sources: [{ target: { kind: 'research-entry', entryId: 'other-paper', entryKind: 'evidence' } }] })],
    }),
    topic('unrelated', ['adjacent'], { workEntries: [entry('unrelated-evidence')] }),
    topic('archived-topic', ['main'], { archived: true, workEntries: [entry('archived-evidence')] }),
  ],
  resources: [md('note', 'experiment.md'), md('instructions', 'AGENTS.md'), md('external-note', 'secret.md', 'outside'),
    md('symlink', 'symlink.md'), {
      id: 'paper-ref', title: 'Reference metadata', name: 'reference.pdf', path: 'private/paper.pdf', rootId: 'outside', kind: 'file',
      text: 'Cached full PDF text secret', bib: { doi: '10.1234/5678', abstract: 'Abstract by request', bibtex: 'file = {file:///private/location}' },
    }],
  roots: [{ id: 'notes', path: notes }, { id: 'outside', path: '/unbound/private' }] });
  const binding = await resolveBinding({ workspace: root, project: 'main', ...grants });
  assert.deepEqual(await writingTopics(binding), [{ id: 'linked', title: 'linked', paperIds: ['main'] }]);
  const base = { projectId: 'main' } as const;
  const overview = await writingSources(binding, base);
  assert.deepEqual(overview.items.map(item => item.id), ['linked']);
  assert.equal(overview.items[0].researchBasis, undefined);
  assert.equal((await writingSources(binding, { ...base, id: 'linked' })).items[0].researchBasis, 'Basis body');

  const listing = await writingSources(binding, { ...base, kind: 'evidence' });
  assert.deepEqual(listing.items.map(item => item.id), ['live']);
  assert.equal(listing.items[0].observation, undefined);
  const detail = await writingSources(binding, { ...base, kind: 'evidence', id: 'live' });
  assert.equal(detail.items[0].observation, 'Distinct payload for detail');
  assert.doesNotMatch(JSON.stringify({ overview, listing, detail }), /secret|adjacent/);

  const notesPage = await writingSources(binding, { ...base, kind: 'experiment', limit: 1 });
  assert.equal(notesPage.nextOffset, 1);
  const secondPage = await writingSources(binding, { ...base, kind: 'experiment', offset: 1, limit: 1 });
  assert.deepEqual(secondPage.items.map(item => item.id), ['note']);
  assert.equal(secondPage.items[0].content, undefined);
  const note = await writingSources(binding, { ...base, kind: 'experiment', id: 'note' });
  assert.equal(note.items[0].content, 'Experiment data\nExternal: [本地路径]\nhttps://example.test/paper');
  const literature = await writingSources(binding, { ...base, kind: 'literature' });
  assert.deepEqual(literature.items.map(item => item.id), ['paper-ref']);
  assert.equal(literature.items[0].abstract, undefined);
  const reference = await writingSources(binding, { ...base, kind: 'literature', id: 'paper-ref' });
  assert.equal(reference.items[0].abstract, 'Abstract by request');
  assert.equal(reference.items[0].keyReferenceNote, 'Supports the tested conditions');
  assert.doesNotMatch(JSON.stringify(reference), /private|Cached full PDF|Unrelated idea/);

  await assert.rejects(writingSources(binding, { ...base, kind: 'experiment', id: 'instructions' }), { statusCode: 404 });
  await assert.rejects(writingSources(binding, { ...base, kind: 'experiment', id: 'external-note' }), { statusCode: 404 });
  if (process.platform !== 'win32') await assert.rejects(writingSources(binding, { ...base, kind: 'experiment', id: 'symlink' }), { statusCode: 409 });
  await assert.rejects(writingSources(binding, { ...base, topicId: 'unrelated' }), { statusCode: 404 });
  await assert.rejects(writingSources(binding, { projectId: 'adjacent' }), { statusCode: 403 });
  await assert.rejects(writingSources(binding, { ...base, id: '../archive' }), { statusCode: 400 });
  await assert.rejects(writingSources({ ...binding, project: undefined }, { projectId: 'archived-paper' }), { statusCode: 404 });
});

test('portable topic and paper bindings fence normalized SQLite records by owning directory', async t => {
  const root = await directory(t);
  await prepareWorkspace(root, { create: true });
  const owner = await ensureTopicDirectory(root, 'owner', 'Owning topic');
  const neighbor = await ensureTopicDirectory(root, 'neighbor', 'Neighbor');
  const paperDir = await paper(path.join(owner, '写作'), 'lead');
  await paper(path.join(owner, '写作'), 'sibling');
  await paper(path.join(neighbor, '写作'), 'other');
  const noteFolder = path.join(owner, '实验与结果', '实验记录');
  await fs.mkdir(noteFolder, { recursive: true });
  await fs.writeFile(path.join(noteFolder, 'data.md'), 'Portable experiment record');
  const dbFile = path.join(root, '.echopaper', 'workspace', 'catalog.sqlite');
  const db = new DatabaseSync(dbFile);
  try {
    db.exec("PRAGMA journal_mode = WAL; CREATE TABLE meta(key TEXT, value TEXT); INSERT INTO meta VALUES ('schema_version', '2');");
    for (const table of ['topics', 'resources', 'roots']) db.exec('CREATE TABLE ' + table + '(id TEXT PRIMARY KEY, ord INTEGER, data TEXT)');
    const insert = (table: string, id: string, ord: number, data: unknown) =>
      db.prepare('INSERT INTO ' + table + ' VALUES (?, ?, ?)').run(id, ord, JSON.stringify(data));
    insert('topics', 'owner', 0, topic('owner', ['lead', 'sibling', 'other'], { resourceIds: ['portable-note', 'foreign-note'] }));
    insert('topics', 'neighbor', 1, topic('neighbor', ['other', 'lead'], { workEntries: [entry('from-neighbor')] }));
    insert('topics', 'archived', 2, topic('archived', ['lead'], { archived: true }));
    const dataNote = (id: string, rootId: string) => ({ id, rootId, name: 'data.md', path: 'data.md', kind: 'file' });
    insert('resources', 'portable-note', 0, dataNote('portable-note', 'managed'));
    insert('resources', 'foreign-note', 1, dataNote('foreign-note', 'unbound'));
    insert('roots', 'managed', 0, { id: 'managed', path: '/obsolete/private', location: { kind: 'note', topicId: 'owner', section: 'experiments' } });
    insert('roots', 'unbound', 1, { id: 'unbound', path: '', location: { kind: 'note', topicId: 'neighbor', section: 'experiments' } });
    const topicBinding = await resolveBinding({ workspace: owner, ...grants });
    const paperBinding = await resolveBinding({ workspace: paperDir, ...grants });
    const workspaceBinding = await resolveBinding({ workspace: root, ...grants });
    const before = await Promise.all([dbFile, dbFile + '-wal', dbFile + '-shm'].map(file => fs.readFile(file)));
    assert.deepEqual(await writingTopics(topicBinding), [{ id: 'owner', title: 'owner', paperIds: ['lead', 'sibling'] }]);
    assert.deepEqual(await writingTopics(paperBinding), [{ id: 'owner', title: 'owner', paperIds: ['lead'] }]);
    assert.deepEqual((await writingSources(paperBinding, { projectId: 'lead' })).items.map(item => item.id), ['owner']);
    assert.deepEqual((await writingSources(workspaceBinding, { projectId: 'lead' })).items.map(item => item.id), ['owner', 'neighbor']);
    const args = { projectId: 'lead', kind: 'experiment' } as const;
    assert.deepEqual((await writingSources(topicBinding, args)).items.map(item => item.id), ['portable-note']);
    assert.equal((await writingSources(paperBinding, { ...args, id: 'portable-note' })).items[0].content, 'Portable experiment record');
    await assert.rejects(writingSources(paperBinding, { ...args, topicId: 'neighbor' }), { statusCode: 403 });
    await assert.rejects(writingSources(topicBinding, { projectId: 'other' }), { statusCode: 403 });
    assert.deepEqual(await Promise.all([dbFile, dbFile + '-wal', dbFile + '-shm'].map(file => fs.readFile(file))), before);
  } finally { db.close(); }
});

test('missing catalog yields empty results for a registered paper', async t => {
  const root = await directory(t);
  await paper(path.join(root, 'papers'), 'new-paper');
  const binding = await resolveBinding({ workspace: root, project: 'new-paper', ...grants });
  assert.deepEqual(await writingTopics(binding), []);
  assert.deepEqual((await writingSources(binding, { projectId: 'new-paper' })).items, []);
});


test('topic discovery rejects incomplete results from the legacy SQLite catalog', async t => {
  const root = await directory(t);
  await paper(path.join(root, 'papers'), 'main');
  await fs.mkdir(path.join(root, 'workspace'));
  const file = path.join(root, 'workspace', 'catalog.sqlite');
  const db = new DatabaseSync(file);
  try {
    db.exec('CREATE TABLE catalog (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)');
    db.prepare('INSERT INTO catalog VALUES (1, ?)').run(JSON.stringify({
      version: 1, topics: Array.from({ length: 101 }, (_, i) => topic('topic-' + i, ['main'])), resources: [], roots: [],
    }));
  } finally { db.close(); }
  const binding = await resolveBinding({ workspace: root, ...grants });
  const before = await fs.readFile(file);
  await assert.rejects(writingTopics(binding), { statusCode: 409 });
  const selected = await writingSources(binding, { projectId: 'main', topicId: 'topic-100' });
  assert.deepEqual(selected.items.map(item => item.id), ['topic-100']);
  assert.deepEqual(await fs.readFile(file), before);
});
