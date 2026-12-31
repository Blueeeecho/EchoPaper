import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { document, listFiles, saveDocument, upload } from '../server/files.ts';
import { renameEntry } from '../server/rename-entry.ts';
import { hash } from '../server/storage.ts';
import { sourceFiles, fingerprint } from '../server/compile-utils.ts';
import type { ProvenanceRange } from '../shared/writing-provenance.ts';

const file = 'manuscript/main.tex';
const text = 'A😀B\\cite{same} $x$\n';
const ranges: ProvenanceRange[] = [
  { from: 0, to: 1, origin: 'human' },
  { from: 1, to: 3, origin: 'ai' },
  { from: 3, to: 4, origin: 'mixed' },
];
async function fixture() {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'paper-provenance-'));
  await fs.mkdir(path.join(root, 'manuscript'));
  const source = path.join(root, file);
  const metadata = path.join(root, '.workbench', 'writing-provenance', hash(file) + '.json');
  return { root, source, metadata, close: () => fs.rm(root, { recursive: true, force: true }) };
}

test('UTF-16 provenance survives reopening without altering LaTeX or export inputs', async () => {
  const f = await fixture();
  try {
    const original = await saveDocument(f.root, file, text, null);
    const frozen = await sourceFiles(f.root);
    const saved = await saveDocument(f.root, file, text, original.hash, undefined, ranges);
    assert.deepEqual(saved.provenance, ranges);
    assert.deepEqual(await document(f.root, file), saved);
    assert.equal(await fs.readFile(f.source, 'utf8'), text);
    const exported = await sourceFiles(f.root);
    assert.deepEqual(exported, frozen);
    assert.equal(fingerprint(exported), fingerprint(frozen));
    assert.ok(!(await listFiles(f.root)).some(entry => entry.path.startsWith('.workbench')));
    assert.equal((await fs.readdir(path.dirname(f.metadata))).length, 1);
  } finally { await f.close(); }
});

test('invalid or overlapping ranges reject before modifying the manuscript or metadata', async () => {
  const f = await fixture();
  try {
    const saved = await saveDocument(f.root, file, text, null, undefined, ranges);
    for (const invalid of [
      null, {}, 'ai', [{from:0, to:text.length + 2, origin:'ai'}],
      [{from:0, to:2, origin:'human'}, {from:1, to:3, origin:'ai'}],
      [{from:0, to:1, origin:'unsupported'}], [{from:0.5, to:1, origin:'ai'}],
      [{from:0, to:0, origin:'ai'}],
    ]) {
      await assert.rejects(saveDocument(f.root, file, text + 'x', saved.hash, undefined, invalid), { statusCode: 400 });
      assert.deepEqual(await document(f.root, file), saved);
    }
  } finally { await f.close(); }
});

