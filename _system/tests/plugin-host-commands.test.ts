import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { installedHostBridge } from '../server/plugin/host-commands.ts';
import { codexTargets } from '../server/plugin/codex-targets.ts';

const id = '0195375c-1377-78b1-96c4-7a0ed145d561';
const root = path.resolve('research project');
const binaries = { codex: '/host/codex', t3: '/host/t3', orca: '/host/orca', antigravity: '/usr/bin/open' };
const text = '--flag "引用" $(not-a-command)\n第二行 & #5';

test('host bridge uses a fixed command per client and keeps the entire task as data', async () => {
  const calls: {file:string;args:string[];stdin?:string}[] = [];
  const lookups: (string|undefined)[] = [];
  const bridge = installedHostBridge(root, async () => binaries, async (binary, workspace, requestedId) => {
    assert.equal(binary, binaries.codex);
    assert.equal(workspace, root);
    lookups.push(requestedId);
    return [{id,name:'Sample'}];
  }, async action => { calls.push(action); }, async () => '  --worktree string   Run in a new git worktree instead of the project folder.');
  assert.deepEqual((await bridge.targets()).map(t => t.id), ['codex:' + id, 't3', 'orca', 'antigravity']);
  assert.equal(await bridge.send('codex:' + id, text), 'queued');
  assert.deepEqual(lookups, [undefined, id]);
  assert.deepEqual(calls[0], {file:binaries.codex, args:['queue','--thread',id,'--message='+text,'--resume']});
  assert.equal(await bridge.send('t3', text), 'started');
  assert.deepEqual(calls[1], {file:binaries.t3, args:['thread','start','--title','EchoPaper',root,'-'], stdin:text});
  assert.equal(await bridge.send('orca', text), 'started');
  assert.deepEqual(calls[2], {file:binaries.orca, args:['agent','launch','--environment','local','--agent','codex','--worktree','path:'+root,'--prompt='+text,'--focus','--json']});
  assert.equal(await bridge.send('antigravity', text), 'draft');
  assert.equal(calls[3].args[2], 'antigravity://open?prompt=' + encodeURIComponent(text));
  await assert.rejects(bridge.send('antigravity', '长'.repeat(2500)));
  assert.equal(calls.length, 4);
});

test('T3 fixes the original folder when supported, refuses unknown semantics and never resubmits', async () => {
  const attempts: string[][] = [];
  let flags = '  --worktree string   Select branch; see --local in docs.';
  const bridge = installedHostBridge(root, async () => binaries, async () => [], async action => {
    attempts.push(action.args);
    assert.equal(action.stdin, text);
    throw Error('lost response');
  }, async file => { assert.equal(file, binaries.t3); return flags; });
  await assert.rejects(bridge.send('t3', text), /未发送/);
  assert.equal(attempts.length, 0);
  flags = '  --worktree string Select branch\n  --other string Use a copy instead of the project folder';
  await assert.rejects(bridge.send('t3', text), /未发送/);
  flags = '  -l, \x1b[1m--local\x1b[0m  Use the project folder.';
  await assert.rejects(bridge.send('t3', text), /lost response/);
  assert.deepEqual(attempts, [['thread','start','--local','--title','EchoPaper',root,'-']]);
  flags = '  --worktree string    Run in a new git worktree instead of\r\n       the project folder.';
  await assert.rejects(bridge.send('t3', text), /lost response/);
  assert.deepEqual(attempts[1], ['thread','start','--title','EchoPaper',root,'-']);
});

test('Codex destination is checked again immediately before enqueue and never silently reassigned', async () => {
  let offered = true;
  let launches = 0;
  const bridge = installedHostBridge(root, async () => binaries, async () => offered ? [{id,name:'Sample'}] : [],
    async () => { launches++; });
  const [choice] = await bridge.targets();
  offered = false;
  await assert.rejects(bridge.send(choice.id, text));
  await assert.rejects(bridge.send('codex:--help', text));
  await assert.rejects(bridge.send('other', text));
  assert.equal(launches, 0);
  await assert.rejects(codexTargets('codex', root));
  await assert.rejects(codexTargets(process.execPath, path.dirname(process.execPath)));
});
