import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { registerEditorSessionRoutes } from '../server/agents/editor-barrier.ts';
import { applyChange, inspectChange, previewChange, recoverChanges, undoChange } from '../server/plugin/changes.ts';
import { hash } from '../server/storage.ts';

const file = 'manuscript/main.tex';
const original = '\ufeff\\section{原稿}\r\n一句话。\r\n';
const revised = original.replace('一句话', '一段话');
const input = { path: file, content: revised, expectedHash: hash(original), description: '修订段落' };
const conflict = { statusCode: 409 };

async function fixture(t: TestContext) {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'echopaper-plugin-'));
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const root = path.join(workspace, 'papers', 'Example');
  const journal = path.join(root, '.workbench', 'plugin-changes');
  await fs.mkdir(path.join(root, 'manuscript'), { recursive: true });
  await fs.writeFile(path.join(root, 'project.json'), '{}');
  const filename = path.join(root, file);
  await fs.writeFile(filename, original);
  return {
    root, workspace, journal, filename,
    read: () => fs.readFile(filename, 'utf8'),
    record: (id: string) => path.join(journal, id + '.json'),
  };
}

test('preview is reviewable, hash-bound and local, apply and undo are idempotent and preserve exact bytes', async t => {
  const f = await fixture(t);
  assert.deepEqual(await recoverChanges(f.root), []);
  await assert.rejects(fs.stat(f.journal), { code: 'ENOENT' });
  const draft = await previewChange(f.root, input);
  assert.equal(draft.status, 'proposed');
  assert.equal(draft.beforeHash, hash(original));
  assert.equal(draft.afterHash, hash(revised));
  assert.match(draft.confirmHash, /^[a-f0-9]{64}$/);
  assert.match(draft.diff, /-一句话。/);
  assert.match(draft.diff, /\+一段话。/);
  assert.equal(draft.truncated, false);
  assert.equal(await f.read(), original);
  assert.deepEqual(await inspectChange(f.root, draft.changeId), draft);
  const other = await previewChange(f.root, input);
  assert.notEqual(other.confirmHash, draft.confirmHash);
  await assert.rejects(applyChange(f.root, draft.changeId, other.confirmHash), conflict);
  await assert.rejects(undoChange(f.root, draft.changeId, draft.confirmHash), conflict);
  assert.equal(await f.read(), original);
  const apply = () => applyChange(f.root, draft.changeId, draft.confirmHash);
  const undo = () => undoChange(f.root, draft.changeId, draft.confirmHash);
  assert.equal((await apply()).status, 'applied');
  assert.equal((await apply()).status, 'applied');
  assert.equal(await f.read(), revised);
  await assert.rejects(undoChange(f.root, draft.changeId, other.confirmHash), conflict);
  assert.equal((await undo()).status, 'undone');
  assert.equal((await undo()).status, 'undone');
  assert.equal(await f.read(), original);
  await assert.rejects(apply(), conflict);
  assert.deepEqual((await fs.readdir(f.root)).sort(), ['.workbench', 'manuscript', 'project.json']);
  assert.deepEqual((await fs.readdir(f.journal)).filter(name => name.endsWith('.txt')).sort(),
    [hash(original) + '.txt', hash(revised) + '.txt'].sort());
});

test('new files require explicit null and undo only removes an unchanged addition', async t => {
  const f = await fixture(t);
  const target = 'notes/evidence/记录.md';
  const addition = { path: target, expectedHash: null, content: 'new note' };
  await assert.rejects(previewChange(f.root, { ...input, expectedHash: null }), conflict);
  await assert.rejects(previewChange(f.root, { ...addition, expectedHash: hash('') }), conflict);
  const draft = await previewChange(f.root, addition);
  const filename = path.join(f.root, target);
  await assert.rejects(fs.stat(filename), { code: 'ENOENT' });
  await applyChange(f.root, draft.changeId, draft.confirmHash);
  assert.equal(await fs.readFile(filename, 'utf8'), addition.content);
  await undoChange(f.root, draft.changeId, draft.confirmHash);
  await assert.rejects(fs.stat(filename), { code: 'ENOENT' });
  const next = await previewChange(f.root, addition);
  await applyChange(f.root, next.changeId, next.confirmHash);
  await fs.writeFile(filename, 'author edit');
  await assert.rejects(undoChange(f.root, next.changeId, next.confirmHash), conflict);
  assert.equal(await fs.readFile(filename, 'utf8'), 'author edit');
});

