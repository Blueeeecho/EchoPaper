import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/index.ts';
import type { previewChange } from '../server/plugin/changes.ts';
import { invokeTool } from '../server/plugin/operations.ts';
import type { Binding } from '../server/plugin/profile.ts';
import { hash } from '../server/storage.ts';

const projectId = 'WriterTest';
const file = 'manuscript/main.tex';
const original = 'Original manuscript.\n';
type Proposal = Awaited<ReturnType<typeof previewChange>>;
const confirmation = ({ changeId, confirmHash }: Proposal) => ({ projectId, changeId, confirmHash });

async function fixture(t: TestContext) {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'echopaper-writer-')));
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const root = path.join(workspace, 'papers', projectId);
  const filename = path.join(root, file);
  await fs.mkdir(path.dirname(filename), { recursive: true });
  await fs.writeFile(filename, original);
  await fs.writeFile(path.join(root, 'project.json'), JSON.stringify({
    schemaVersion: 1, id: projectId, title: 'Temporary paper', stage: 'writing',
    targets: [{ id: 'main', label: 'Main', main: file }],
  }));
  const binding: Binding = { workspace, project: projectId, allowWrite: true, allowBuild: false };
  const preview = (content: string) => invokeTool(binding, 'change_preview', {
    projectId, path: file, expectedHash: hash(original), content,
  }) as Promise<Proposal>;
  const inspect = ({ changeId }: Proposal) =>
    invokeTool(binding, 'change_inspect', { projectId, changeId }) as Promise<Proposal>;
  return { workspace, binding, preview, inspect, read: () => fs.readFile(filename, 'utf8') };
}

// Wait for both runtimes to finish loading before releasing them via stdin. Neither
// process shares an in-memory mutex or any editor state with its peer or this test.
const program = `
import { invokeTool } from './server/plugin/operations.ts';
console.log('ready');
let request = '';
for await (const chunk of process.stdin.setEncoding('utf8')) request += chunk;
const { binding, name, args } = JSON.parse(request);
try {
  const result = await invokeTool(binding, name, args);
  console.log(JSON.stringify({ code: 200, result }));
} catch (error) {
  if (!error.statusCode) throw error;
  console.log(JSON.stringify({ code: error.statusCode, error: error.message }));
}
`;

async function host(t: TestContext, binding: Binding) {
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', program], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), timeout: 20_000,
  });
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await closed;
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  assert.equal((await lines.next()).value, 'ready', stderr);
  return async (name: 'change_apply' | 'change_undo', proposal: Proposal) => {
    child.stdin.end(JSON.stringify({ binding, name, args: confirmation(proposal) }));
    const line = await lines.next();
    const [code] = await closed;
    assert.equal(code, 0, stderr);
    assert.ok(!line.done, 'Plugin host did not return a result');
    return JSON.parse(line.value) as { code: number; result?: Proposal; error?: string };
  };
}

test('two independent Node hosts racing from one hash produce one complete write and one conflict', async t => {
  const f = await fixture(t);
  const contents = ['First host.\n', 'Second host.\n'];
  const proposals = [await f.preview(contents[0]), await f.preview(contents[1])];
  assert.equal(proposals[0].beforeHash, proposals[1].beforeHash);
  assert.notEqual(proposals[0].afterHash, proposals[1].afterHash);
  const hosts = await Promise.all([host(t, f.binding), host(t, f.binding)]);
  const results = await Promise.all(hosts.map((call, i) => call('change_apply', proposals[i])));
  assert.deepEqual(results.map(item => item.code).sort(), [200, 409]);
  const winner = results.findIndex(item => item.code === 200);
  assert.equal(results[winner].result?.changeId, proposals[winner].changeId);
  assert.equal((await f.inspect(proposals[winner])).status, 'applied');
  assert.equal((await f.inspect(proposals[1 - winner])).status, 'conflicted');
  assert.equal(await f.read(), contents[winner]);
});

test('a live workbench owns writes, enforces its editor barrier, then hands off to standalone hosts', async t => {
  const f = await fixture(t);
  const app = await createApp({ workspaceRoot: f.workspace, pluginOwner: true, watch: false });
  const command = '/api/plugin/command';
  const changed = 'Approved through the workbench.\n';
  let proposal: Proposal;
  let requests = 0;
  app.server.on('request', request => { if (request.url === command) requests++; });
  try {
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const post = async (endpoint: string, payload: object, expected = 200) => {
      const response = await fetch(address + endpoint, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
        redirect: 'error', signal: AbortSignal.timeout(5000),
      });
      const text = await response.text();
      assert.equal(response.status, expected, text);
      return JSON.parse(text);
    };
    proposal = await f.preview(changed);
    assert.equal(requests, 1, 'The preview must reach the live owner');
    await post(command, { name: 'change_apply', args: confirmation(proposal) }, 403);
    assert.equal((await f.inspect(proposal)).status, 'proposed');
    assert.equal(await f.read(), original);

    const sessions = '/api/projects/' + projectId + '/editor-sessions';
    const id = 'web-editor';
    async function attempt(dirty: boolean, bufferVersion: number) {
      const submit = await host(t, f.binding);
      const register = () => post(sessions, { id, path: file, dirty, bufferVersion });
      await register();
      const pending = submit('change_apply', proposal);
      // Use the same missed-event recovery endpoint as the real editor.
      for (let i = 0; i < 150; i++) {
        const [barrier] = (await register()).barriers;
        if (barrier) {
          assert.ok(barrier.paths.includes(file));
          assert.equal(await f.read(), original, 'No write is allowed before acknowledgement');
          await post(sessions + '/' + id + '/ack', { barrierId: barrier.id, clean: !dirty, bufferVersion });
          return pending;
        }
        await delay(20);
      }
      assert.fail('The workbench never requested acknowledgement from the active editor');
    }
    const rejected = await attempt(true, 1);
    assert.equal(rejected.code, 409, rejected.error);
    assert.equal(await f.read(), original);
    assert.equal((await f.inspect(proposal)).status, 'proposed');
    const accepted = await attempt(false, 2);
    assert.equal(accepted.code, 200, accepted.error);
    assert.equal(accepted.result?.status, 'applied');
    assert.equal(await f.read(), changed);
    assert.equal(requests, 4, 'No forwarded operation should be retried');
  } finally { await app.close(); }

  await assert.rejects(fs.stat(path.join(f.workspace, '_system/runtime/plugin-owner.json')), { code: 'ENOENT' });
  const standalone = await host(t, f.binding);
  const undone = await standalone('change_undo', proposal);
  assert.equal(undone.code, 200, undone.error);
  assert.equal(undone.result?.status, 'undone');
  assert.equal(await f.read(), original);
});
