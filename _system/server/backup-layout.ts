import path from 'node:path';
import fs from 'node:fs/promises';
import { assertNoSymlinks, HttpError, relativePath } from './security.ts';
import { topicDirectories } from './layout.ts';

// Keep the archive allowlist fixed. In version 2 "papers/<name>" contains
// an entire managed project, never a path supplied by the desktop picker.
export function projectNames(root:string) {
  return [...topicDirectories(root).values()].map(dir=>path.basename(dir)).sort();
}
function checkName(name:string) {
  if (!name || name.startsWith('.') || /[\x00-\x1f<>:"/\\|?*]/.test(name) || /[ .]$/.test(name) ||
      /^(?:共享文献|_system|workspace|shared|archive|materials|papers|backups|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name))
    throw new HttpError(409,'科研项目目录名无效，已停止备份或恢复。');
}
export function backupLocation(home:string,relative:string,portableRoot?:string,missing=false) {
  relativePath(relative);
  if (portableRoot && relative.startsWith('papers/')) {
    const location=relative.slice(7);
    checkName(location.split('/')[0]);
    return assertNoSymlinks(portableRoot,location,missing);
  }
  if (portableRoot && (relative==='materials'||relative.startsWith('materials/')))
    return assertNoSymlinks(portableRoot,'共享文献'+relative.slice(9),missing);
  return assertNoSymlinks(home,relative,missing);
}
export function checkProjectTargets(names:string[]) {
  const unique=new Set<string>();
  for(const name of names) {
    checkName(name);
    const key=name.normalize('NFC').toLowerCase();
    if(unique.has(key))throw new HttpError(409,'备份目录存在大小写或字符规范化冲突。');
    unique.add(key);
  }
}
export async function projectRestoreTargets(root:string,stage:string) {
  const before=projectNames(root);
  const incoming:string[]=[];
  for (const entry of await fs.readdir(path.join(stage,'papers'),{withFileTypes:true})) {
    checkName(entry.name);
    if(!entry.isDirectory()) throw new HttpError(400,'项目备份内含无效的顶层文件。');
    const marker=await assertNoSymlinks(stage,'papers/'+entry.name+'/.echopaper/project.json');
    if ((await fs.stat(marker)).size>8192 || !/^[a-z0-9][a-z0-9._-]{0,100}$/i.test(JSON.parse(await fs.readFile(marker,'utf8')).topicId??''))
      throw new HttpError(400,'项目备份标记异常。');
    if (!before.includes(entry.name)) {
      const dest=await assertNoSymlinks(root,entry.name,true);
      if(await fs.lstat(dest).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;}))
        throw new HttpError(409,'项目备份与已有普通文件夹同名，已停止恢复。');
    }
    incoming.push(entry.name);
  }
  const names=[...new Set([...before,...incoming])].sort();
  checkProjectTargets(names);
  return names.map(name=>'papers/'+name);
}