test('a concurrent creation between staging and publication cannot be overwritten', async t => {
  const f = await fixture(t);
  const draft = await previewChange(f.root, { path: 'reviews/round-01/response/letter.tex', expectedHash: null, content: 'proposal' });
  const link = fs.link;
  t.mock.method(fs, 'link', async (from: string, to: string) => {
    await fs.writeFile(to, 'author', { flag: 'wx' });
    return link(from, to);
  });
  await assert.rejects(applyChange(f.root, draft.changeId, draft.confirmHash), conflict);
  assert.equal(await fs.readFile(path.join(f.root, draft.path), 'utf8'), 'author');
  assert.equal((await inspectChange(f.root, draft.changeId)).status, 'conflicted');
});

test('stale previews, competing proposals and subsequent author edits never silently rebase', async t => {
  const f = await fixture(t);
  await assert.rejects(previewChange(f.root, { ...input, expectedHash: hash('outdated') }), conflict);
  const first = await previewChange(f.root, input);
  const second = await previewChange(f.root, { ...input, content: 'another change' });
  const outcomes = await Promise.allSettled([first, second].map(p => applyChange(f.root, p.changeId, p.confirmHash)));
  const winner = outcomes.findIndex(o => o.status === 'fulfilled');
  assert.ok(winner >= 0);
  assert.equal(outcomes[1 - winner].status, 'rejected');
  const successful = [first, second][winner];
  assert.equal(hash(await f.read()), successful.afterHash);
  await fs.writeFile(f.filename, 'external edit');
  await assert.rejects(undoChange(f.root, successful.changeId, successful.confirmHash), conflict);
  assert.equal(await f.read(), 'external edit');
});

test('path allowlist excludes template files, internal records, generated responses and path aliases', async t => {
  const f = await fixture(t);
  for (const relative of [
    '../main.tex', '/tmp/elsewhere.tex', 'manuscript/../secret.tex', 'manuscript\\main.tex', 'project.json',
    'build/main.tex', 'submissions/final/main.tex', 'notes/.workbench/log.md', 'notes/agent-runs/task.md',
    'notes/ai-conversations.json', 'notes/pdf-annotations.json', 'notes/../main.tex', 'notes/source.txt:evil.md',
    'notes/secrets.md', 'notes/AGENTS.md', 'notes/api-keys.txt', 'notes/tokens/private.txt',
    'manuscript/Template.CLS', 'manuscript/format.sty', 'manuscript/style.bst', 'manuscript/figure.png',
    'reviews/r1/response/responses.tex', 'reviews/r1/response/RESPONSES.TEX', 'reviews/r1/original/comment.md',
    'reviews/r1/round.json', 'notes/source\0.txt', 'notes/COM1.md', 'notes/foo/./file.md',
  ]) {
    await assert.rejects(previewChange(f.root, { path: relative, expectedHash: null, content: 'x' }),
      (error: any) => [400, 403].includes(error.statusCode), relative);
  }
  await assert.rejects(inspectChange(f.root, '../invalid'), { statusCode: 400 });
  for (const content of ['\0bad', '\ud800', 'a'.repeat(3 * 1024 * 1024 + 1), original]) {
    await assert.rejects(previewChange(f.root, { ...input, content }), { statusCode: 400 });
  }
  await assert.rejects(previewChange(f.root, { ...input, expectedHash: '' }), { statusCode: 400 });
  assert.equal(await f.read(), original);
  await assert.rejects(fs.stat(f.journal), { code: 'ENOENT' });
});

test('a private outline cannot be exposed or created by preview, but an unmarked imported section is writable', async t => {
  const f = await fixture(t);
  const section = 'manuscript/00_CORE.tex';
  const marked = '% EchoPaper: private outline\nPersonal notes.';
  await assert.rejects(previewChange(f.root, { path: section, content: marked, expectedHash: null }), { statusCode: 403 });
  await fs.writeFile(path.join(f.root, section), marked);
  await assert.rejects(previewChange(f.root, { ...input, path: section, expectedHash: hash(marked) }), { statusCode: 403 });
  await fs.writeFile(path.join(f.root, section), original);
  const proposal = await previewChange(f.root, { ...input, path: section });
  assert.equal(proposal.status, 'proposed');
});

