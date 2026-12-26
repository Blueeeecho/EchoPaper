import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fingerprint, sourceFiles } from '../server/compile-utils.ts';
import { hash } from '../server/storage.ts';
import { auditCitations, listPapers, paperContext, readPaper, searchPaper, traceEvidence } from '../server/plugin/read.ts';
import { MAX_TEXT } from '../server/plugin/paths.ts';
import { RESEARCH_BASIS_TEMPLATE } from '../shared/research-basis.ts';

const main = 'manuscript/main.tex';
const source = '\\title{A fixture}\r\nA Needle\r\nUne autre ligne\r\n';

async function createPaper(workspace: string, id: string) {
  const root = path.join(workspace, 'papers', id);
  await fs.mkdir(path.join(root, 'manuscript'), { recursive: true });
  await fs.mkdir(path.join(root, 'notes'));
  await fs.writeFile(path.join(root, 'project.json'), JSON.stringify({
    id, title: 'Fallback title', stage: 'writing', updatedAt: '2026-01-01',
    targets: [{ id: 'main', label: 'Main', main }, { id: 'other', label: 'Absent', main: 'manuscript/missing.tex' }],
  }));
  await fs.writeFile(path.join(root, main), source);
  return root;
}

async function fixture(t: TestContext) {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'echopaper-plugin-read-')));
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  return { workspace, root: await createPaper(workspace, 'paper') };
}

test('read-only listing accepts worktree Git markers, does not initialize history, and honors allowed IDs', async t => {
  const { workspace, root } = await fixture(t);
  const worktree = await createPaper(workspace, 'worktree');
  await fs.writeFile(path.join(worktree, '.git'), 'gitdir: /unavailable/main/.git/worktrees/linked\n');
  await fs.symlink(root, path.join(workspace, 'papers', 'linked'), 'dir');
  const before = await fs.readdir(root);
  assert.deepEqual((await listPapers(workspace, ['worktree', 'linked'])).papers.map(paper => paper.id), ['worktree']);
  assert.deepEqual((await listPapers(workspace)).papers.map(paper => paper.id), ['paper', 'worktree']);
  assert.deepEqual(await fs.readdir(root), before);
  assert.equal((await fs.readFile(path.join(worktree, '.git'), 'utf8')).trim(), 'gitdir: /unavailable/main/.git/worktrees/linked');
});

test('context reports available and missing target fingerprints and basis states', async t => {
  const { workspace, root } = await fixture(t);
  const context = await paperContext(workspace, 'paper');
  assert.equal(context.title, 'A fixture');
  assert.equal(context.targets[0].sourceHash, fingerprint(await sourceFiles(path.join(root, 'manuscript'), 'main.tex')));
  assert.equal(context.targets[1].sourceState, 'missing');
  assert.equal(context.researchBasis.state, 'missing');
  const basis = path.join(root, 'notes', 'research-basis.md');
  await fs.writeFile(basis, RESEARCH_BASIS_TEMPLATE);
  assert.equal((await paperContext(workspace, 'paper')).researchBasis.state, 'template');
  await fs.appendFile(basis, '\nFixture evidence\n');
  assert.equal((await paperContext(workspace, 'paper')).researchBasis.state, 'present');
  await fs.mkdir(path.join(root, 'reviews', 'r1', 'response'), { recursive: true });
  await fs.writeFile(path.join(root, 'reviews', 'r1', 'response', 'responses.tex'), 'generated');
  await fs.writeFile(path.join(root, 'manuscript', 'fixture.sty'), 'test template');
  assert.equal((await paperContext(workspace, 'paper')).files.find(file => file.path.endsWith('responses.tex'))?.writable, false);
  const updated = await paperContext(workspace, 'paper');
  assert.equal(updated.files.find(file => file.path.endsWith('fixture.sty'))?.writable, false);
  assert.notEqual(updated.targets[0].sourceHash, context.targets[0].sourceHash);
});

