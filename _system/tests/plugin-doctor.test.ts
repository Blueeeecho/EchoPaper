import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { prepareWorkspace } from '../scripts/workspace-layout.mjs';
import { ensureTopicDirectory } from '../server/layout.ts';

const cli = fileURLToPath(new URL('../scripts/echopaper.mjs', import.meta.url));
const readOnly = { allowWrite: false, allowBuild: false };

async function fixture(t: TestContext) {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "EchoPaper 隐私 #&' ")));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const config = path.join(home, 'CANARY-config');
  const root = path.join(home, 'CANARY-workspace');
  await fs.mkdir(root);
  function run(...args: string[]) {
    const result = spawnSync(process.execPath, [cli, 'plugin', ...args], {
      cwd: home, encoding: 'utf8', timeout: 15_000, env: { ...process.env, ECHOPAPER_CONFIG_DIR: config },
    });
    assert.ifError(result.error);
    if (args[0] === 'bind') return assert.equal(result.status, 0);
    assert.doesNotMatch(result.stdout + result.stderr, /CANARY|隐私|[a-f0-9]{64}|[a-f0-9]{8}-[a-f0-9-]{27}|\.json|\.tex/i);
    const output = JSON.parse(result.stdout || result.stderr);
    assert.equal(result.status, output.ok ? 0 : output.status === 400 ? 2 : 1);
    assert.equal(output.ok ? result.stderr : result.stdout, '');
    return output;
  }
  async function snapshot() {
    const files = (await fs.readdir(home, { recursive: true })).sort();
    return Promise.all(files.map(async name => {
      const file = path.join(home, name);
      return [name, (await fs.stat(file)).isFile() ? await fs.readFile(file, 'utf8') : null];
    }));
  }
  return { home, root, config, run, snapshot };
}

async function paper(folder: string, id: string, archived = false) {
  const dir = path.join(folder, id);
  await fs.mkdir(path.join(dir, 'manuscript'), { recursive: true });
  const main = 'manuscript/CANARY-file.tex';
  await fs.writeFile(path.join(dir, 'project.json'), JSON.stringify({
    id, archived, title: 'CANARY private title', targets: [{ id: 'main', main }],
  }));
  await fs.writeFile(path.join(dir, main), '\\title{CANARY private text}');
  return dir;
}

test('doctor reports only local summaries for direct, named and archived bindings without changing data', async t => {
  const { root, run, snapshot } = await fixture(t);
  await prepareWorkspace(root, { create: true });
  const topic = await ensureTopicDirectory(root, 'CANARY-topic', '隐私 科研 & 分组');
  const other = await ensureTopicDirectory(root, 'CANARY-other', '隐私 第二组');
  const current = await paper(path.join(topic, '写作'), 'CANARY-active');
  const archived = await paper(path.join(topic, '写作'), 'CANARY-archived', true);
  await paper(path.join(other, '写作'), 'CANARY-outside');
  run('bind', '--workspace', current);
  run('bind', '--workspace', topic, '--profile', 'CANARY-editor', '--allow-write');
  run('bind', '--workspace', archived, '--profile', 'CANARY-archive', '--allow-write', '--allow-build');
  const before = await snapshot();
  const regular = run('doctor');
  assert.deepEqual(regular, {
    ok: true, runtime: { node: process.versions.node, platform: process.platform }, transport: 'stdio',
    binding: 'profile', scope: 'paper', papers: { visible: 1, archived: 0, truncated: false },
    permissions: readOnly,
    tools: ['paper_context', 'paper_read', 'paper_search', 'citation_audit', 'evidence_trace', 'build_status'],
  });
  const editor = run('doctor', '--profile', 'CANARY-editor');
  assert.equal(editor.scope, 'topic');
  assert.deepEqual(editor.papers, { visible: 2, archived: 1, truncated: false });
  assert.deepEqual(editor.permissions, { allowWrite: true, allowBuild: false });
  assert.ok(editor.tools.includes('change_preview') && !editor.tools.includes('build_start'));
  const closed = run('doctor', '--profile', 'CANARY-archive');
  assert.equal(closed.papers.archived, 1);
  assert.deepEqual(closed.permissions, readOnly);
  const direct = run('doctor', '--workspace', root, '--allow-build');
  assert.equal(direct.binding, 'direct');
  assert.equal(direct.scope, 'workspace');
  assert.deepEqual(direct.papers, { visible: 3, archived: 1, truncated: false });
  assert.deepEqual(direct.permissions, { allowWrite: false, allowBuild: true });
  assert.ok(direct.tools.includes('build_start') && !direct.tools.includes('change_apply'));
  assert.equal(run('doctor', '--profile', 'CANARY-editor', '--allow-build').code, 'invalid_options');
  assert.deepEqual(await snapshot(), before);
});

test('doctor redacts parse failures, missing and invalid profiles and gives rebind guidance for a moved workspace', async t => {
  const { home, root, config, run, snapshot } = await fixture(t);
  const selected = ['doctor', '--profile', 'CANARY-profile'];
  const initial = await snapshot();
  assert.equal(run(...selected).code, 'profile_missing');
  assert.equal(run(...selected, '--CANARY-option').code, 'invalid_options');
  assert.equal(run('doctor', '--workspace', path.join(home, 'CANARY-missing')).code, 'workspace_missing');
  assert.deepEqual(await snapshot(), initial);
  await paper(path.join(root, 'papers'), 'CANARY-paper');
  run('bind', '--workspace', root, '--profile', 'CANARY-profile');
  await fs.rename(root, path.join(home, 'CANARY-moved'));
  const before = await snapshot();
  const missing = run(...selected);
  assert.equal(missing.code, 'binding_changed');
  assert.match(missing.hint, /echopaper profile.*echopaper bind.*--expected-hash/);
  assert.deepEqual(await snapshot(), before);
  await fs.writeFile(path.join(config, 'profiles', 'CANARY-profile.json'), 'CANARY invalid data');
  const invalid = run(...selected);
  assert.equal(invalid.code, 'binding_invalid');
  assert.equal(invalid.status, 422);
});
