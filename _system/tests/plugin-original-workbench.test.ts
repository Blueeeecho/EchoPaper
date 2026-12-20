import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { createApp } from '../server/index.ts';
import { resolveBinding } from '../server/plugin/profile.ts';
import { workbenchUrl } from '../server/plugin/ui.ts';
import { academicPath, academicRoute, type AcademicRoute } from '../src/academic/navigation.ts';

const cliEntry = fileURLToPath(new URL('../scripts/echopaper.mjs', import.meta.url));
const run = promisify(execFile);
const projectId = 'sample';
const paperFile = 'manuscript/附录 #1.tex';
const content = 'A synthetic manuscript for the original workbench.\n';
const shell = '<title>EchoPaper workbench fixture</title>';

async function fixture(t: TestContext) {
  const workspace = await realpath(await mkdtemp(path.join(os.tmpdir(), 'echopaper-original-ui-')));
  const paper = path.join(workspace, 'papers', projectId);
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  t.after(async () => {
    try { await app?.close(); }
    finally { await rm(workspace, { recursive: true, force: true }); }
  });
  await mkdir(path.join(paper, 'manuscript'), { recursive: true });
  await writeFile(path.join(paper, 'project.json'), JSON.stringify({
    id: projectId, title: 'Fixture paper', stage: 'writing', targets: [{ id: 'main', main: paperFile }],
  }));
  await writeFile(path.join(paper, paperFile), content);
  const dist = path.join(workspace, '_system', 'dist');
  await mkdir(dist, { recursive: true });
  await writeFile(path.join(dist, 'index.html'), shell);
  async function listen() {
    const previousDist = process.env.WORKBENCH_DIST_DIR;
    process.env.WORKBENCH_DIST_DIR = dist;
    try { app = await createApp({ workspaceRoot: workspace, watch: false, pluginOwner: true }); }
    finally {
      if (previousDist === undefined) delete process.env.WORKBENCH_DIST_DIR;
      else process.env.WORKBENCH_DIST_DIR = previousDist;
    }
    const base = await app.listen({ host: '127.0.0.1', port: 0 });
    return { base, port: Number(new URL(base).port) };
  }
  const env = { ...process.env, ECHOPAPER_CONFIG_DIR: path.join(workspace, 'ep-config') };
  return { workspace, paper, env, listen };
}

function assertRoute(url: string, base: string, route: AcademicRoute) {
  const parsed = new URL(url);
  assert.equal(parsed.origin, base);
  assert.equal(parsed.pathname, '/');
  assert.equal(parsed.search, '?plugin=1');
  const actual = academicRoute(parsed.hash);
  assert.deepEqual(actual, route);
  assert.equal(parsed.hash, '#' + academicPath(actual));
}

function cli(fixtureData: Awaited<ReturnType<typeof fixture>>, ...args: string[]) {
  return run(process.execPath, [cliEntry, 'plugin', ...args], { cwd: fixtureData.workspace, env: fixtureData.env });
}

