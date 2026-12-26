import { execFile } from 'node:child_process';
import { constants, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HostTarget } from '../../shared/host-handoff.ts';
import { HttpError } from '../security.ts';
import { codexTargets } from './codex-targets.ts';
import type { HostBridge } from './host-handoff.ts';

type Client = 'codex' | 't3' | 'orca' | 'antigravity';
type Binaries = Partial<Record<Client, string>>;
type Invocation = { file: string; args: string[]; stdin?: string };
type Launch = (request: Invocation) => Promise<void>;

function inside(root: string, name: string) {
  const relative = path.relative(root, name);
  return !relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

async function installed(workspace: string): Promise<Binaries> {
  const mac = process.platform === 'darwin';
  const root = await fs.realpath(workspace);
  const dirs = [...(process.env.PATH ?? '').split(path.delimiter), path.join(os.homedir(), '.local', 'bin')];
  if (mac) dirs.push('/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS',
    '/Applications/Codex.app/Contents/Resources', '/Applications/Orca.app/Contents/Resources/bin');
  const binaries: Binaries = {};
  for (const client of ['codex', 't3', 'orca'] as const) {
    for (const dir of dirs) {
      if (!path.isAbsolute(dir) || inside(root, dir)) continue;
      const file = path.join(dir, client + (process.platform === 'win32' ? '.exe' : ''));
      try {
        if (inside(root, await fs.realpath(file)) || !(await fs.stat(file)).isFile()) continue;
        await fs.access(file, constants.X_OK);
        binaries[client] = file;
        break;
      } catch { /* Missing PATH entries are normal for desktop launchers. */ }
    }
  }
  if (mac && await fs.stat('/Applications/Antigravity.app').then(s => s.isDirectory(), () => false)) {
    binaries.antigravity = '/usr/bin/open';
  }
  return binaries;
}

// Newer T3 installations can default to a new worktree. Earlier CLIs always
// used the project folder and reject --local. Never retry an actual send.
function t3Help(file: string) {
  return new Promise<string>((resolve, reject) => {
    execFile(file, ['thread','start','--help'], {
      shell: false, windowsHide: true, timeout: 5000, maxBuffer: 128 * 1024,
    }, (error, stdout, stderr) => error ? reject(error) : resolve(stdout || stderr)).stdin?.end();
  });
}

async function t3Location(file: string, help: typeof t3Help) {
  const options = (await help(file).catch(() => '')).replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/\r?\n[ \t]+(?=[^\s-])/g, ' ');
  if (/^[ \t]*(?:-\w,[ \t]+)?--local(?:\s|$)/m.test(options)) return ['--local'];
  if (/^[ \t]*(?:-\w,[ \t]+)?--worktree\b[^\n]*instead of the project folder\b/im.test(options)) return [];
  throw new HttpError(409, '无法确认 T3 Code 会在原项目目录启动，未发送。请检查 t3 thread start --help。');
}

function invoke(workspace:string, command:Invocation) {
  return new Promise<void>((resolve, reject) => {
    const child = execFile(command.file, command.args, {
      cwd: workspace, shell: false, windowsHide: true, timeout: 20_000, maxBuffer: 128 * 1024,
    }, error => {
      // CLI diagnostics may include the prompt or local paths.
      if (error) reject(new HttpError(409, '未确认任务送达。请核对宿主会话、本地登录和项目关联后再试。'));
      else resolve();
    });
    child.stdin?.on('error', () => { /* The exit status is authoritative. */ });
    child.stdin?.end(command.stdin);
  });
}

// The browser can choose only a server-discovered destination. Executables,
// workspace, command flags and transport are fixed by this local adapter.
export function installedHostBridge(workspace: string,
  discover = () => installed(workspace), list = codexTargets,
  launch: Launch = command => invoke(workspace, command), help = t3Help): HostBridge {
  return {
    async targets() {
      const clients = await discover();
      const targets: HostTarget[] = [];
      if (clients.codex) {
        const threads = await list(clients.codex, workspace).catch(() => []);
        for (const thread of threads) targets.push({ id: 'codex:' + thread.id, label: 'Codex · ' + thread.name });
      }
      if (clients.t3) targets.push({ id: 't3', label: 'T3 Code · 在原项目目录新建会话' });
      if (clients.orca) targets.push({ id: 'orca', label: 'Orca · 在本机工作区启动 Codex' });
      if (clients.antigravity) targets.push({ id: 'antigravity', label: 'Antigravity · 打开待发送的草稿' });
      return targets;
    },
    async send(target, text) {
      const clients = await discover();
      if (target.startsWith('codex:') && clients.codex) {
        const id = target.slice(6);
        const match = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)
          && (await list(clients.codex, workspace, id)).some(t => t.id === id);
        if (!match) throw new HttpError(409, 'Codex 会话已不可用或已移出此工作区，未发送。');
        await launch({ file: clients.codex, args: ['queue', '--thread', id, '--message=' + text, '--resume'] });
        return 'queued';
      }
      if (target === 't3' && clients.t3) {
        const location = await t3Location(clients.t3, help);
        await launch({ file: clients.t3, args: ['thread', 'start', ...location, '--title', 'EchoPaper', workspace, '-'], stdin: text });
        return 'started';
      }
      if (target === 'orca' && clients.orca) {
        await launch({ file: clients.orca, args: ['agent','launch','--environment','local','--agent','codex','--worktree','path:' + workspace,'--prompt=' + text,'--focus','--json'] });
        return 'started';
      }
      if (target === 'antigravity' && clients.antigravity) {
        const uri = 'antigravity://open?prompt=' + encodeURIComponent(text);
        if (uri.length > 8000) throw new HttpError(400, '任务超过桌面草稿链接长度，请减少材料或选择其他宿主。');
        await launch({ file: clients.antigravity, args: ['-a','/Applications/Antigravity.app',uri] });
        return 'draft';
      }
      throw new HttpError(409, '未找到对应宿主，请检查本机安装。');
    },
  };
}
