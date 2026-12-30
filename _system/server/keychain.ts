import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pythonExecutable } from './platform.ts';
import { HttpError } from './security.ts';

const script = fileURLToPath(new URL('../scripts/provider-keychain.py', import.meta.url));
const cache = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();
const presence = new Map<string, { expires: number; pending: Promise<boolean> }>();

const cacheKey = (provider: string, url: string) =>
  `${process.env.WORKBENCH_ROOT || ''}\0${provider}@${url}`;

type ReadMode = 'read' | 'authorize';
function invoke(mode: 'exists' | ReadMode | 'write', provider: string, url: string, value = ''): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonExecutable(), [script, mode, provider, url], { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '', bytes = 0;
    const timer = setTimeout(() => { child.kill(); reject(Error('钥匙串操作超时。')); }, 15000);
    timer.unref();
    child.stdout.on('data', part => {
      bytes += part.length;
      if (bytes > 16384) { child.kill(); return; }
      output += part;
    });
    child.stderr.resume();
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => { clearTimeout(timer); resolve({ code, output }); });
    child.stdin.on('error', () => {});
    child.stdin.end(value);
  });
}

/** Status views must not request secret bytes or present a login dialog. */
export function hasKeychainEntry(provider: string, url: string): Promise<boolean> {
  const key = cacheKey(provider, url);
  if (cache.has(key)) return Promise.resolve(true);
  const now = Date.now();
  const prior = presence.get(key);
  if (prior && prior.expires > now) return prior.pending;
  const pending = invoke('exists', provider, url).then(({code}) => {
    if (code !== 0 && code !== 3) throw Error('系统凭据状态暂时不可用。');
    return code === 0;
  }).catch(() => false);
  presence.set(key, {expires: now + 60000, pending});
  return pending;
}

/** Passive access is the default. Only a connection test initiated in Settings may opt into OS UI. */
export async function readKeychain(provider: string, url: string, mode: ReadMode = 'read'): Promise<string> {
  const key = cacheKey(provider, url);
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const pending = inflight.get(key);
  if (pending) return pending;
  const task = invoke(mode, provider, url).then(({ code, output }) => {
    if (code === 4 && process.platform === 'darwin') {
      throw new HttpError(403, '登录钥匙串需要授权，已保留原凭据。请在设置中测试对应的凭据或连接。', {code:'credential_locked'}, true);
    }
    if (code === 3) presence.delete(key);
    const value = code === 0 ? output.trim() : '';
    // A cancelled prompt or a stale in-flight read must not mask a later retry/write.
    if (value && inflight.get(key) === task) cache.set(key, value);
    return value;
  }).finally(() => {
    if (inflight.get(key) === task) inflight.delete(key);
  });
  inflight.set(key, task);
  return task;
}

/** Write a credential to the OS keychain via stdin and refresh the in-memory cache. */
export async function writeKeychain(provider: string, url: string, value: string): Promise<void> {
  const trimmed = value.trim();
  const { code } = await invoke('write', provider, url, trimmed);
  if (code !== 0) throw Error('无法读写系统凭据库，请检查系统访问权限。');
  const key = cacheKey(provider, url);
  inflight.delete(key);
  presence.delete(key);
  cache.set(key, trimmed);
}

export function invalidateKeychain(provider: string, url: string): void {
  const key = cacheKey(provider, url);
  cache.delete(key);
  presence.delete(key);
  inflight.delete(key);
}