test('concurrent save conflict returns the winning source and its accurate provenance', async () => {
  const f = await fixture();
  try {
    const baseline = await saveDocument(f.root, file, text, null);
    const a = { content: text + 'a', ranges: [...ranges, {from: text.length, to: text.length + 1, origin: 'human'}] as ProvenanceRange[] };
    const b = { content: text + 'b', ranges: [...ranges, {from: text.length, to: text.length + 1, origin: 'ai'}] as ProvenanceRange[] };
    const results = await Promise.allSettled([a,b].map(input => saveDocument(f.root, file, input.content, baseline.hash, undefined, input.ranges)));
    const winner = results.find(r => r.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof saveDocument>>>;
    const loser = results.find(r => r.status === 'rejected') as PromiseRejectedResult;
    assert.ok(winner && loser);
    assert.equal(loser.reason.statusCode, 409);
    assert.deepEqual(loser.reason.extra.current, winner.value);
    assert.deepEqual(await document(f.root, file), winner.value);
  } finally { await f.close(); }
});

test('external changes or restoration of the same bytes never reuse stale origins', async () => {
  const f = await fixture();
  try {
    const saved = await saveDocument(f.root, file, text, null, undefined, ranges);
    await fs.writeFile(f.source, 'external change');
    assert.equal((await document(f.root, file)).provenance, undefined);
    // Simulate restoring the same bytes into a new file revision without a provenance event.
    const replacement = f.source + '.incoming';
    await fs.writeFile(replacement, text);
    await fs.rename(replacement, f.source);
    const restored = await document(f.root, file);
    assert.equal(restored.hash, saved.hash);
    assert.equal(restored.provenance, undefined);
  } finally { await f.close(); }
});

test('legacy save without provenance and explicit empty ranges clear previous labels', async () => {
  const f = await fixture();
  try {
    const saved = await saveDocument(f.root, file, text, null, undefined, ranges);
    const legacy = await saveDocument(f.root, file, text, saved.hash);
    assert.equal(legacy.provenance, undefined);
    assert.equal((await document(f.root, file)).provenance, undefined);
    const tracked = await saveDocument(f.root, file, text, legacy.hash, undefined, ranges);
    const cleared = await saveDocument(f.root, file, text, tracked.hash, undefined, []);
    assert.deepEqual(cleared.provenance, []);
    assert.equal((await document(f.root, file)).provenance, undefined);
    assert.equal(await fs.stat(f.metadata).catch(() => null), null);
  } finally { await f.close(); }
});

test('managed rename preserves marks only for the moved source; recreated path has unknown origin', async () => {
  const f = await fixture();
  try {
    const saved = await saveDocument(f.root, file, text, null, undefined, ranges);
    const root = path.join(f.root,'papers/Demo');
    await fs.mkdir(root,{recursive:true});
    for(const name of ['manuscript','.workbench']) await fs.rename(path.join(f.root,name),path.join(root,name));
    await fs.writeFile(path.join(root,'project.json'),JSON.stringify({targets:[]}));
    const moved = await renameEntry(f.root,'Demo',{from:file,to:'manuscript/renamed.tex',expectedHash:saved.hash});
    assert.equal(moved.unrecorded,0);
    assert.deepEqual((await document(root,moved.path)).provenance,ranges);
    assert.equal(await fs.stat(path.join(root,path.relative(f.root,f.metadata))).catch(()=>null),null);
    await upload(root, 'manuscript', 'main.tex', Buffer.from(text));
    assert.equal((await document(root, file)).provenance, undefined);
  } finally { await f.close(); }
});

test('malformed, mismatched and oversized metadata is ignored without blocking source access', async () => {
  const f = await fixture();
  try {
    await saveDocument(f.root, file, text, null, undefined, ranges);
    const original = JSON.parse(await fs.readFile(f.metadata, 'utf8'));
    for (const malformed of [
      '{',
      JSON.stringify({...original, path:'other.tex'}),
      JSON.stringify({...original, hash:'f'.repeat(64)}),
      JSON.stringify({...original, revision:'incorrect'}),
      JSON.stringify({...original, version:2}),
      JSON.stringify({...original, ranges:[{from:0,to:999,origin:'ai'}]}),
      ' '.repeat(2 * 1024 * 1024 + 1),
    ]) {
      await fs.writeFile(f.metadata, malformed);
      const current = await document(f.root, file);
      assert.equal(current.content, text);
      assert.equal(current.provenance, undefined);
    }
  } finally { await f.close(); }
});

test('an unavailable metadata path or symlink does not corrupt source or external files', async () => {
  const f = await fixture();
  const outside = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'paper-provenance-outside-'));
  try {
    // A non-directory in the metadata directory position forces a write failure.
    const folder = path.dirname(f.metadata);
    await fs.mkdir(path.dirname(folder));
    await fs.writeFile(folder, 'blocked');
    const saved = await saveDocument(f.root, file, text, null, undefined, ranges);
    assert.equal(saved.provenance, undefined);
    assert.equal((await document(f.root, file)).content, text);
    await fs.rm(folder);
    // Directory links work on Windows without requesting elevated privileges.
    await fs.symlink(outside, folder, 'junction');
    const sentinel = path.join(outside, path.basename(f.metadata));
    await fs.writeFile(sentinel, 'do not overwrite');
    const next = await saveDocument(f.root, file, text + 'x', saved.hash, undefined, ranges);
    assert.equal(next.provenance, undefined);
    assert.equal((await document(f.root, file)).content, text + 'x');
    assert.equal(await fs.readFile(sentinel, 'utf8'), 'do not overwrite');
  } finally { await f.close(); await fs.rm(outside, {recursive:true,force:true}); }
});

