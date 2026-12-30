import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { prepareWorkspace } from '../../scripts/workspace-layout.mjs';
import { portablePapers, topicDirectory, workspaceManifest } from '../layout.ts';
import { hash, withLock } from '../storage.ts';
import { HttpError, assertNoSymlinks, projectId, registeredRoot } from '../security.ts';
import { sameFsPath } from '../workspace/paths.ts';
import { readBytes } from './paths.ts';

export type Binding = {
  workspace: string;
  workspaceId?: string;
  topic?: string;
  project?: string;
  allowWrite: boolean;
  allowBuild: boolean;
  /** Explicitly include connected research data and writing tools in this binding. */
  authoring?: boolean;
  allowCreate?: boolean;
};

function profileFile(profile: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(profile)) throw new HttpError(400, 'Invalid profile name.');
  const base = process.env.ECHOPAPER_CONFIG_DIR || path.join(os.homedir(), '.config', 'echopaper');
  if (!path.isAbsolute(base)) throw new HttpError(400, 'ECHOPAPER_CONFIG_DIR must be absolute.');
  return path.join(base, 'profiles', profile + '.json');
}

async function hasWorkspaceMarker(directory: string) {
  return fs.lstat(path.join(directory, '.echopaper', 'workspace.json')).then(() => true, error => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
}

function topicId(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(value))
    throw new HttpError(400, 'Invalid research project ID.');
  return value;
}

export async function assertBindingWorkspace(binding: Binding) {
  if (!binding.workspaceId) return;
  const canonical = await fs.realpath(binding.workspace).catch(() => undefined);
  if (!canonical || !sameFsPath(canonical, binding.workspace) || workspaceManifest(canonical)?.workspaceId !== binding.workspaceId)
    throw new HttpError(409, 'The bound workspace directory or identity has changed. Rebind explicitly.');
}

export async function scopedPaperRoot(binding: Binding, id: string): Promise<string> {
  if (binding.project && id !== binding.project) throw new HttpError(403, 'Paper is outside the current binding.');
  const outside = () => new HttpError(403, 'Paper is outside the current research project binding.');
  const root = await registeredRoot(binding.workspace, id).catch(error => {
    if (binding.topic && error.statusCode === 404) throw outside();
    throw error;
  });
  if (binding.topic && !sameFsPath(path.join(topicDirectory(binding.workspace, binding.topic), '写作', id), root)) throw outside();
  return root;
}

export function scopedPaperIds(workspace: string, topic: string) {
  const writing = path.join(topicDirectory(workspace, topic), '写作');
  return [...portablePapers(workspace)].filter(([, directory]) => sameFsPath(path.dirname(directory), writing)).map(([id]) => id);
}