async function json(base: string, resource: string) {
  const response = await fetch(new URL(resource, base), { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200, resource);
  return response.json();
}

test('plugin UI opens the original workbench route for the selected workspace and paper', async t => {
  const fixtureData = await fixture(t);
  const { workspace, paper } = fixtureData;
  const { base, port } = await fixtureData.listen();
  const binding = await resolveBinding({ workspace, allowWrite: false, allowBuild: false });
  const selected = await resolveBinding({ workspace: paper, allowWrite: false, allowBuild: false });
  assertRoute(await workbenchUrl(binding, { port }), base, { section: 'home' });
  assertRoute(await workbenchUrl(selected, { port }), base, { section: 'papers', paperId: projectId, paperView: 'writing' });

  for (const section of ['home', 'topics', 'experiments', 'results', 'papers', 'library', 'progress', 'presentations'] as const) {
    assertRoute(await workbenchUrl(binding, { port, section }), base, { section });
  }
  for (const paperView of ['writing', 'reviews', 'history', 'submissions', 'settings', 'backups'] as const) {
    assertRoute(await workbenchUrl(selected, { port, section: paperView }), base, { section: 'papers', paperId: projectId, paperView });
  }
  const url = await workbenchUrl(selected, { port, section: 'writing', file: paperFile });
  assertRoute(url, base, { section: 'papers', paperId: projectId, paperView: 'writing', paperFile });
  await assert.rejects(workbenchUrl(selected, { port, section: 'writing', file: '../project.json' }));
  await assert.rejects(workbenchUrl(selected, { port, section: 'reviews', file: paperFile }));
  await assert.rejects(workbenchUrl(binding, { port, section: 'unknown' }));

  const printed = await cli(fixtureData, 'ui', '--workspace', paper, '--no-open', '--port', String(port), '--section', 'writing', '--file', paperFile);
  assert.equal(printed.stderr, '');
  assert.equal(printed.stdout, url + '\n');

  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), shell);
  const health = await json(base, '/api/health');
  assert.equal(health.workspaceRoot, workspace);
  assert.equal(health.capabilities.academicWorkspace, true);
  assert.equal(health.capabilities.presentations, true);
  assert.ok(Array.isArray((await json(base, '/api/workspace/topics')).topics));
  await json(base, '/api/presentations');
  const manuscript = await json(base, `/api/projects/${projectId}/file?${new URLSearchParams({ path: paperFile })}`);
  assert.equal(manuscript.content, content);
});

test('a healthy API without a built workbench cannot yield a working link', async t => {
  const data = await fixture(t);
  await rm(path.join(data.workspace, '_system', 'dist', 'index.html'));
  const { base, port } = await data.listen();
  assert.equal((await json(base, '/api/health')).capabilities.academicWorkspace, true);
  await assert.rejects(cli(data, 'ui', '--workspace', data.workspace, '--no-open', '--port', String(port)),
    { code: 1, stdout: '', stderr: /"status":503/ });
});

test('an explicit port for a different workbench fails even with the matching server available', async t => {
  const owner = await fixture(t);
  const foreign = await fixture(t);
  const { base, port } = await owner.listen();
  const wrong = await foreign.listen();
  const binding = await resolveBinding({ workspace: owner.workspace, allowWrite: false, allowBuild: false });
  assert.equal((await json(wrong.base, '/api/health')).workspaceRoot, foreign.workspace);
  assertRoute(await workbenchUrl(binding, { port }), base, { section: 'home' });
  await assert.rejects(workbenchUrl(binding, { port: wrong.port }));
  await assert.rejects(cli(owner, 'ui', '--workspace', owner.workspace, '--no-open', '--port', String(wrong.port)), (failure: unknown) => {
    assert.ok(failure instanceof Error);
    const output = failure as Error & { code?: number; stdout?: string };
    assert.equal(typeof output.code, 'number');
    assert.notEqual(output.code, 0);
    assert.equal(output.stdout, '');
    return true;
  });
  assert.equal((await json(base, '/api/health')).workspaceRoot, owner.workspace);
});