test('bounded read and search share private-path, non-text, and link filtering', async t => {
  const { workspace, root } = await fixture(t);
  const blocked = ['notes/ai-conversations.json', 'notes/PDF-Annotations.json', 'notes/agent-runs/run.txt',
    'archive/main.tex', 'manuscript/.hidden.txt', 'manuscript/Archive/main.tex', 'manuscript/secrets.yaml',
    'reviews/r1/round.json', 'manuscript/00_CORE.tex'];
  for (const file of blocked) {
    const target = path.join(root, file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, file.endsWith('00_CORE.tex') ? '% EchoPaper: private outline\nNeedle' : 'Needle');
  }
  const outside = path.join(workspace, 'external.txt');
  await fs.writeFile(outside, 'Needle');
  await fs.symlink(outside, path.join(root, 'notes', 'soft.txt'));
  await fs.symlink(workspace, path.join(root, 'notes', 'foreign'), 'dir');
  await fs.link(outside, path.join(root, 'notes', 'hard.txt'));
  await fs.writeFile(path.join(root, 'notes', 'invalid.md'), Buffer.from([0xff]));
  await fs.writeFile(path.join(root, 'notes', 'oversize.txt'), Buffer.alloc(MAX_TEXT + 1, 65));
  await fs.writeFile(path.join(root, 'notes', 'long.txt'), '🍏'.repeat(15_000) + '\nnext');
  for (const file of [...blocked, 'notes/soft.txt', 'notes/foreign/external.txt', 'notes/hard.txt']) {
    await assert.rejects(readPaper(workspace, 'paper', { path: file }), { statusCode: 403 });
  }
  await assert.rejects(readPaper(workspace, 'paper', { path: '../external.txt' }), { statusCode: 400 });
  await assert.rejects(readPaper(workspace, 'paper', { path: 'notes/invalid.md' }), { statusCode: 415 });
  await assert.rejects(readPaper(workspace, 'paper', { path: 'notes/oversize.txt' }), { statusCode: 413 });
  const preview = await readPaper(workspace, 'paper', { path: main, startLine: 2, endLine: 3 });
  assert.equal(preview.content, 'A Needle\r\nUne autre ligne\r');
  assert.equal(preview.hash, hash(source));
  assert.equal((await readPaper(workspace, 'paper', { path: main })).content, source);
  const long = await readPaper(workspace, 'paper', { path: 'notes/long.txt' });
  assert.equal(long.truncated, true);
  assert.equal(long.endLine, 1);
  assert.equal((await readPaper(workspace, 'paper', { path: 'notes/long.txt', startLine: 2 })).content, 'next');
  const results = await searchPaper(workspace, 'paper', { query: 'NEEDLE' });
  assert.deepEqual(results.matches.map(result => [result.path, result.line, result.hash]), [[main, 2, hash(source)]]);
  assert.equal(results.truncated, true);
});

test('citation audit uses only allowed local files and finds duplicate and missing keys with line numbers', async t => {
  const { workspace, root } = await fixture(t);
  await fs.writeFile(path.join(root, main), [
    '\\title{Fixture}', '% \\cite{commented}', '\\citep[see]{known,',
    'Missing}', '\\nocite{*}',
  ].join('\n'));
  const bib = '@article{known, title={A source}, author={Lee}, year={2025}, journal={Journal}}';
  await fs.writeFile(path.join(root, 'manuscript', 'sources.bib'), `${bib}\n${bib}`);
  await fs.mkdir(path.join(root, 'manuscript', 'archive'));
  await fs.writeFile(path.join(root, 'manuscript', 'archive', 'archive.bib'), bib.replace('known', 'Missing'));
  await fs.writeFile(path.join(root, 'manuscript', '00_core.tex'), '% EchoPaper: private outline\n\\cite{hidden}');
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Audit attempted network I/O'); });
  const report = await auditCitations(workspace, 'paper');
  assert.equal(report.online, false);
  assert.deepEqual(report.missingCitations, [{ key: 'Missing', file: main, line: 3 }]);
  assert.equal(report.entries.length, 2);
  assert.ok(report.entries.every(item => item.issues.some(issue => /重复/.test(issue))));
  assert.equal(fetch.mock.callCount(), 0);
});

function usage(paperId = 'paper', file = main, fingerprint = hash(source)) {
  return { paperId, path: file, fingerprint, purpose: 'table', location: 'Table 1', label: 'fixture', capturedAt: '2026-01-01' };
}

function entry(id: string, sources: unknown[] = [], usages = [usage()]) {
  return { id, kind: 'evidence', title: id, revision: 1, state: 'supports', archived: false,
    sources, usages, history: [] };
}

function topic(id: string, workEntries: unknown[]) {
  return { id, paperIds: ['paper', 'another'], resourceIds: ['external', 'local'], workEntries };
}

