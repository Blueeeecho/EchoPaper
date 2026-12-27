import { spawn } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';

const targetLimit = 20;
const timeoutMs = 8000;
const maxOutputBytes = 1024 * 1024;
const interactiveSources = ['cli', 'vscode', 'appServer'];
const threadIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const inheritedSettings = [
  'HOME', 'CODEX_HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH',
  'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'PATH', 'Path', 'TMP', 'TEMP', 'TMPDIR',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'LANG', 'LC_ALL',
];

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function listThreads(binary: string, directories: string[], requestedId?: string): Promise<unknown[]> {
  const env: NodeJS.ProcessEnv = {};
  for (const name of inheritedSettings) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }

  return new Promise((resolve, reject) => {
    const child = spawn(binary, ['app-server', '--stdio', '--disable', 'plugins'], {
      cwd: path.dirname(binary), env, stdio: ['pipe', 'pipe', 'ignore'], shell: false, windowsHide: true,
    });
    let finished = false;
    let initialized = false;
    let output = '';
    let outputBytes = 0;
    const timer = setTimeout(() => fail('Codex did not return its session list in time.'), timeoutMs);

    function finish() {
      if (finished) return false;
      finished = true;
      clearTimeout(timer);
      child.stdin.end();
      child.stdout.destroy();
      if (child.exitCode === null && child.signalCode === null) {
        const stop = setTimeout(() => child.kill('SIGKILL'), 700);
        stop.unref();
        child.once('close', () => clearTimeout(stop));
      }
      return true;
    }

    function fail(message: string) {
      if (finish()) reject(new Error(message));
    }

    function send(message: Record<string, unknown>) {
      child.stdin.write(JSON.stringify(message) + '\n');
    }

    child.once('error', () => fail('The Codex app-server could not start.'));
    child.once('close', () => fail('The Codex app-server ended before returning a session list.'));
    child.stdin.on('error', () => fail('The Codex app-server connection closed.'));
    child.stdout.on('error', () => fail('The Codex app-server connection closed.'));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (finished) return;
      outputBytes += Buffer.byteLength(chunk, 'utf8');
      if (outputBytes > maxOutputBytes) return fail('The Codex session list exceeded its size limit.');
      output += chunk;

      let newline = output.indexOf('\n');
      while (newline >= 0 && !finished) {
        const line = output.slice(0, newline).trim();
        output = output.slice(newline + 1);
        newline = output.indexOf('\n');
        if (!line) continue;
        let response: Record<string, unknown> | undefined;
        try { response = object(JSON.parse(line)); }
        catch { return fail('The Codex app-server returned an invalid response.'); }

        if (response?.id === 1 && !initialized) {
          if (response.error || !object(response.result)) return fail('The Codex app-server could not initialize.');
          initialized = true;
          send({ method: 'initialized' });
          send({ id: 2, method: 'thread/list', params: {
            cwd: directories, archived: false, useStateDbOnly: true,
            sourceKinds: interactiveSources, modelProviders: [], sortKey: 'updated_at', sortDirection: 'desc',
            limit: requestedId ? 1 : targetLimit,
            ...(requestedId ? { includedThreadIds: [requestedId] } : {}),
          } });
        } else if (response?.id === 2 && initialized) {
          const data = object(response.result)?.data;
          if (response.error || !Array.isArray(data) || data.length > targetLimit) {
            return fail('The Codex app-server could not list workspace sessions.');
          }
          if (finish()) resolve(data);
        }
      }
    });

    send({ id: 1, method: 'initialize', params: {
      clientInfo: { name: 'echopaper', title: 'EchoPaper', version: '1.0.0' },
    } });
  });
}

export async function codexTargets(binary: string, workspace: string, requestedId?: string): Promise<Array<{id: string; name: string}>> {
  if (requestedId !== undefined && !threadIdPattern.test(requestedId)) return [];
  if (!path.isAbsolute(binary) || !path.isAbsolute(workspace)) {
    throw new Error('Codex and the selected workspace must have absolute paths.');
  }
  const [executable, canonicalWorkspace] = await Promise.all([realpath(binary), realpath(workspace)])
    .catch(() => { throw new Error('Could not resolve Codex or the selected workspace.'); });
  if (!await stat(executable).then(file => file.isFile(), () => false)) {
    throw new Error('Could not locate the Codex executable.');
  }
  const relative = path.relative(canonicalWorkspace, executable);
  if (!relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))) {
    throw new Error('Select an installed Codex executable outside the research workspace.');
  }

  const directories = new Set([path.resolve(workspace), canonicalWorkspace]);
  // macOS may record /tmp or /var while realpath resolves to /private/tmp or /private/var.
  if (process.platform === 'darwin' && /^\/private\/(?:tmp|var)(?:\/|$)/.test(canonicalWorkspace)) {
    directories.add(canonicalWorkspace.slice('/private'.length));
  }
  const threads = await listThreads(executable, [...directories], requestedId);
  const targets = new Map<string, {id: string; name: string}>();
  for (const item of threads) {
    const thread = object(item);
    if (!thread || typeof thread.id !== 'string' || !threadIdPattern.test(thread.id) ||
        (requestedId && thread.id.toLowerCase() !== requestedId.toLowerCase()) ||
        thread.ephemeral !== false || (thread.archived !== undefined && thread.archived !== false) ||
        thread.agentNickname != null || thread.agentRole != null ||
        typeof thread.source !== 'string' || !interactiveSources.includes(thread.source) ||
        typeof thread.cwd !== 'string' || thread.cwd.length > 4096 || !path.isAbsolute(thread.cwd)) continue;
    if (await realpath(thread.cwd).catch(() => undefined) !== canonicalWorkspace) continue;

    const title = typeof thread.name === 'string'
      ? thread.name.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim()
      : '';
    const id = thread.id.toLowerCase();
    if (!targets.has(id)) targets.set(id, { id, name: Array.from(title).slice(0,160).join('') || id.slice(0,8) });
  }
  return [...targets.values()];
}
