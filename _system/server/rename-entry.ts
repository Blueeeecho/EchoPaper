import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {invalidEntryName, managedEntry, renamedPath} from '../shared/project-entry.ts';
import type {Project} from '../shared/types.ts';
import {patchProject, validateTargets} from './projects.ts';
import {assertNoSymlinks, editablePath, HttpError, registeredRoot} from './security.ts';
import {documentWithRevision} from './files.ts';
import {clearWritingProvenance, writeWritingProvenance, writingProvenanceIndex} from './writing-provenance.ts';
import {readJson, withProjectMutation} from './storage.ts';

export interface RenameInput {
  from: string;
  to: string;
  expectedHash: string;
  expectedUpdatedAt?: string;
}

function checkedPath(value: unknown) {
  const file = editablePath(value);
  if (managedEntry(file)) throw new HttpError(403, '工作台管理的目录和文件不能重命名。');
  return file;
}

// Version only the requested entry. Listing the project must not read all its images.
export async function entryVersion(root: string, value: string, visitFile?: (file:string)=>Promise<void>) {
  const file = checkedPath(value);
  const filename = await assertNoSymlinks(root, file);
  const stat = await fs.lstat(filename);
  const digest = createHash('sha256');
  if (stat.isFile()) {
    await visitFile?.(file);
    const handle = await fs.open(filename, 'r');
    try {
      const opened = await handle.stat();
      if (opened.dev !== stat.dev || opened.ino !== stat.ino) throw new HttpError(409, '文件已替换，请重新选择。');
      for await (const part of handle.createReadStream({autoClose:false})) digest.update(part);
    } finally { await handle.close(); }
  } else if (stat.isDirectory()) {
    // Renaming a folder moves the tree intact. Detect additions, replacements and edits
    // between opening the dialog and confirming it without loading file contents.
    async function visit(dir: string) {
      const info = await fs.lstat(dir, {bigint:true});
      if (!info.isDirectory() && !info.isFile()) throw new HttpError(403, '目录含符号链接或特殊文件，不能直接重命名。');
      digest.update(JSON.stringify([path.relative(filename, dir), String(info.ino), String(info.size), String(info.ctimeNs)]));
      if (info.isFile() && visitFile) await visitFile(path.relative(root, dir).split(path.sep).join('/'));
      if (info.isDirectory()) {
        for (const name of (await fs.readdir(dir)).sort()) await visit(path.join(dir, name));
      }
    }
    await visit(filename);
  } else throw new HttpError(403, '只能重命名普通文件或目录。');
  return {path:file, type:stat.isDirectory() ? 'directory' : 'file', hash:digest.digest('hex')};
}

async function checkDestination(source: string, target: string) {
  const existing = await fs.lstat(target).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!existing) return;
  // A case-only change on a case-insensitive volume can resolve to the source.
  // An actual second directory entry (including a hard link) is still a conflict.
  if (source.normalize('NFC').toLowerCase() === target.normalize('NFC').toLowerCase()) {
    const before = await fs.lstat(source);
    const names = await fs.readdir(path.dirname(source));
    if (before.dev === existing.dev && before.ino === existing.ino && !names.includes(path.basename(target))) return;
  }
  throw new HttpError(409, '同名文件或目录已存在，请换一个名称。');
}

export async function renameEntry(workspace: string, id: string, input: RenameInput) {
  const root = await registeredRoot(workspace, id);
  const from = checkedPath(input.from), to = checkedPath(input.to);
  const invalid = invalidEntryName(path.posix.basename(to));
  if (invalid) throw new HttpError(400, invalid);
  if (path.posix.dirname(from) !== path.posix.dirname(to)) throw new HttpError(400, '请在原目录内重命名。');
  if (typeof input.expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(input.expectedHash)) {
    throw new HttpError(400, '重命名需要提供读取时的版本。');
  }
  return withProjectMutation(root, async () => {
    const config = await readJson<Project>(await assertNoSymlinks(root, 'project.json'));
    const targets = config.targets.map(target => ({...target, main:renamedPath(target.main, from, to)}));
    const affectsTarget = targets.some((target, i) => target.main !== config.targets[i].main);
    if (affectsTarget) {
      validateTargets(targets);
      if (input.expectedUpdatedAt !== config.updatedAt) throw new HttpError(409, '编译目标设置已变化，请核对设置后再重命名。');
    }
    const hasMarks = await writingProvenanceIndex(root);
    type Snapshot = Awaited<ReturnType<typeof documentWithRevision>>;
    const marked: {file:string; hash:string; stat:Snapshot['stat']; ranges:NonNullable<Snapshot['document']['provenance']>}[] = [];
    const version = await entryVersion(root, from, async file => {
      if (!hasMarks(file)) return;
      const snapshot = await documentWithRevision(root,file).catch(()=>undefined);
      if (snapshot?.document.provenance?.length) marked.push({file, hash:snapshot.document.hash, stat:snapshot.stat, ranges:snapshot.document.provenance});
    });
    if (version.hash !== input.expectedHash) throw new HttpError(409, '文件或目录内容已变化。请关闭此窗口，核对后重新命名。');
    if (from === to) return {...version, project:undefined};
    const source = await assertNoSymlinks(root, from);
    const destination = await assertNoSymlinks(root, to, true);
    await checkDestination(source, destination);
    await fs.rename(source, destination);
    let project: Project | undefined;
    if (affectsTarget) {
      try {
        project = await patchProject(workspace, id, {targets, expectedUpdatedAt:config.updatedAt});
      } catch (error) {
        // Do not overwrite a file recreated at the old path by an external editor.
        try {
          await checkDestination(destination, source);
          await fs.rename(destination, source);
        } catch {
          throw new HttpError(409, '编译入口更新失败，原位置无法恢复。新旧位置均已保留，请核对文件和编译目标。');
        }
        throw error;
      }
    }
    // Only move valid records after both the rename and any target update have committed.
    // The writer rechecks file identity and bytes under the new name.
    let unrecorded = 0;
    for (const {file, hash, stat, ranges} of marked) {
      const next = renamedPath(file,from,to);
      if (!await writeWritingProvenance(root,next,hash,ranges,stat)) unrecorded++;
      await clearWritingProvenance(root,file);
    }
    return {path:to, type:version.type, project, unrecorded};
  });
}
