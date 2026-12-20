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
  }, async action => { calls.push(action); });
  assert.deepEqual((await bridge.targets()).map(t => t.id), ['codex:' + id, 't3', 'orca', 'antigravity']);
  assert.equal(await bridge.send('codex:' + id, text), 'queued');
  assert.deepEqual(lookups, [undefined, id]);
  assert.deepEqual(calls[0], {file:binaries.codex, args:['queue','--thread',id,'--message='+text,'--resume']});
  assert.equal(await bridge.send('t3', text), 'started');
  assert.deepEqual(calls[1], {file:binaries.t3, args:['thread','start','--title','EchoPaper',root,'-'], stdin:text});
  assert.equal(await bridge.send('orca', text), 'started');
  assert.deepEqual(calls[2], {file:binaries.orca, args:['agent','launch','--agent','codex','--worktree','path:'+root,'--prompt='+text,'--focus','--json']});
  assert.equal(await bridge.send('antigravity', text), 'draft');
  assert.equal(calls[3].args[2], 'antigravity://open?prompt=' + encodeURIComponent(text));
  await assert.rejects(bridge.send('antigravity', '长'.repeat(2500)));
  assert.equal(calls.length, 4);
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
