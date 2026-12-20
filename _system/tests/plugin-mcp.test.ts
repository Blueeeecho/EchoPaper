import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const moduleUrl = new URL('../server/plugin/mcp.ts', import.meta.url).href;
const loader = createRequire(import.meta.url).resolve('tsx');
const program = `
import { serveMcp } from ${JSON.stringify(moduleUrl)};
const tools = [{ name: 'check', description: 'Check a test manuscript', inputSchema: { type: 'object' } }];
await serveMcp(tools, async (name, args) => {
  if (args.wait) await new Promise(resolve => setTimeout(resolve, 200));
  if (args.fail) throw Object.assign(new Error('The source changed'), { statusCode: 409 });
  return { name, args };
});`;

const request = (id: number, method: string, params?: unknown) => ({ jsonrpc: '2.0', id, method, params });
const notification = (method: string, params?: unknown) => ({ jsonrpc: '2.0', method, params });
const initialize = (protocolVersion: string) => request(1, 'initialize', {
  protocolVersion, capabilities: {}, clientInfo: { name: 'tests', version: '1.0.0' },
});
const call = (id: number, args?: unknown) => request(id, 'tools/call', { name: 'check', arguments: args });
const encode = (...messages: unknown[]) => `${messages.map(item => JSON.stringify(item)).join('\n')}\n`;

function exchange(frames: string | Buffer) {
  return new Promise<Record<string, any>[]>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', loader, '--input-type=module', '--eval', program], {
      stdio: 'pipe', timeout: 10_000,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => stdout += chunk);
    child.stderr.setEncoding('utf8').on('data', chunk => stderr += chunk);
    child.stdin.on('error', reject);
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code !== 0 || stderr) return reject(new Error(`MCP server exited (${code ?? signal})\n${stderr}`));
      try {
        resolve(stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)));
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(frames);
  });
}

test('MCP negotiates the version, lists tools, reports errors, and drains calls at EOF', async () => {
  const messages = await exchange(encode(
    request(0, 'tools/list'), initialize('9999-01-01'), notification('notifications/initialized'),
    request(2, 'ping'), request(3, 'tools/list'), call(4, { text: '证据\n原始结果' }), call(5, { fail: true }),
    call(6, 'wrong argument type'), request(7, 'tools/unknown'),
  ));
  const byId = new Map(messages.map(message => [message.id, message]));
  assert.equal(byId.get(0)?.error.code, -32002);
  assert.equal(byId.get(1)?.result.protocolVersion, '2025-11-25');
  assert.deepEqual(byId.get(2)?.result, {});
  assert.equal(byId.get(3)?.result.tools[0].name, 'check');
  const result = byId.get(4)?.result;
  assert.deepEqual(result.structuredContent, { name: 'check', args: { text: '证据\n原始结果' } });
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  assert.deepEqual(byId.get(5)?.result, {
    content: [{ type: 'text', text: 'The source changed' }],
    isError: true,
    structuredContent: { message: 'The source changed', statusCode: 409 },
  });
  assert.equal(byId.get(6)?.error.code, -32602);
  assert.equal(byId.get(7)?.error.code, -32601);
  assert.equal(messages.length, 8);
});

test('MCP bounds incoming frames and concurrent calls and honors cancellation', async () => {
  const frames = Buffer.concat([
    Buffer.from(encode(initialize('2025-06-18'), notification('notifications/initialized'))),
    Buffer.alloc(6 * 1024 * 1024 + 1, 0x20), Buffer.from('\n{"incomplete":\n'),
    Buffer.from(encode(
      call(2, { wait: true }), call(3, { wait: true }), call(4, { wait: true }), call(5, { wait: true }),
      call(6, { wait: true }), notification('notifications/cancelled', { requestId: 2 }), request(7, 'ping'),
    )),
  ]);
  const messages = await exchange(frames);
  assert.equal(messages[0].result.protocolVersion, '2025-06-18');
  assert.equal(messages[1].error.code, -32003);
  assert.equal(messages[2].error.code, -32700);
  const replies = new Map(messages.slice(3).map(message => [message.id, message]));
  assert.equal(replies.has(2), false);
  for (const id of [3, 4, 5]) assert.equal(replies.get(id)?.result.structuredContent.name, 'check');
  assert.equal(replies.get(6)?.error.code, -32001);
  assert.deepEqual(replies.get(7)?.result, {});
});

test('MCP uses compatible results for legacy clients and accepts 2025-03-26 batches', async () => {
  const frames = encode(initialize('2025-03-26'), notification('notifications/initialized'), [
    call(2, { snippet: 'tex' }), notification('notifications/ignored'), request(3, 'ping'),
  ]);
  const messages = await exchange(frames);
  assert.equal(messages[0].result.protocolVersion, '2025-03-26');
  assert.deepEqual(messages[1], [
    { jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: '{"name":"check","args":{"snippet":"tex"}}' }] } },
    { jsonrpc: '2.0', id: 3, result: {} },
  ]);
  const oldest = await exchange(encode(initialize('2024-11-05'), notification('notifications/initialized'), call(2)));
  assert.equal(oldest[0].result.protocolVersion, '2024-11-05');
  assert.equal(oldest[1].result.content[0].type, 'text');
  assert.equal(oldest[1].result.structuredContent, undefined);
});
