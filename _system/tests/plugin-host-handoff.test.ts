import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import test, { type TestContext } from 'node:test';
import Fastify from 'fastify';
import { registerHostHandoff } from '../server/plugin/host-handoff.ts';

const targetsUrl = '/api/host/targets';
const sendUrl = '/api/host/send';
const headers = {
  host: '127.0.0.1:4173',
  origin: 'http://127.0.0.1:4173',
  'x-echopaper-handoff': '1',
  'content-type': 'application/json',
};
const task = { kind: 'analysis', text: '核对合成稿件的实验记录。\n保留原有数据。' };
const offered = { id: 'codex:4ca2a7c8-4e31-4c61-9395-ad0adb1ee821', label: 'Codex · 测试会话' };
const unlisted = 'codex:dc24aa8e-644a-4a3e-bd88-729542c02d38';

async function fixture(t: TestContext, deliver: () => Promise<'queued'> = async () => 'queued') {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'echopaper-handoff-test-'));
  const app = Fastify();
  t.after(async () => {
    try { await app.close(); }
    finally { await rm(workspace, { recursive: true, force: true }); }
  });
  const calls: { id: string; text: string }[] = [];
  let listings = 0;
  await registerHostHandoff(app, workspace, {
    targets: async () => { listings++; return [offered]; },
    send: async (id, text) => { calls.push({ id, text }); return deliver(); },
  });

  function post(url: string, body: unknown, requestHeaders: Record<string, string | undefined> = headers) {
    const definedHeaders = Object.fromEntries(Object.entries(requestHeaders).filter(([, value]) => value !== undefined));
    return app.inject({ method: 'POST', url, headers: definedHeaders, payload: JSON.stringify(body) });
  }

  async function prepare() {
    const response = await post(targetsUrl, task);
    assert.equal(response.statusCode, 200, response.body);
    const data = response.json<{ ticket: string; targets: { id: string; label: string }[] }>();
    assert.ok(typeof data.ticket === 'string' && data.ticket.length > 0);
    assert.deepEqual(data.targets, [offered]);
    return { ticket: data.ticket, target: offered.id, ...task };
  }

  return { post, prepare, calls, listings: () => listings };
}

function assertRejected(response: { statusCode: number; body: string }, reason: string) {
  assert.ok(response.statusCode < 200 || response.statusCode >= 300, reason + ' returned ' + response.body);
}

test('a prepared task goes to its offered Codex target verbatim and its ticket cannot be reused', async t => {
  const f = await fixture(t);
  const body = await f.prepare();
  assert.deepEqual(f.calls, [], 'listing targets does not deliver the task');
  const sent = await f.post(sendUrl, body);
  assert.equal(sent.statusCode, 200, sent.body);
  assert.deepEqual(sent.json(), { status: 'queued' });
  assertRejected(await f.post(sendUrl, body), 'reused ticket');
  assert.deepEqual(f.calls, [{ id: offered.id, text: task.text }]);
});

test('both handoff endpoints require same-origin loopback JSON and an explicit handoff header', async t => {
  const f = await fixture(t);
  const body = await f.prepare();
  const badHeaders = [
    ['cross-origin loopback', { ...headers, origin: 'http://127.0.0.1:4174' }],
    ['non-loopback host and origin', { ...headers, host: 'example.test:4173', origin: 'http://example.test:4173' }],
    ['missing Origin', { ...headers, origin: undefined }],
    ['missing Host', { ...headers, host: undefined }],
    ['missing handoff header', { ...headers, 'x-echopaper-handoff': undefined }],
    ['invalid handoff header', { ...headers, 'x-echopaper-handoff': '0' }],
    ['cross-site browser request', { ...headers, 'sec-fetch-site': 'cross-site' }],
    ['missing content type', { ...headers, 'content-type': undefined }],
    ['non-JSON content type', { ...headers, 'content-type': 'text/plain' }],
  ] as const;
  for (const [reason, requestHeaders] of badHeaders) {
    assertRejected(await f.post(targetsUrl, task, requestHeaders), targetsUrl + ' ' + reason);
    assertRejected(await f.post(sendUrl, body, requestHeaders), sendUrl + ' ' + reason);
  }
  assert.equal(f.listings(), 1, 'rejected requests do not list host targets');
  assert.deepEqual(f.calls, []);
});

test('handoff rejects unrecognized parameters, malformed tasks, and unauthorized targets or tickets', async t => {
  const f = await fixture(t);
  const oversizedText = '字'.repeat(12 * 1024);
  const oversizedBody = 'x'.repeat(128 * 1024);
  for (const [reason, change] of [
    ['unknown parameter', { extra: true }],
    ['custom command', { command: 'custom-test-command' }],
    ['unsupported task kind', { kind: 'custom-command' }],
    ['blank task', { text: ' \n\t ' }],
    ['oversized UTF-8 task text below the HTTP body limit', { text: oversizedText }],
    ['oversized HTTP body', { text: oversizedBody }],
  ] as const) {
    assertRejected(await f.post(targetsUrl, { ...task, ...change }), reason);
  }
  assert.equal(f.listings(), 0);

  for (const [reason, change] of [
    ['different task text', { text: '发送不同的合成研究任务。' }],
    ['different valid task kind', { kind: 'question' }],
    ['blank task', { text: '' }],
    ['oversized UTF-8 task text below the HTTP body limit', { text: oversizedText }],
    ['oversized HTTP body', { text: oversizedBody }],
    ['unlisted target', { target: unlisted }],
    ['invalid target', { target: offered.id + '\ncustom-test-command' }],
    ['unknown ticket', { ticket: 'never-issued-ticket' }],
    ['unknown parameter', { extra: true }],
    ['custom command', { command: 'custom-test-command' }],
  ] as const) {
    const body = await f.prepare();
    assertRejected(await f.post(sendUrl, { ...body, ...change }), reason);
  }
  assert.deepEqual(f.calls, []);
});

test('concurrent submissions of one ticket deliver at most once', async t => {
  const f = await fixture(t, async () => { await setImmediate(); return 'queued'; });
  const body = await f.prepare();
  const results = await Promise.all([f.post(sendUrl, body), f.post(sendUrl, body)]);
  assert.equal(results.filter(response => response.statusCode >= 200 && response.statusCode < 300).length, 1);
  assert.deepEqual(f.calls, [{ id: offered.id, text: task.text }]);
});

test('a bridge error does not retry or make a ticket reusable', async t => {
  const f = await fixture(t, async () => { throw new Error('simulated host failure'); });
  const body = await f.prepare();
  assertRejected(await f.post(sendUrl, body), 'failed bridge');
  assertRejected(await f.post(sendUrl, body), 'reuse after failed bridge');
  assert.deepEqual(f.calls, [{ id: offered.id, text: task.text }]);
});
