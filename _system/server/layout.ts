import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { isPortable, workspaceManifest } from '../scripts/workspace-layout.mjs';
import { assertNoSymlinks, HttpError, projectId } from './security.ts';
export { isPortable, internalRoot, workspaceManifest } from '../scripts/workspace-layout.mjs';

/** Opaque workbench/host identity comparison. This is never an authorization token. */
export function workspaceKey(root:string) {
  const id=workspaceManifest(root)?.workspaceId ?? 'legacy';
  return createHash('sha256').update([id,fs.realpathSync(root)].join('|')).digest('hex').slice(0,32);
}

const topicIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/;
const paperIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;
const reserved = /^(?:共享文献|papers|materials|workspace|archive|shared|backups|_system|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;
const stat = (name:string) => fs.lstatSync(name,{throwIfNoEntry:false});
function realDirectory(dir:string) {
  const info = stat(dir);
  if (!info) return false;
  if (!info.isDirectory() || info.isSymbolicLink()) throw new HttpError(403, '项目目录必须是普通目录。');
  return true;
}

// Discovery is limited to one level. Paths never come from a project marker.
export function topicDirectories(root:string) {
  const result = new Map<string,string>();
  if (!isPortable(root)) return result;
  for (const entry of fs.readdirSync(root,{withFileTypes:true})) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name==='共享文献') continue;
    const dir=path.join(root,entry.name), home=path.join(dir,'.echopaper');
    if (!realDirectory(home)) continue;
    const marker=path.join(home,'project.json'), info=stat(marker);
    if (!info) continue;
    if (!info.isFile() || info.size>8192) throw new HttpError(409,'科研项目标记异常。');
    let id:unknown;
    try { id=JSON.parse(fs.readFileSync(marker,'utf8')).topicId; } catch { /* validated below */ }
    if (typeof id!=='string'||!topicIdPattern.test(id)) throw new HttpError(409,'科研项目标记无法读取。');
    if (result.has(id)) throw new HttpError(409,'同一科研项目存在多个副本，请保留一个工作目录。');
    result.set(id,dir);
  }
  return result;
}
export function topicDirectory(root:string, topicId:string) {
  const dir=topicDirectories(root).get(topicId);
  if (!dir) throw new HttpError(404,'未找到科研项目文件夹，请检查目录是否已移出工作区。');
  return dir;
}
function folderName(title:string) {
  const name=Array.from(title.normalize('NFC').trim().replace(/[<>:"/\\|?*\x00-\x1f]/g,'-').replace(/^\.+/,'')).slice(0,54).join('').replace(/[ .]+$/,'') || '科研项目';
  return reserved.test(name) ? name+'-项目' : name;
}
export async function ensureTopicDirectory(root:string, topicId:string,title:string) {
  if (!isPortable(root)||!topicIdPattern.test(topicId)) throw new HttpError(400,'无效的科研项目。');
  const topics=topicDirectories(root), existing=topics.get(topicId);
  if (existing) return existing;
  const taken=new Set(fs.readdirSync(root).map(name=>name.normalize('NFC').toLowerCase()));
  const name=folderName(title);
  let candidate=name;
  for (let i=2;taken.has(candidate.toLowerCase());i++) candidate=name+' ('+i+')';
  const dir=path.join(root,candidate);
  // mkdir without recursive or overwrite reserves the display name exclusively.
  try { fs.mkdirSync(dir,{mode:0o700}); } catch(e) {
    if ((e as NodeJS.ErrnoException).code==='EEXIST') throw new HttpError(409,'文件夹名称已被使用，请重试。');
    throw e;
  }
  const home=path.join(dir,'.echopaper');
  try {
    fs.mkdirSync(home,{mode:0o700});
    fs.writeFileSync(path.join(home,'project.json'),JSON.stringify({schemaVersion:1,topicId},null,2)+'\n',{flag:'wx',mode:0o600});
  } catch(e) {
    for (const d of [home,dir]) try { fs.rmdirSync(d); } catch { /* retain any concurrent data */ }
    throw e;
  }
  return dir;
}
export async function paperContainer(root:string,topicId?:string) {
  const portable=isPortable(root);
  const parent=portable?topicDirectory(root,topicId??''):root;
  const name=portable?'写作':'papers';
  const folder=await assertNoSymlinks(parent,name,true);
  await fs.promises.mkdir(folder,{recursive:true});
  return assertNoSymlinks(parent,name);
}
export function portablePapers(root:string) {
  const papers=new Map<string,string>();
  for (const topic of topicDirectories(root).values()) {
    const dir=path.join(topic,'写作');
    if (!realDirectory(dir)) continue;
    for(const paper of fs.readdirSync(dir,{withFileTypes:true})) {
      if (!paper.isDirectory() || !paperIdPattern.test(paper.name)) continue;
      const full=path.join(dir,paper.name);
      if (!stat(path.join(full,'project.json'))?.isFile()) continue;
      if (papers.has(paper.name)) throw new HttpError(409,'多个科研项目存在相同论文编号，请先处理重复副本。');
      papers.set(paper.name,full);
    }
  }
  return papers;
}
export async function paperIds(root:string) {
  if (isPortable(root)) return [...portablePapers(root).keys()];
  const papers=await assertNoSymlinks(root,'papers',true);
  if (!realDirectory(papers)) return [];
  return (await fs.promises.readdir(papers,{withFileTypes:true})).filter(entry=>entry.isDirectory()&&paperIdPattern.test(entry.name)).map(entry=>entry.name);
}
async function checkedPaperDirectory(root:string,id:string,portable?:ReadonlyMap<string,string>) {
  projectId(id);
  const papers=portable??(isPortable(root)?portablePapers(root):undefined);
  let dir:string;
  if (papers) {
    const selected=papers.get(id);
    if (!selected) throw new HttpError(404,'未找到这篇论文。');
    dir=await assertNoSymlinks(root,path.relative(root,selected).split(path.sep).join('/'));
  } else dir=await assertNoSymlinks(root,'papers/'+id);
  await assertNoSymlinks(dir,'project.json');
  return dir;
}

export function paperDirectory(root:string,id:string) {
  return checkedPaperDirectory(root,id);
}

/** A single enumeration for a directory read. Each resolved path is still checked against the filesystem. */
export async function snapshotPaperDirectories(root:string) {
  const portable=isPortable(root)?portablePapers(root):undefined;
  return {
    ids:portable?[...portable.keys()]:await paperIds(root),
    open:(id:string)=>checkedPaperDirectory(root,id,portable),
  };
}