test('neither a swapped document link nor a journal symlink grants access', async t => {
  const f = await fixture(t);
  const destination = path.join(f.workspace, 'unrelated');
  await fs.mkdir(destination);
  await fs.symlink(destination, path.join(f.root, 'notes'), 'junction');
  await assert.rejects(previewChange(f.root, { path: 'notes/source.md', expectedHash: null, content: 'x' }), { statusCode: 403 });
  await fs.symlink(destination, path.join(f.root, '.workbench'), 'junction');
  await assert.rejects(previewChange(f.root, input), { statusCode: 403 });
  await assert.rejects(recoverChanges(f.root), { statusCode: 403 });
  assert.deepEqual(await fs.readdir(destination), []);
  await fs.unlink(path.join(f.root, '.workbench'));
  const draft = await previewChange(f.root, input);
  await fs.rename(path.join(f.root, 'manuscript'), path.join(f.root, 'old'));
  await fs.writeFile(path.join(destination, 'main.tex'), original);
  await fs.symlink(destination, path.join(f.root, 'manuscript'), 'junction');
  await assert.rejects(applyChange(f.root, draft.changeId, draft.confirmHash), { statusCode: 403 });
  assert.equal(await fs.readFile(path.join(destination, 'main.tex'), 'utf8'), original);
});

test('a failure after the file rename can be reconciled without applying the proposal twice', async t => {
  const f = await fixture(t);
  const draft = await previewChange(f.root, input);
  const rename = fs.rename;
  const hook = t.mock.method(fs, 'rename', async (...args: Parameters<typeof rename>) => {
    await rename(...args);
    if (args[1] === f.filename) throw new Error('simulated interruption');
  });
  await assert.rejects(applyChange(f.root, draft.changeId, draft.confirmHash), /simulated interruption/);
  hook.mock.restore();
  assert.equal((await inspectChange(f.root, draft.changeId)).status, 'applying');
  assert.equal(await f.read(), revised);
  assert.deepEqual(await recoverChanges(f.root), [{ changeId: draft.changeId, path: file, status: 'applied' }]);
  await undoChange(f.root, draft.changeId, draft.confirmHash);
  assert.equal(await f.read(), original);
});

test('recovery reconciles interrupted apply and undo from disk without replaying any mutation', async t => {
  const f = await fixture(t);
  for (const [interrupted, contents, expected] of [
    ['applying', original, 'proposed'], ['applying', revised, 'applied'], ['applying', 'author', 'conflicted'],
    ['undoing', revised, 'applied'], ['undoing', original, 'undone'], ['undoing', 'author', 'conflicted'],
    ['applying', 'binary\0data', 'conflicted'],
  ]) {
    await fs.writeFile(f.filename, original);
    const draft = await previewChange(f.root, input);
    const filename = f.record(draft.changeId);
    const entry = JSON.parse(await fs.readFile(filename, 'utf8'));
    await fs.mkdir(path.join(f.journal, 'pending'), { recursive: true });
    await fs.writeFile(path.join(f.journal, 'pending', draft.changeId), '');
    await fs.writeFile(filename, JSON.stringify({ ...entry, status: interrupted }));
    await fs.writeFile(f.filename, contents);
    assert.deepEqual(await recoverChanges(f.root), [{ changeId: draft.changeId, path: file, status: expected }]);
    assert.equal((await inspectChange(f.root, draft.changeId)).status, expected);
    assert.equal(await f.read(), contents);
    assert.deepEqual(await recoverChanges(f.root), []);
    assert.deepEqual(await fs.readdir(path.join(f.journal, 'pending')), []);
  }
});

test('recovery clears a leftover marker without opening an unrelated old proposal', async t => {
  const f = await fixture(t);
  const old = await previewChange(f.root, input);
  const current = await previewChange(f.root, input);
  await fs.writeFile(f.record(old.changeId), 'corrupted');
  const pending = path.join(f.journal, 'pending');
  await fs.mkdir(pending);
  await fs.writeFile(path.join(pending, current.changeId), '');
  assert.deepEqual(await recoverChanges(f.root), []);
  assert.deepEqual(await fs.readdir(pending), []);
  assert.equal((await inspectChange(f.root, current.changeId)).status, 'proposed');
  await assert.rejects(inspectChange(f.root, old.changeId), conflict);
});

