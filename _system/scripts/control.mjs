import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { findWorkspaceInstance, portReleased, probeWorkspacePort, requestGracefulStop, sameWorkspacePath, waitForPortRelease, WORKBENCH_PORTS } from './graceful-stop.mjs';
import { internalRoot, prepareWorkspace } from './workspace-layout.mjs';

const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 13) || nodeMajor > 26) {
  console.error('EchoPaper 需要 Node.js 22.13 至 26.x，建议使用 22.x 或 24.x；当前版本为 ' + process.version + '。');
  process.exit(1);
}

const system = await fs.realpath(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const programRoot = path.dirname(system);
const packaged = await fs.access(path.join(system, '.echopaper-packaged')).then(() => true, () => false);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function parseArgs(args) {
  const options = { action: 'start' };
  if (['start', 'stop', 'restart'].includes(args[0])) options.action = args.shift();
  while (args.length) {
    const flag = args.shift();
    switch (flag) {
      case '--workspace': options.workspace = args.shift(); if (!options.workspace || !path.isAbsolute(options.workspace)) throw new Error('--workspace 需要一个绝对路径。'); break;
      case '--create-workspace': options.create = true; break;
      case '--plugin': options.plugin = true; break;
      case '--no-open': options.noOpen = true; break;
      case '--json': options.json = true; break;
      default: throw new Error(`无法识别的参数：${flag}`);
    }
  }
  if (packaged && !options.workspace) throw new Error('已安装的控制器需要通过 --workspace 指定工作区。');
  if (options.create && (!options.workspace || options.action !== 'start')) throw new Error('--create-workspace 只能与 start --workspace 一起使用。');
  return options;
}

function contains(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

async function newestMtime(target) {
  const stat = await fs.stat(target).catch(() => null);
  if (!stat) return 0;
  if (!stat.isDirectory()) return stat.mtimeMs;
  let max = stat.mtimeMs;
  for (const entry of await fs.readdir(target, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    max = Math.max(max, await newestMtime(path.join(target, entry.name)));
  }
  return max;
}

async function distStale() {
  const indexStat = await fs.stat(path.join(system, 'dist/index.html')).catch(() => null);
  if (!indexStat) return true;
  if (packaged) return false;
  const sourceTimes = await Promise.all(['src', 'shared', 'index.html'].map(name => newestMtime(path.join(system, name))));
  return Math.max(...sourceTimes) > indexStat.mtimeMs;
}

function runtimeEnvironment(root, runtime, external, port) {
  const { NODE_OPTIONS, NODE_PATH, ...environment } = process.env;
  const tools = path.join(programRoot, 'tools');
  return {
    ...environment,
    WORKBENCH_ROOT: root,
    WORKBENCH_RUNTIME_DIR: runtime,
    WORKBENCH_DIST_DIR: path.join(system, 'dist'),
    WORKBENCH_PORT: String(port),
    ECHOPAPER_EXTERNAL_HARNESS: external ? '1' : '0',
    ...(packaged && process.platform === 'darwin' ? {
      // Archive helpers must leave the signed application bundle untouched.
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONNOUSERSITE: '1',
      ECHOPAPER_PYTHON_PATH: path.join(tools, 'python/bin/python3'),
      ECHOPAPER_GIT_PATH: '/usr/bin/git',
      TECTONIC_PATH: path.join(tools, 'tectonic/tectonic'),
    } : {}),
  };
}

function announce(root, port, options, external) {
  const url = `http://127.0.0.1:${port}` + (external ? '/?plugin=1' : '');
  if (!options.noOpen && !options.json) {
    const child = process.platform === 'win32'
      ? spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', windowsHide: true, cwd: system })
      : spawn(process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', [url], { stdio: 'ignore', cwd: system });
    child.on('error', () => {});
    child.unref();
  }
  console.log(options.json ? JSON.stringify({ workspaceRoot: root, port, url }) : `EchoPaper 已启动：${url}`);
}

function runNpm(args) {
  const windows = process.platform === 'win32';
  const { NODE_OPTIONS, NODE_PATH, ...env } = process.env;
  return spawnSync(windows ? 'npm.cmd' : 'npm', args, { cwd: system, env, stdio: ['ignore', 2, 2], shell: windows });
}

async function dependenciesReady(external) {
  const required = ['tsx', 'fastify', 'better-sqlite3'];
  if (!external) required.push('@langchain/langgraph', '@langchain/langgraph-checkpoint-sqlite');
  for (const dependency of required) {
    try { await fs.access(path.join(system, 'node_modules', dependency)); }
    catch { return false; }
  }
  const { NODE_OPTIONS, NODE_PATH, ...env } = process.env;
  const check = external
    ? "import Database from 'better-sqlite3'; new Database(':memory:').close();"
    : "import { checkAgentRuntime } from './scripts/agent-runtime.mjs'; checkAgentRuntime();";
  const probe = spawnSync(process.execPath, ['--input-type=module', '-e', check], { cwd: system, env, stdio: 'ignore' });
  return probe.status === 0;
}

async function readyProgram(external) {
  if (!await dependenciesReady(external)) {
    if (packaged) throw new Error('应用内的运行依赖缺失或与本机不兼容，请重新安装 EchoPaper。');
    console.error('正在安装当前平台依赖（首次运行或跨系统迁移需要联网）…');
    if (runNpm(['ci', '--no-audit', '--no-fund']).status !== 0) throw new Error('依赖安装失败。');
    if (!await dependenciesReady(external)) throw new Error('依赖已安装，但工作台运行环境仍不可用。请运行诊断查看详情。');
  }
  if (await distStale()) {
    if (packaged) throw new Error('应用内的网页构建缺失，请重新安装 EchoPaper。');
    if (runNpm(['run', 'build']).status !== 0) throw new Error('网页构建失败。');
  }
}

async function saveState(filename, root, { port, health }) {
  const temporary = `${filename}.${randomUUID()}`;
  try {
    await fs.writeFile(temporary, JSON.stringify({ pid: health.pid, port, root }, null, 2), { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, filename);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

async function launchServer(root, runtime, port, external) {
  const logPath = path.join(runtime, 'server.log');
  const logStat = await fs.lstat(logPath).catch(() => null);
  if (logStat && !logStat.isFile()) throw new Error(`运行日志必须是普通文件：${logPath}`);
  if (logStat && logStat.size > 5 * 1024 * 1024) await fs.rename(logPath, `${logPath}.old`);
  const logfile = await fs.open(logPath, fsConstants.O_APPEND | fsConstants.O_CREAT | fsConstants.O_WRONLY | (fsConstants.O_NOFOLLOW || 0), 0o600);
  let finished = false;
  try {
    const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
      cwd: system, detached: true, windowsHide: true, stdio: ['ignore', logfile.fd, logfile.fd],
      env: runtimeEnvironment(root, runtime, external, port),
    });
    child.once('exit', () => { finished = true; });
    child.once('error', () => { finished = true; });
    child.unref();
  } finally {
    await logfile.close();
  }
  const deadline = Date.now() + 25000;
  do {
    const found = await probeWorkspacePort(port, root, { timeoutMs: 350 });
    if (found) return found;
    if (finished) return null;
    await pause(100);
  } while (Date.now() < deadline);
  throw new Error(`等待服务启动超时，请查看 ${logPath}`);
}

async function start(root, runtime, stateFile, savedPort, options, external) {
  const useInstance = async found => {
    if (external && found.health.capabilities?.externalHarness !== true) {
      throw new Error('这个工作区正在使用独立模式。保存编辑并正常停止该工作区的服务后重试。');
    }
    await saveState(stateFile, root, found);
    announce(root, found.port, options, found.health.capabilities?.externalHarness === true);
  };
  const existing = await findWorkspaceInstance(root, { preferredPort: savedPort, timeoutMs: 350 });
  if (existing) return useInstance(existing);
  await readyProgram(external);
  const ports = savedPort ? [savedPort, ...WORKBENCH_PORTS.filter(port => port !== savedPort)] : WORKBENCH_PORTS;
  for (const port of ports) {
    if (!await portReleased(port)) continue;
    const found = await launchServer(root, runtime, port, external);
    if (found) return useInstance(found);
    // Another launcher may have acquired this workspace or this port first.
    const concurrent = await findWorkspaceInstance(root, { preferredPort: port, timeoutMs: 350 });
    if (concurrent) return useInstance(concurrent);
    if (await portReleased(port)) throw new Error(`服务未能启动，请查看 ${path.join(runtime, 'server.log')}`);
  }
  throw new Error('4173–4203 端口均被占用，请关闭一个无需使用的本机服务后重试。');
}

async function stop(root, stateFile, savedPort, { restarting = false, json = false } = {}) {
  const found = await findWorkspaceInstance(root, { preferredPort: savedPort, timeoutMs: 350 });
  if (found) await requestGracefulStop(found.port);
  const port = found?.port ?? savedPort;
  if (port) {
    await waitForPortRelease(port, { isReleased: async listener => {
      if (await portReleased(listener)) return true;
      try {
        const response = await fetch(`http://127.0.0.1:${listener}/api/health`, {
          redirect: 'error', signal: AbortSignal.timeout(350),
        });
        if (!response.ok) return false;
        const other = await response.json();
        return other.ok && typeof other.workspaceRoot === 'string' && path.isAbsolute(other.workspaceRoot)
          && !sameWorkspacePath(other.workspaceRoot, root);
      } catch {
        return false; // A nonresponding recorded listener may still be shutting down.
      }
    } });
  }
  if (!restarting) {
    await fs.rm(stateFile, { force: true });
    if (!json) console.log(found ? 'EchoPaper 后台已停止，稿件和历史记录保存在本地。' : '该工作区的 EchoPaper 后台当前未运行。');
  }
  return port;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const selected = await fs.realpath(options.workspace || programRoot).catch(error => {
    if (['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) {
      throw new Error('工作区无法访问。请确认磁盘已连接，再选择工作区或重新检查。');
    }
    throw error;
  });
  if (contains(system, selected) || (packaged && (contains(programRoot, selected) || contains(selected, programRoot)))) {
    throw new Error('请选择应用程序目录以外的工作区。');
  }
  const root = await prepareWorkspace(selected, { create: Boolean(options.create), seedDirectory: path.join(programRoot, 'shared') });
  const runtime = path.join(internalRoot(root), '_system', 'runtime');
  const stateFile = path.join(runtime, 'instance.json');
  await fs.mkdir(runtime, { recursive: true });
  const stateInfo = await fs.lstat(stateFile).catch(() => null);
  const saved = stateInfo?.isFile() && stateInfo.size <= 4096
    ? await fs.readFile(stateFile, 'utf8').then(JSON.parse).catch(() => null)
    : null;
  const savedPort = sameWorkspacePath(saved?.root, root) && Number.isInteger(saved.port) && WORKBENCH_PORTS.includes(saved.port) ? saved.port : undefined;
  const external = packaged || options.plugin || process.env.ECHOPAPER_EXTERNAL_HARNESS === '1';
  if (options.action === 'stop') return stop(root, stateFile, savedPort, options);
  const port = options.action === 'restart' ? await stop(root, stateFile, savedPort, { ...options, restarting: true }) : savedPort;
  await start(root, runtime, stateFile, port, options, external);
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