test('real file API round-trips metadata, validates CAS, and hides private sidecars', async () => {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'paper-provenance-api-'));
  const { createApp } = await import('../server/index.ts');
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  try {
    await fs.mkdir(path.join(root, 'shared/templates/english'), { recursive: true });
    await fs.writeFile(path.join(root, 'shared/templates/english/main.tex'), 'Template');
    app = await createApp({ workspaceRoot: root, watch: false });
    const project = '/api/projects/Origins';
    const created = await app.inject({ method: 'POST', url:'/api/projects', payload:{id:'Origins', title:'Origins', template:'english'} });
    assert.equal(created.statusCode, 201, created.body);
    const fileUrl = project + '/file';
    const query = '?path=' + encodeURIComponent(file);
    const initial = (await app.inject(fileUrl + query)).json();
    const payload = { path:file, content:text, expectedHash:initial.hash, provenance:ranges, expectedProvenanceHash:null };
    const saved = await app.inject({method:'PUT',url:fileUrl,payload});
    assert.equal(saved.statusCode, 200, saved.body);
    assert.deepEqual(saved.json().provenance, ranges);
    assert.deepEqual((await app.inject(fileUrl + query)).json(), saved.json());
    const metadataConflict = await app.inject({method:'PUT',url:fileUrl,payload:{...payload,expectedHash:saved.json().hash,provenance:[]}});
    assert.equal(metadataConflict.statusCode, 409, metadataConflict.body);
    const conflicted = await app.inject({method:'PUT',url:fileUrl,payload:{...payload,content:'Different',provenance:[]}});
    assert.equal(conflicted.statusCode, 409, conflicted.body);
    const protectedPath = '.workbench/writing-provenance/' + hash(file) + '.json';
    const inaccessible = await app.inject(fileUrl + '?path=' + encodeURIComponent(protectedPath));
    assert.equal(inaccessible.statusCode, 403);
    const raw = await app.inject(project + '/raw?path=' + encodeURIComponent(protectedPath));
    assert.equal(raw.statusCode, 403);
    const rename = await app.inject({method:'POST',url:project+'/files/rename',payload:{from:file,to:'manuscript/renamed.tex',expectedHash:saved.json().hash,expectedUpdatedAt:created.json().updatedAt}});
    assert.equal(rename.statusCode, 200, rename.body);
    assert.equal(rename.json().project.targets[0].main,'manuscript/renamed.tex');
    assert.deepEqual((await app.inject(fileUrl+'?path=manuscript/renamed.tex')).json(), {...saved.json(), path:'manuscript/renamed.tex'});
  } finally { await app?.close(); await fs.rm(root,{recursive:true,force:true}); }
});

test('provenance digest CAS catches stale metadata even when source bytes are identical', async () => {
  const f = await fixture();
  try {
    const initial = await saveDocument(f.root, file, text, null);
    assert.equal(initial.provenanceHash, undefined);
    const saved = await saveDocument(f.root, file, text, initial.hash, undefined, ranges, null);
    assert.equal(saved.hash, initial.hash);
    assert.match(saved.provenanceHash!, /^[a-f0-9]{64}$/);
    await assert.rejects(saveDocument(f.root, file, text, saved.hash, undefined, [], null), { statusCode: 409 });
    await assert.rejects(saveDocument(f.root, file, text, saved.hash, undefined, [], []), { statusCode: 400 });
    assert.deepEqual(await document(f.root, file), saved);
    const cleared = await saveDocument(f.root, file, text, saved.hash, undefined, [], saved.provenanceHash);
    assert.equal(cleared.provenanceHash, undefined);
    await assert.rejects(saveDocument(f.root, file, text, saved.hash, undefined, ranges, saved.provenanceHash), { statusCode: 409 });
    assert.equal((await document(f.root, file)).provenance, undefined);
  } finally { await f.close(); }
});

test('external replace between source commit and sidecar write cannot attach marks to another inode', async t => {
  const f = await fixture();
  try {
    const originalRename = fs.rename.bind(fs);
    const stub = t.mock.method(fs, 'rename', async (from: Parameters<typeof fs.rename>[0], to: Parameters<typeof fs.rename>[1]) => {
      await originalRename(from, to);
      if (to === f.source) {
        // Same byte hash, different filesystem identity: provenance is unknown.
        const replacement = f.source + '.incoming';
        await fs.writeFile(replacement, text);
        await originalRename(replacement, f.source);
      }
    });
    try {
      const saved = await saveDocument(f.root, file, text, null, undefined, ranges);
      assert.equal(saved.provenance, undefined);
      assert.equal(saved.content, text);
      assert.equal((await document(f.root, file)).provenance, undefined);
    } finally { stub.mock.restore(); }
  } finally { await f.close(); }
});

test('the last CAS rejects a sidecar-only revision change during source preparation', async t => {
  const f = await fixture();
  try {
    const saved = await saveDocument(f.root, file, text, null, undefined, ranges);
    const record = JSON.parse(await fs.readFile(f.metadata, 'utf8'));
    const other: ProvenanceRange[] = [{from:0,to:1,origin:'ai'}];
    const originalWrite = fs.writeFile.bind(fs);
    const stub = t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof fs.writeFile>) => {
      await originalWrite(...args);
      if (typeof args[0] === 'string' && path.dirname(args[0]) === path.dirname(f.source) && args[0].endsWith('.tmp')) {
        await originalWrite(f.metadata, JSON.stringify({...record, ranges:other}));
      }
    });
    try {
      await assert.rejects(saveDocument(f.root, file, text + 'next', saved.hash, undefined, ranges, saved.provenanceHash), { statusCode: 409 });
    } finally { stub.mock.restore(); }
    const current = await document(f.root, file);
    assert.equal(current.content, text);
    assert.deepEqual(current.provenance, other);
  } finally { await f.close(); }
});