test('plugin UI starts only the selected checkout launcher on request and reuses its workbench', async t => {
  const owner = await fixture(t);
  const { workspace } = owner;
  const scripts = path.join(workspace, '_system', 'scripts');
  const runtime = path.join(workspace, '_system', 'runtime');
  const launcher = path.join(scripts, 'control.mjs');
  const alternateLauncher = path.join(workspace, 'other-launcher.mjs');
  const instance = path.join(runtime, 'instance.json');
  const launches = path.join(workspace, 'launches.jsonl');
  const preload = path.join(workspace, 'ui-test-preload.mjs');
  const port = randomInt(49152, 65536);
  const base = `http://127.0.0.1:${port}`;
  await mkdir(scripts, { recursive: true });
  await mkdir(runtime, { recursive: true });
  await writeFile(launches, '');
  await writeFile(alternateLauncher, `
    import { appendFileSync, writeFileSync } from 'node:fs';
    appendFileSync(${JSON.stringify(launches)}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2), harness: process.env.ECHOPAPER_EXTERNAL_HARNESS }) + '\\n');
    writeFileSync(${JSON.stringify(instance)}, JSON.stringify({ root: process.cwd(), port: ${port} }));
  `);
  // Keep the CLI's discovery and launch flow, with no real health probes or browser launches.
  await writeFile(preload, `
    import childProcess from 'node:child_process';
    import { existsSync } from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const spawn = childProcess.spawn;
    childProcess.spawn = (command, args, options) => {
      if (command !== process.execPath || args[0] !== ${JSON.stringify(launcher)}) throw new Error('Unexpected child process');
      return spawn(command, args, options);
    };
    syncBuiltinESMExports();
    globalThis.fetch = async (url, options) => {
      if (existsSync(${JSON.stringify(instance)})) {
        if (String(url) === ${JSON.stringify(base + '/api/health')})
          return Response.json({ ok: true, workspaceRoot: process.cwd(), capabilities: { academicWorkspace: true } });
        if (String(url) === ${JSON.stringify(base + '/')} && options.method === 'HEAD')
          return new Response(null, { headers: { 'Content-Type': 'text/html' } });
      }
      return new Response(null, { status: 404 });
    };
  `);
  const isolated = { ...owner, env: { ...owner.env, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` } };
  const ui = (...args: string[]) => cli(isolated, 'ui', '--workspace', workspace, '--no-open', ...args);

  await symlink(alternateLauncher, launcher, 'file');
  await assert.rejects(ui('--start'), { code: 1, stdout: '', stderr: /"status":403/ });
  await rm(launcher);
  await rename(alternateLauncher, launcher);
  await assert.rejects(ui(), { code: 1, stdout: '', stderr: /"status":409/ });
  await assert.rejects(ui('--start', '--port', String(port)), { code: 2, stdout: '', stderr: /"status":400/ });
  assert.equal(await readFile(launches, 'utf8'), '');

  const launched = await ui('--start');
  assert.equal(launched.stderr, '');
  assertRoute(launched.stdout.trim(), base, { section: 'home' });
  assert.deepEqual(await ui('--start'), launched);
  const calls = (await readFile(launches, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(calls, [{ cwd: workspace, args: ['start', '--no-open'], harness: '1' }]);
});

test('the actual MCP CLI advertises only research tools even with build and write access', async t => {
  const { workspace, env } = await fixture(t);
  const frames = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'workbench-regression', version: '1' },
    } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  ].map(frame => JSON.stringify(frame)).join('\n') + '\n';
  const stdout = await new Promise<string>((resolve, reject) => {
    const processHandle = spawn(process.execPath, [cliEntry, 'plugin', 'mcp', '--workspace', workspace, '--allow-build', '--allow-write'], {
      cwd: workspace, env, stdio: 'pipe',
    });
    let text = '';
    let error = '';
    processHandle.stdout.setEncoding('utf8').on('data', chunk => { text += chunk; });
    processHandle.stderr.setEncoding('utf8').on('data', chunk => { error += chunk; });
    processHandle.stdin.on('error', reject);
    processHandle.on('error', reject);
    processHandle.on('close', code => code === 0 ? resolve(text) : reject(new Error(error)));
    processHandle.stdin.end(frames);
  });
  const replies = stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(replies[0].result.protocolVersion, '2025-11-25');
  const tools = replies.find(reply => reply.id === 2).result.tools as { name: string }[];
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'build_start', 'build_status', 'change_apply', 'change_inspect', 'change_preview', 'change_undo',
    'citation_audit', 'evidence_trace', 'paper_context', 'paper_read', 'paper_search',
  ]);
});