// Only the CLI can create bindings. Workspace paths are never MCP tool arguments.
export async function resolveBinding(raw: Binding): Promise<Binding> {
  if (!raw || typeof raw.workspace !== 'string' || !path.isAbsolute(raw.workspace) ||
      typeof raw.allowWrite !== 'boolean' || typeof raw.allowBuild !== 'boolean' ||
      (raw.authoring !== undefined && typeof raw.authoring !== 'boolean') ||
      (raw.allowCreate !== undefined && typeof raw.allowCreate !== 'boolean')) {
    throw new HttpError(400, 'Use an absolute EchoPaper workspace, research project or paper directory.');
  }
  const requested = path.resolve(raw.workspace);
  if (!(await fs.lstat(requested)).isDirectory()) throw new HttpError(403, 'Select a workspace, research project, or paper directory directly.');
  const selected = await fs.realpath(requested);
  let workspace = selected;
  let topic = raw.topic === undefined ? undefined : topicId(raw.topic);
  let project = raw.project === undefined ? undefined : projectId(raw.project);
  const parent = path.dirname(selected);
  let selectedPaper = false;
  let depth = 0;
  if (!await hasWorkspaceMarker(selected)) {
    const grandparent = path.dirname(parent);
    const portableRoot = path.dirname(grandparent);
    const portablePaper = path.basename(parent) === '写作' && await hasWorkspaceMarker(portableRoot);
    if (await hasWorkspaceMarker(parent)) {
      const metadata = JSON.parse((await readBytes(selected, '.echopaper/project.json', 8192)).toString('utf8'));
      const selectedTopic = topicId(metadata?.topicId);
      if ((topic && topic !== selectedTopic) || !sameFsPath(topicDirectory(parent, selectedTopic), selected))
        throw new HttpError(403, 'Selected research project does not match the project directory.');
      workspace = parent;
      topic = selectedTopic;
      depth = 1;
    } else if (portablePaper || path.basename(parent) === 'papers') {
      const name = projectId(path.basename(selected));
      if (project && name !== project) throw new HttpError(403, 'Selected paper ID does not match the paper directory.');
      workspace = portablePaper ? portableRoot : grandparent;
      project = name;
      selectedPaper = true;
      depth = portablePaper ? 3 : 2;
    }
  }
  let selectedRoot = requested;
  for (let level = 0; level < depth; level++) selectedRoot = path.dirname(selectedRoot);
  if (depth) {
    if (!sameFsPath(await fs.realpath(selectedRoot), workspace)) throw new HttpError(403, 'The selected folder is outside its workspace.');
    await assertNoSymlinks(workspace, path.relative(selectedRoot, requested).split(path.sep).join('/'));
  }
  const workspaceId = workspaceManifest(workspace)?.workspaceId;
  if (workspaceId) await prepareWorkspace(workspace);
  else {
    if (topic) throw new HttpError(400, 'Research project binding requires a portable workspace.');
    if (!(await fs.stat(await assertNoSymlinks(workspace, 'papers'))).isDirectory())
      throw new HttpError(404, 'Missing papers directory.');
  }
  if (topic) topicDirectory(workspace, topic);
  if (raw.authoring && !project && (raw.allowWrite || raw.allowBuild))
    throw new HttpError(400, 'Bind a single paper for authoring edits or builds. Use --project PAPER_ID.');
  if (raw.allowCreate && (!raw.authoring || project))
    throw new HttpError(400, 'Creating papers requires --authoring on a workspace or research project.');
  const binding = { workspace, workspaceId, topic, project, allowWrite: raw.allowWrite, allowBuild: raw.allowBuild,
    ...(raw.authoring ? {authoring: true} : {}), ...(raw.allowCreate ? {allowCreate: true} : {}) };
  if (raw.workspaceId !== undefined && raw.workspaceId !== workspaceId) throw new HttpError(409, 'The bound workspace identity has changed. Rebind explicitly.');
  if (project) {
    const registered = await scopedPaperRoot(binding, project);
    if (selectedPaper && !sameFsPath(registered, selected)) throw new HttpError(403, 'Selected directory is not the registered paper.');
  }
  return binding;
}

async function readProfile(file: string) {
  const s = await fs.lstat(file).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (!s) return null;
  if (!s.isFile() || s.size > 16384 || (process.platform !== 'win32' && (s.mode & 0o022))) {
    throw new HttpError(403, 'Unsafe binding file. Check permissions.');
  }
  return fs.readFile(file, 'utf8');
}

export async function inspectBinding(profile: string) {
  const raw = await readProfile(profileFile(profile));
  if (!raw) throw new HttpError(404, 'Unbound profile. Run echopaper bind --workspace <absolute-root> --profile ' + profile);
  return { binding: JSON.parse(raw) as Binding, profile, hash: hash(raw) };
}

export async function loadBinding(profile: string) {
  const stored = await inspectBinding(profile);
  const saved = stored.binding;
  const binding = await resolveBinding(saved);
  if (binding.workspace !== saved.workspace || binding.workspaceId !== saved.workspaceId ||
      binding.topic !== saved.topic || binding.project !== saved.project) {
    throw new HttpError(409, 'The bound directory has moved or changed. Rebind explicitly.');
  }
  return { ...stored, binding };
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