test('JSON evidence distinguishes missing index, unlinked, changed usage, and scoped source status', async t => {
  const { workspace, root } = await fixture(t);
  const another = await createPaper(workspace, 'another');
  await fs.writeFile(path.join(another, main), 'cross-project-source');
  const materialRoot = path.join(workspace, 'materials');
  await fs.mkdir(materialRoot);
  await fs.writeFile(path.join(materialRoot, 'data.csv'), '1,2\n');
  assert.equal((await traceEvidence(workspace, 'paper', { path: main })).state, 'catalog_unavailable');
  await fs.mkdir(path.join(workspace, 'workspace'));
  const localTarget = { kind: 'resource', resourceId: 'local' };
  const foreignTarget = { kind: 'paper-file', paperId: 'another', path: main };
  const experiment = { ...entry('experiment', [{ target: localTarget, fingerprint: hash('1,2\n') }], []), kind: 'experiment' };
  const { history: _history, ...experimentVersion } = experiment;
  const experimentSource = { target: { kind: 'research-entry', entryId: 'experiment', entryKind: 'experiment' },
    fingerprint: hash(JSON.stringify(experimentVersion)), version: 1 };
  const topicEntry = [
    experiment,
    entry('unrelated', [], [usage('another')]),
    entry('elsewhere', [], [usage('paper', 'manuscript/elsewhere.tex')]),
    entry('direct', [{ target: localTarget, fingerprint: hash('1,2\n') }], [usage('paper', main, hash('old')), usage('another')]),
    entry('foreign', [{ target: foreignTarget, fingerprint: hash('cross-project-source'), label: 'PRIVATE-CROSS-PROJECT' }]),
    entry('outside', [{ target: { kind: 'resource', resourceId: 'external' }, fingerprint: hash('external'), label: 'PRIVATE-EXTERNAL' }]),
    entry('nested', [experimentSource]),
  ];
  const catalog = { version: 1, topics: [topic('research', topicEntry)],
    resources: [{ id: 'local', rootId: 'materials', path: 'data.csv', kind: 'file' },
      { id: 'external', rootId: 'external', path: 'outside.txt', kind: 'file' }],
    roots: [{ id: 'materials', path: materialRoot }, { id: 'external', path: path.dirname(workspace) }] };
  await fs.writeFile(path.join(workspace, 'workspace', 'catalog.json'), JSON.stringify(catalog));
  const answer = await traceEvidence(workspace, 'paper', { path: main });
  assert.equal(answer.state, 'linked');
  assert.deepEqual(answer.entries.map(e => [e.entryId, e.sourceState, e.usages.length]), [
    ['direct', 'current', 1], ['foreign', 'unavailable', 1], ['outside', 'unavailable', 1], ['nested', 'current', 1],
  ]);
  assert.equal(answer.entries[0].usages[0].state, 'changed');
  assert.deepEqual(answer.entries[1].sources, [{ state: 'unavailable' }]);
  assert.deepEqual(answer.entries[2].sources, [{ state: 'unavailable' }]);
  assert.doesNotMatch(JSON.stringify(answer), /PRIVATE|cross-project-source/);
  await fs.writeFile(path.join(materialRoot, 'data.csv'), '1,3\n');
  const changed = (await traceEvidence(workspace, 'paper', { path: main })).entries.find(record => record.entryId === 'nested');
  assert.equal(changed?.sourceState, 'changed');
  assert.equal(changed?.sources[0].recordedVersion, 1);
  assert.equal(changed?.sources[0].children?.[0].state, 'changed');
  await fs.writeFile(path.join(root, 'manuscript', 'unlinked.tex'), 'no links');
  assert.equal((await traceEvidence(workspace, 'paper', { path: 'manuscript/unlinked.tex' })).state, 'unlinked');
});

test('SQLite evidence reads active WAL and the settled catalog without changing workspace files', async t => {
  const { workspace } = await fixture(t);
  const folder = path.join(workspace, 'workspace');
  await fs.mkdir(folder);
  const filename = path.join(folder, 'catalog.sqlite');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(filename);
  try {
    db.exec(`
      CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);
      INSERT INTO meta VALUES ('schema_version','2');
      CREATE TABLE topics(id TEXT PRIMARY KEY,ord INTEGER,data TEXT);
      CREATE TABLE roots(id TEXT PRIMARY KEY,ord INTEGER,data TEXT);
      CREATE TABLE resources(id TEXT PRIMARY KEY,ord INTEGER,data TEXT);
      PRAGMA journal_mode=WAL;
    `);
    db.prepare('INSERT INTO topics VALUES(?,?,?)').run('t1', 0, JSON.stringify(topic('t1', [entry('wal-fixture')])));
    const state = async () => Promise.all((await fs.readdir(folder)).sort().map(async name =>
      [name, hash(await fs.readFile(path.join(folder, name)))]));
    const before = await state();
    assert.equal((await traceEvidence(workspace, 'paper', { path: main })).entries[0]?.entryId, 'wal-fixture');
    assert.deepEqual(await state(), before);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;');
    const settled = await state();
    assert.equal((await traceEvidence(workspace, 'paper', { path: main })).entries[0]?.entryId, 'wal-fixture');
    assert.deepEqual(await state(), settled);
  } finally {
    db.close();
  }
});