test('corrupt journals and snapshots are rejected before editing', async t => {
  const f = await fixture(t);
  const draft = await previewChange(f.root, input);
  const filename = f.record(draft.changeId);
  const entry = JSON.parse(await fs.readFile(filename, 'utf8'));
  await fs.writeFile(filename, JSON.stringify({ ...entry, path: 'manuscript/other.tex' }));
  await assert.rejects(inspectChange(f.root, draft.changeId), conflict);
  await fs.writeFile(filename, JSON.stringify(entry));
  await fs.writeFile(path.join(f.journal, draft.afterHash + '.txt'), 'tampered');
  await assert.rejects(applyChange(f.root, draft.changeId, draft.confirmHash), conflict);
  assert.equal(await f.read(), original);
});

test('a long replacement has a bounded review with both sides and an explicit truncation flag', async t => {
  const f = await fixture(t);
  const before = 'a\n'.repeat(100000);
  await fs.writeFile(f.filename, before);
  const draft = await previewChange(f.root, { ...input, expectedHash: hash(before), content: 'b\n'.repeat(100000) });
  assert.equal(draft.truncated, true);
  assert.ok(draft.diff.length < 16384);
  assert.match(draft.diff, /-a/);
  assert.match(draft.diff, /\+b/);
  assert.equal(await f.read(), before);
});

async function openEditor(t: TestContext, workspace: string, clean: boolean) {
  type Handler = (request: { params: { id: string; sessionId?: string }; body: object }) => Promise<unknown>;
  const routes = new Map<string, Handler>();
  let close = async () => {};
  const app = {
    post(name: string, fn: Handler) { routes.set(name, fn); },
    delete() {},
    addHook(_: string, fn: () => Promise<void>) { close = fn; },
  } as unknown as Parameters<typeof registerEditorSessionRoutes>[0];
  const base = '/api/projects/:id/editor-sessions';
  const params = { id: 'Example', sessionId: 'plugin-test' };
  let acknowledgement: Promise<unknown> | undefined;
  registerEditorSessionRoutes(app, workspace, event => {
    if (event.type !== 'editor.barrier' || !event.barrier || acknowledgement) return;
    acknowledgement = routes.get(base + '/:sessionId/ack')!({
      params, body: { barrierId: event.barrier.id, bufferVersion: 1, clean },
    });
  });
  t.after(() => close());
  const update = (dirty: boolean, bufferVersion: number) =>
    routes.get(base)!({ params, body: { id: params.sessionId, path: file, dirty, bufferVersion } });
  await update(!clean, 1);
  return { dirty: () => update(true, 2), acknowledged: () => acknowledgement };
}

test('an editor refusing the clean-buffer handshake blocks apply and leaves the proposal available', async t => {
  const f = await fixture(t);
  const draft = await previewChange(f.root, input);
  const editor = await openEditor(t, f.workspace, false);
  await assert.rejects(applyChange(f.root, draft.changeId, draft.confirmHash), conflict);
  assert.ok(editor.acknowledged());
  await editor.acknowledged();
  assert.equal((await inspectChange(f.root, draft.changeId)).status, 'proposed');
  assert.equal(await f.read(), original);
});

test('a new dirty state while preparing the replacement revokes an already granted editor lease', async t => {
  const f = await fixture(t);
  const draft = await previewChange(f.root, input);
  const editor = await openEditor(t, f.workspace, true);
  const write = fs.writeFile;
  let interrupted = false;
  t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof write>) => {
    await write(...args);
    if (path.basename(String(args[0])).startsWith('.main.tex.')) {
      interrupted = true;
      await editor.dirty();
    }
  });
  await assert.rejects(applyChange(f.root, draft.changeId, draft.confirmHash), /编辑器状态已变化/);
  assert.ok(interrupted);
  assert.equal((await inspectChange(f.root, draft.changeId)).status, 'proposed');
  assert.equal(await f.read(), original);
});
