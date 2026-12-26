import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const metadata = '.echopaper';
const emptyFolderNoise = new Set(['.DS_Store', 'desktop.ini', 'Thumbs.db']);
const managed = ['workspace','archive','shared','backups','_system','_system/runtime'];

function fail(message) {
  throw Object.assign(new Error(message), { statusCode: 409 });
}
function stat(file) {
  return fs.lstatSync(file, { throwIfNoEntry:false });
}
function directory(file) {
  const value = stat(file);
  if (!value) return false;
  if (!value.isDirectory() || value.isSymbolicLink()) fail('工作区内的管理目录不能是文件或符号链接。');
  return true;
}
export function workspaceManifest(root) {
  const home = path.join(root, metadata);
  if (!directory(home)) return undefined;
  const filename = path.join(home, 'workspace.json');
  const info = stat(filename);
  if (!info?.isFile() || info.size > 8192) fail('这里缺少有效的工作区标记，请选择完整工作区的根目录。');
  let value;
  try { value = JSON.parse(fs.readFileSync(filename, 'utf8')); }
  catch { fail('工作区标记无法读取，已保留原文件。'); }
  if (value?.schemaVersion !== 2 || typeof value.workspaceId !== 'string' ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value.workspaceId))
    fail('无法识别这个工作区版本，请检查备份或升级 EchoPaper。');
  return value;
}
export function isPortable(root) { return !!workspaceManifest(root); }
export function internalRoot(root) { return isPortable(root) ? path.join(root, metadata) : root; }

function legacy(root) {
  return stat(path.join(root,'papers'))?.isDirectory() &&
    ['workspace','materials','shared','_system'].some(name => stat(path.join(root,name))?.isDirectory());
}
// Check the complete ancestry before creating even the runtime directory.
function checkLocation(root) {
  if (path.dirname(root) === root) fail('请选择一个独立的科研文件夹。');
  for (let parent = path.dirname(root); ; parent = path.dirname(parent)) {
    if (stat(path.join(parent,metadata,'workspace.json')) || legacy(parent))
      fail('所选目录已位于另一个工作区中，请直接打开上级工作区。');
    if (path.dirname(parent) === parent) break;
  }
}

async function seed(home, source) {
  if (!source) return;
  for (const name of ['templates','presentation-styles','checklists']) {
    const from = path.join(source, name);
    if (!directory(from)) continue;
    await fs.promises.cp(from, path.join(home, 'shared', name), {
      recursive:true, force:false, errorOnExist:true,
      filter: filename => {
        if (stat(filename)?.isSymbolicLink()) fail('模板目录包含符号链接。');
        return !path.basename(filename).startsWith('.');
      },
    });
  }
}

/** Only a caller that has explicitly selected an empty folder may initialize it.
 * A single rename publishes the marker and templates after successful staging. */
export async function prepareWorkspace(root, {create=false, seedDirectory}={}) {
  if (!path.isAbsolute(root)) fail('请选择工作区的绝对路径。');
  if (!directory(root)) fail('工作区目录不存在，请重新选择。');
  root = fs.realpathSync(root);
  checkLocation(root);
  if (isPortable(root)) {
    for (const name of managed) directory(path.join(root,metadata,name));
    if (!directory(path.join(root,metadata,'workspace'))) fail('工作区缺少科研数据目录，请从备份恢复。');
    return root;
  }
  if (legacy(root)) {
    for (const name of [...managed, 'papers','materials']) directory(path.join(root,name));
    return root;
  }
  if (fs.readdirSync(root).some(name => !emptyFolderNoise.has(name)))
    fail('文件夹中还有其他内容。请打开已有 EchoPaper 工作区，或选择空文件夹新建，再导入资料。');
  if (!create) fail('这个文件夹是空的，请选择新建工作区。');
  const stage = await fs.promises.mkdtemp(path.join(root,'.echopaper-init-'));
  try {
    for (const name of managed) await fs.promises.mkdir(path.join(stage,name), {mode:0o700});
    await seed(stage,seedDirectory);
    await fs.promises.writeFile(path.join(stage,'workspace.json'), JSON.stringify({
      schemaVersion:2,workspaceId:randomUUID(),
    },null,2)+'\n', {flag:'wx',mode:0o600});
    if (fs.readdirSync(root).some(name => name !== path.basename(stage) && !emptyFolderNoise.has(name)))
      fail('工作区初始化期间目录已变化，请重新选择。');
    await fs.promises.rename(stage,path.join(root,metadata));
  } catch(error) {
    await fs.promises.rm(stage,{recursive:true,force:true});
    throw error;
  }
  return root;
}
