import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { sendHostTask } from '../src/academic/HostTaskDialog';

const compiled = await build({
  entryPoints: [fileURLToPath(new URL('../src/academic/HostTaskDialog.tsx', import.meta.url))],
  bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external', loader: { '.css': 'empty' }, jsx: 'automatic',
});
const module = { exports: {} as { sendHostTask: typeof sendHostTask } };
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports);
const send = (target: string) => module.exports.sendHostTask({ kind: 'review', text: 'test' }, target, 'ticket');

test('host handoff accepts only the receipt matching the selected destination', async t => {
  let status = '';
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ status }));
  for (const [target, expected] of [['codex:session', 'queued'], ['t3', 'started'], ['orca', 'started'], ['antigravity', 'draft']]) {
    for (status of ['queued', 'started', 'draft', 'unknown']) {
      const result = await send(target);
      if (status === expected) assert.deepEqual(result, { receipt: status });
      else assert.match(result.error!, /避免重复发送/);
    }
  }
  assert.match((await send('unknown')).error!, /未发送/);
  assert.equal(fetch.mock.callCount(), 16);
});

test('empty, unreadable or uncertain replies require verification and never trigger a retry', async t => {
  const responses = [
    new Response(null, { status: 204 }), new Response(null, { status: 205 }), new Response('bad JSON'),
    Response.json(null), Response.json({}), Response.json({ error: '请重试' }, { status: 502 }),
    Response.json({ error: '请重试' }, { status: 408 }), Error('disconnected'),
  ];
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    const reply = responses.shift();
    if (reply instanceof Error) throw reply;
    return reply ?? Response.json({ error: '会话不可用，未发送。' }, { status: 409 });
  });
  const attempts = responses.length;
  for (let i = 1; i <= attempts; i++) {
    assert.match((await send('codex:session')).error!, /避免重复发送/);
    assert.equal(fetch.mock.callCount(), i);
  }
  assert.deepEqual(await send('codex:session'), { error: '会话不可用，未发送。' });
  assert.equal(fetch.mock.callCount(), attempts + 1);
});
