import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { prepareWorkspace } from '../scripts/workspace-layout.mjs';
import { ensureTopicDirectory } from '../server/layout.ts';
import { invokeTool } from '../server/plugin/operations.ts';
import { resolveBinding } from '../server/plugin/profile.ts';
import { hash } from '../server/storage.ts';

const cli = fileURLToPath(new URL('../scripts/echopaper.mjs', import.meta.url));
const main = 'manuscript/main.tex';
const readonly = { allowWrite: false, allowBuild: false };

async function workspace(t: TestContext) {
  const folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'EchoPaper 科研 ')));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  return prepareWorkspace(folder, { create: true });
}

async function paper(topic: string, id: string, content: string) {
  const dir = path.join(topic, '写作', id);
  await fs.mkdir(path.join(dir, 'manuscript'), { recursive: true });
  await fs.writeFile(path.join(dir, 'project.json'), JSON.stringify({
    id, title: id, targets: [{ id: 'main', main }], stage: 'writing',
  }));
  await fs.writeFile(path.join(dir, main), content);
  return dir;
}

test('portable CLI binds workspace, project and paper with independent read and write scope', async t => {
  const alpha = await workspace(t);
  const beta = await workspace(t);
  const work = await ensureTopicDirectory(alpha, 'graphs', '图推理');
  const other = await ensureTopicDirectory(alpha, 'retrieval', '检索研究');
  const secondWorkspaceWork = await ensureTopicDirectory(beta, 'graphs', '图推理');
  const emptyProject = await ensureTopicDirectory(alpha, 'empty', '待写作');
  const initial = 'Main paper in the first workspace.\n';
  const alternate = 'A paper with the same ID in another workspace.\n';
  const [primary, , , secondWorkspacePaper] = await Promise.all([
    paper(work, 'primary', initial), paper(work, 'appendix-paper', 'Related manuscript'),
    paper(other, 'outside', 'Out of project'), paper(secondWorkspaceWork, 'primary', alternate),
  ]);
  const config = path.join(os.tmpdir(), 'EchoPaper 插件 ' + randomUUID());
  t.after(() => fs.rm(config, { recursive: true, force: true }));
  function run(...args: string[]) {
    const result = spawnSync(process.execPath, [cli, 'plugin', ...args], {
      cwd: beta, env: { ...process.env, ECHOPAPER_CONFIG_DIR: config }, encoding: 'utf8', timeout: 15_000,
    });
    assert.ifError(result.error);
    return { code: result.status, data: JSON.parse(result.stdout || result.stderr.trim().split('\n').at(-1)!) };
  }
  const projectProfile = run('bind', '--workspace', work, '--profile', 'editing', '--allow-write');
  assert.equal(projectProfile.code, 0, JSON.stringify(projectProfile.data));
  assert.equal(projectProfile.data.binding.workspace, alpha);
  assert.equal(projectProfile.data.binding.topic, 'graphs');
  assert.ok(projectProfile.data.binding.workspaceId);
  assert.equal(run('bind', '--workspace', secondWorkspacePaper).data.binding.workspace, beta);
  assert.equal(run('project', 'primary').data.projectId, 'primary');
  assert.equal(run('file', 'read', 'primary', main).data.content, alternate);
  assert.deepEqual(run('projects', '--profile', 'editing').data.papers.map((item: { id: string }) => item.id), ['appendix-paper', 'primary']);
  assert.deepEqual(run('projects', '--workspace', emptyProject).data.papers, []);
  assert.deepEqual(run('projects', '--workspace', alpha).data.papers.map((item: { id: string }) => item.id), ['appendix-paper', 'outside', 'primary']);
  assert.equal(run('file', 'read', 'outside', main, '--profile', 'editing').data.status, 403);
  assert.equal(run('file', 'read', 'unknown', main, '--profile', 'editing').data.status, 403);
  assert.deepEqual(run('config', '--workspace', work).data.mcpServers.echopaper.args.slice(-4), ['--workspace', alpha, '--topic', 'graphs']);
  assert.equal(run('config', '--profile', 'editing').data.mcpServers.echopaper.env.ECHOPAPER_CONFIG_DIR, config);
  assert.equal(run('bind', '--workspace', beta, '--profile', 'editing').data.status, 409);

  const reader = await resolveBinding({ workspace: primary, ...readonly });
  const writer = await resolveBinding({ workspace: work, ...readonly, allowWrite: true });
  const request = { projectId: 'primary', path: main, expectedHash: hash(initial), content: 'Approved revision.\n' };
  await assert.rejects(invokeTool(reader, 'change_preview', request), { statusCode: 403 });
  await assert.rejects(invokeTool(writer, 'change_preview', { ...request, projectId: 'outside' }), { statusCode: 403 });
  const proposal = await invokeTool(writer, 'change_preview', request) as { changeId: string; confirmHash: string };
  const confirmation = { projectId: 'primary', changeId: proposal.changeId, confirmHash: proposal.confirmHash };
  await invokeTool(writer, 'change_apply', confirmation);
  assert.equal(await fs.readFile(path.join(primary, main), 'utf8'), request.content);
  assert.equal(await fs.readFile(path.join(secondWorkspacePaper, main), 'utf8'), alternate);
  await fs.stat(path.join(alpha, '.echopaper', '_system', 'runtime', 'plugin-lease.sqlite'));
  await assert.rejects(fs.stat(path.join(alpha, '_system')), { code: 'ENOENT' });
  await invokeTool(writer, 'change_undo', confirmation);
  assert.equal(await fs.readFile(path.join(primary, main), 'utf8'), initial);
  const renamed = path.join(alpha, '图推理与验证');
  await fs.rename(work, renamed);
  assert.equal(run('file', 'read', 'primary', main, '--profile', 'editing').data.content, initial);
  if (process.platform !== 'win32') {
    const link = path.join(emptyProject, '写作');
    await fs.symlink(path.join(renamed, '写作'), link, 'dir');
    assert.equal(run('bind', '--workspace', path.join(link, 'primary')).data.status, 403);
    await fs.unlink(link);
  }

  await fs.writeFile(path.join(alpha, '.echopaper', 'workspace.json'), JSON.stringify({ schemaVersion: 2, workspaceId: randomUUID() }));
  await assert.rejects(invokeTool(writer, 'paper_context', {}), { statusCode: 409 });
  assert.equal(run('projects', '--profile', 'editing').data.status, 409);
  const stale = run('profile', '--profile', 'editing').data;
  assert.equal(stale.hash, projectProfile.data.hash);
  assert.equal(run('bind', '--workspace', renamed, '--profile', 'editing', '--expected-hash', stale.hash).code, 0);
  assert.equal(run('file', 'read', 'primary', main, '--profile', 'editing').data.content, initial);
});

