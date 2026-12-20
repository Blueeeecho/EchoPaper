import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { hash, withLock } from '../storage.ts';
import { HttpError, assertNoSymlinks, projectId, registeredRoot } from '../security.ts';

export type Binding = {
  workspace: string;
  project?: string;
  allowWrite: boolean;
  allowBuild: boolean;
};

function profileFile(profile: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(profile)) throw new HttpError(400, 'Invalid profile name.');
  const base = process.env.ECHOPAPER_CONFIG_DIR || path.join(os.homedir(), '.config', 'echopaper');
  if (!path.isAbsolute(base)) throw new HttpError(400, 'ECHOPAPER_CONFIG_DIR must be absolute.');
  return path.join(base, 'profiles', profile + '.json');
}

// Only the CLI can create bindings. Workspace paths are never MCP tool arguments.
export async function resolveBinding(raw: Binding): Promise<Binding> {
  if (!raw || typeof raw.workspace !== 'string' || !path.isAbsolute(raw.workspace) ||
      typeof raw.allowWrite !== 'boolean' || typeof raw.allowBuild !== 'boolean') {
    throw new HttpError(400, 'Use an absolute EchoPaper workspace or paper directory.');
  }
  let workspace = await fs.realpath(raw.workspace);
  let project = raw.project === undefined ? undefined : projectId(raw.project);
  if (path.basename(path.dirname(workspace)) === 'papers') {
    const name = projectId(path.basename(workspace));
    if (project && name !== project) throw new HttpError(403, 'Selected project does not match the paper directory.');
    workspace = path.dirname(path.dirname(workspace));
    project = name;
  }
  if (!(await fs.stat(await assertNoSymlinks(workspace, 'papers'))).isDirectory()) {
    throw new HttpError(404, 'Missing papers directory.');
  }
  if (project) await registeredRoot(workspace, project);
  return {workspace, project, allowWrite: raw.allowWrite, allowBuild: raw.allowBuild};
}

async function readProfile(file: string) {
  const s = await fs.lstat(file).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (!s) return null;
  if (!s.isFile() || s.size > 16384 || (process.platform !== 'win32' && (s.mode & 0o022))) {
    throw new HttpError(403, 'Unsafe binding file. Check permissions.');
  }
  return fs.readFile(file, 'utf8');
}

export async function loadBinding(profile: string) {
  const raw = await readProfile(profileFile(profile));
  if (!raw) throw new HttpError(404, 'Unbound profile. Run echopaper bind --workspace <absolute-root> --profile ' + profile);
  const saved = JSON.parse(raw);
  const binding = await resolveBinding(saved);
  if (binding.workspace !== saved.workspace || binding.project !== saved.project) {
    throw new HttpError(409, 'The bound directory has moved or changed. Rebind explicitly.');
  }
  return {binding, profile, hash:hash(raw)};
}

export async function bind(profile: string, raw: Binding, expectedHash: string | null) {
  const binding = await resolveBinding(raw);
  const file = profileFile(profile), dir = path.dirname(file);
  await fs.mkdir(dir, {recursive:true, mode:0o700});
  if (!(await fs.lstat(dir)).isDirectory()) throw new HttpError(403, 'Invalid profile directory.');
  const bytes = JSON.stringify(binding, null, 2) + '\n';
  return withLock(file, async () => {
    const current = await readProfile(file);
    if (current === bytes) return {profile, binding, hash:hash(bytes)};
    if ((current === null ? null : hash(current)) !== expectedHash) {
      throw new HttpError(409, 'Profile changed or already exists. Inspect with profile and pass its --expected-hash to rebind.');
    }
    if (!current) {
      await fs.writeFile(file, bytes, {mode:0o600, flag:'wx'});
    } else {
      const temp = await fs.mkdtemp(path.join(dir,'.binding-'));
      const candidate = path.join(temp,'new');
      try {
        await fs.writeFile(candidate, bytes, {mode:0o600,flag:'wx'});
        if (await readProfile(file) !== current) throw new HttpError(409, 'Binding changed. Inspect it before retrying.');
        await fs.rename(candidate, file);
      } finally {
        await fs.rm(temp, {recursive:true,force:true});
      }
    }
    return {profile,binding,hash:hash(bytes)};
  });
}