test('portable evidence reads historical relationships and managed sources from the project layout', async t => {
  const root = await workspace(t);
  const first = await ensureTopicDirectory(root, 'graphs', '图推理');
  await ensureTopicDirectory(root, 'retrieval', '检索研究');
  const manuscript = 'Model evidence claim.\n';
  await paper(first, 'primary', manuscript);
  const notes = path.join(first, '实验与结果', '实验记录');
  await fs.mkdir(notes, { recursive: true });
  await fs.writeFile(path.join(notes, 'results.csv'), '1,2\n');
  const source = { target: { kind: 'resource', resourceId: 'numbers' }, fingerprint: hash('1,2\n') };
  const usage = { paperId: 'primary', path: main, fingerprint: hash(manuscript), purpose: 'table', location: 'Table 1' };
  const experiment = { id: 'experiment', kind: 'experiment', title: 'Experiment', revision: 1, sources: [source], usages: [] };
  const prerequisite = { target: { kind: 'research-entry', entryId: 'experiment', entryKind: 'experiment' }, fingerprint: hash(JSON.stringify(experiment)), version: 1 };
  const evidence = { id: 'table', kind: 'evidence', title: 'Result', revision: 2, state: 'supports', sources: [prerequisite], usages: [usage], history: [] };
  const scope = (id: string, workEntries: unknown[]) => ({ id, paperIds: ['primary'], resourceIds: ['numbers'], workEntries });
  await fs.writeFile(path.join(root, '.echopaper', 'workspace', 'catalog.json'), JSON.stringify({
    version: 1, topics: [scope('graphs', [{ ...experiment, revision: 2, sources: [], history: [experiment] }, evidence]),
      scope('retrieval', [{ ...evidence, id: 'cross-project' }])],
    resources: [{ id: 'numbers', rootId: 'local-notes', path: 'results.csv', kind: 'file' }],
    roots: [{ id: 'local-notes', path: '/obsolete/workspace/source', location: { kind: 'note', topicId: 'graphs', section: 'experiments' } }],
  }));
  const binding = await resolveBinding({ workspace: first, ...readonly });
  const trace = async () => invokeTool(binding, 'evidence_trace', { projectId: 'primary', path: main }) as Promise<{
    state: string; entries: { entryId: string; sourceState: string; sources: { children: { state: string }[] }[] }[];
  }>;
  const linked = await trace();
  assert.equal(linked.state, 'linked');
  assert.deepEqual(linked.entries.map(entry => [entry.entryId, entry.sourceState]), [['table', 'changed']]);
  assert.equal(linked.entries[0].sources[0].children[0].state, 'current');
  await fs.writeFile(path.join(notes, 'results.csv'), '2,3\n');
  assert.equal((await trace()).entries[0].sources[0].children[0].state, 'changed');
});
