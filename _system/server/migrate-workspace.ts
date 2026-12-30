import fs from 'node:fs';
import path from 'node:path';
import {backup,DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import type {ResearchTopic} from '../shared/workspace-types';
import {prepareWorkspace} from '../scripts/workspace-layout.mjs';
import {ensureTopicDirectory,internalRoot,topicDirectories,paperIds,paperDirectory,isPortable} from './layout';
import {normalizeRegistry} from './model-providers';
import {projectId,relativePath} from './security';
import {PORTABLE_NOTE_FOLDERS,sourcePath,sameFsPath,contains,type CatalogSourceRoot} from './workspace/paths';

const sections = new Map([['课题笔记','ideation'],['方案与实验','experiments'],['结果与证据','results']] as const);
type Section='ideation'|'experiments'|'results';
const noteSections:ReadonlyMap<string,Section>=sections;
const stat = (file:string)=>fs.lstatSync(file,{throwIfNoEntry:false});
const block=Buffer.allocUnsafe(128*1024);
const fileHash=(file:string)=>{
  const hash=createHash('sha256');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try {for(let n;(n=fs.readSync(fd,block,0,block.length,null));)hash.update(block.subarray(0,n));}
  finally {fs.closeSync(fd);}
  return hash.digest('hex');
};
const legacyCatalog='workspace/catalog.sqlite';
const publicationSettings=['_system/runtime/ai-settings.json','_system/runtime/model-providers.json'];
const contentTrees=['papers','materials','workspace','archive','shared/templates','shared/checklists','shared/presentation-styles'];
function entries(dir:string){
  return fs.readdirSync(dir).filter(name=>name!=='.DS_Store').sort();
}
function regular(root:string,relative:string) {
  let at=root;
  for(const part of relativePath(relative).split('/')){
    at=path.join(at,part);
    if(stat(at)?.isSymbolicLink())throw Error('不支持符号链接，请先核对来源。');
  }
  return at;
}
function inventory(root:string) {
  const files:string[]=[],dirs:string[]=[];
  let bytes=0;
  const digest=createHash('sha256');
  function add(relative:string) {
    if(relative===legacyCatalog+'-shm')return;
    const item=path.join(root,relative), meta=fs.lstatSync(item,{bigint:true});
    if (meta.isSymbolicLink() || (!meta.isFile()&&!meta.isDirectory())) throw Error('来源包含链接或特殊文件，请检查后再迁移。');
    digest.update(JSON.stringify([relative,String(meta.ino),String(meta.size),String(meta.mtimeNs),String(meta.ctimeNs)]));
    if(meta.isDirectory()) {
      dirs.push(relative);
      for (const name of entries(item))add(relative+'/'+name);
    } else {
      bytes+=Number(meta.size);
      files.push(relative);
    }
  }
  for(const name of [...contentTrees,...publicationSettings])if(stat(regular(root,name)))add(name);
  return {dirs,files,bytes,fingerprint:digest.digest('hex')};
}
function catalogRows<T>(db:DatabaseSync, table:'roots'|'topics') {
  return db.prepare('SELECT data FROM '+table+' ORDER BY ord').all().map(row=>JSON.parse(String(row.data)) as T);
}
function readCatalog(source:string) {
  const db=new DatabaseSync(regular(source,legacyCatalog),{readOnly:true});
  try {
    const topics=catalogRows<ResearchTopic>(db,'topics');
    const roots=catalogRows<CatalogSourceRoot>(db,'roots');
    const counts=db.prepare("SELECT count(*) n, sum(coalesce(json_extract(data,'$.missing'),0)) missing FROM resources").get()!;
    return {topics,roots,resources:Number(counts.n),missing:Number(counts.missing)};
  } finally {db.close();}
}
function ownersOf(topics:ResearchTopic[]) {
  const owners=new Map<string,string>();
  for(const topic of topics)for (const paper of topic.paperIds) {
    if (owners.has(paper)) throw Error('存在被多个项目关联的论文，请先指定唯一的主目录。');
    owners.set(projectId(paper),topic.id);
  }
  return owners;
}
function legacySource(source:string,item:CatalogSourceRoot) {
  const relative=path.relative(source,item.path).split(path.sep).join('/');
  if (!contains(source,item.path))return undefined;
  const [dir,first,second,third,...rest]=relative.split('/');
  if (rest.length)throw Error('存在无法自动映射的工作区内部来源。');
  if (dir==='workspace' && first==='research-notes' && noteSections.has(third))
    return {kind:'note' as const,topicId:second,section:noteSections.get(third)!};
  if (dir==='materials' && first && second==='文献分析' && third)
    return {kind:'material' as const,topicId:first,folder:third};
  if (dir==='materials' && first && second && !third) {
    if (second==='参考文献')return first==='library'?{kind:'library' as const}:{kind:'literature' as const,topicId:first};
    return {kind:'material' as const,topicId:first,folder:second};
  }
  throw Error('发现超出迁移范围的内部来源。');
}

export async function migrationPlan(input:string) {
  const source=fs.realpathSync(input);
  if(isPortable(source))throw Error('这个目录已使用项目布局。');
  if(!stat(regular(source,legacyCatalog))?.isFile()||!stat(regular(source,'papers'))?.isDirectory())throw Error('请指定含论文和现有 SQLite 科研索引的旧工作区。');
  const snapshot=inventory(source);
  const {topics,roots,resources,missing}=readCatalog(source);
  const ids=await paperIds(source), owners=ownersOf(topics);
  const standalone=ids.filter(id=>!owners.has(id));
  if([...owners.keys()].some(id=>!ids.includes(id)))throw Error('存在关联论文缺失，请先恢复或确认归属。');
  let targets=0;
  for(const id of ids) {
    const dir=await paperDirectory(source,id);
    const paper=JSON.parse(fs.readFileSync(path.join(dir,'project.json'),'utf8'));
    if(paper.id!==id||!Array.isArray(paper.targets))throw Error('论文标识或编译目标无效。');
    if(stat(path.join(dir,'.git'))?.isFile()||stat(path.join(dir,'.git/objects/info/alternates')))throw Error('论文使用外部 Git 仓库，须先独立保存。');
    for (const target of paper.targets) {
      if(!stat(regular(dir,target.main))?.isFile())throw Error('编译入口不存在。');
      targets++;
    }
  }
  const memberships=new Map<string,number>();
  for(const topic of topics)for(const id of new Set(topic.resourceIds))memberships.set(id,(memberships.get(id)??0)+1);
  const external=roots.filter(item=>!legacySource(source,item)).length;
  return {fingerprint:snapshot.fingerprint,files:snapshot.files.length,bytes:snapshot.bytes,topics:topics.length,
    papers:ids.length,targets,standalone,sharedResources:[...memberships.values()].filter(n=>n>1).length,
    sources:roots.length,external,resources,missing};
}

// The source is always read-only. Only an empty staging directory, created by
// this call, may be cleaned up. Publication is a rename to a new sibling.
export async function migrateWorkspace(input:string, destination:string, expectedFingerprint:string) {
  const source=fs.realpathSync(input);
  const dest=path.resolve(destination), parent=fs.realpathSync(path.dirname(dest));
  if (!sameFsPath(parent,path.dirname(dest)) || contains(source,dest) || contains(dest,source) || stat(dest))
    throw Error('请选择一个尚不存在的独立工作区路径，不能嵌套或覆盖已有目录。');
  const before=await migrationPlan(source);
  const snapshot=inventory(source);
  if (!expectedFingerprint || before.fingerprint!==expectedFingerprint || snapshot.fingerprint!==expectedFingerprint)
    throw Error('预览后来源已变化，请重新核对迁移清单。');
  const disk=fs.statfsSync(parent);
  if(disk.bavail*disk.bsize<snapshot.bytes+64*1024**2)throw Error('目标磁盘可用空间不足。');
  const stage=fs.mkdtempSync(path.join(parent,'.echopaper-migration-'));
  try {
    await prepareWorkspace(stage,{create:true});
    const home=internalRoot(stage);
    const previous=readCatalog(source);
    const topics=[...previous.topics];
    const now=new Date().toISOString();
    for(const id of before.standalone)topics.push({id:randomUUID(),title:id,description:'',paperIds:[id],resourceIds:[],presentationIds:[],archived:false,stage:'writing',revision:1,createdAt:now,updatedAt:now});
    const owners=ownersOf(topics);
    for (const topic of topics) await ensureTopicDirectory(stage,topic.id,topic.title);
    const projects=topicDirectories(stage);
    const dir=(id:string)=>{
      const project=projects.get(id);if (!project)throw Error('发现无法归属到科研项目的资料。');return project;
    };
    const decks=new Map<string,string>();
    for(const file of snapshot.files.filter(x=>/^workspace\/presentations\/[^/]+\/presentation\.json$/.test(x))) {
      const data=JSON.parse(fs.readFileSync(path.join(source,file),'utf8'));
      const owner=owners.get(data.paperId)||topics.find(t=>t.presentationIds.includes(data.id))?.id;
      if(owner)decks.set(file.split('/')[2],owner);
    }
    const analyses=new Set(previous.roots.map(item=>path.relative(source,item.path).split(path.sep).join('/')));
    function map(rel:string):string|undefined {
      const [top,a,b,c,...rest]=rel.split('/');
      if(top==='papers') {
        if(!a)return;
        if(!owners.has(a))throw Error('论文目录中存在未登记内容，已停止自动迁移。');
        return path.join(dir(owners.get(a)!),'写作',a,...rel.split('/').slice(2));
      }
      if(top==='materials'){
        if(!b)return;
        if(a==='library' && b==='参考文献')return path.join(stage,'共享文献',...rel.split('/').slice(3));
        if(b==='文献分析' && c && analyses.has([top,a,b,c].join('/')))return path.join(dir(a),'资料',c,...rest);
        const target=b==='参考文献'?['文献']:b==='文献分析'?['.echopaper','文献分析']:['资料',b];
        return path.join(dir(a),...target,...rel.split('/').slice(3));
      }
      if(top==='workspace'&&a==='research-notes'&&c&&noteSections.has(c))return path.join(dir(b),PORTABLE_NOTE_FOLDERS[noteSections.get(c)!],...rest);
      if(top==='workspace'&&a==='presentations'&&b&&decks.has(b))return path.join(dir(decks.get(b)!),'汇报',b,...rel.split('/').slice(3));
      return path.join(home,rel);
    }
    for(const name of snapshot.dirs){
      const to=map(name);if(to)fs.mkdirSync(to,{recursive:true,mode:0o700});
    }
    let verified=0;
    for(const name of snapshot.files) {
      if(name===legacyCatalog || name===legacyCatalog+'-wal' || publicationSettings.includes(name))continue;
      const from=path.join(source,name),to=map(name);
      if(!to || !contains(stage,to) || stat(to))throw Error('存在未映射文件或同名目标，已停止。');
      fs.mkdirSync(path.dirname(to),{recursive:true,mode:0o700});
      const original=fs.lstatSync(from);
      if(!original.isFile())throw Error('源文件已变化。');
      fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE);
      if(fileHash(to)!==fileHash(from))throw Error('文件内容核验失败。');
      fs.utimesSync(to,original.atimeMs/1000,original.mtimeMs/1000);
      verified++;
    }
    for(const name of publicationSettings)if(snapshot.files.includes(name)) {
      const cfg=JSON.parse(fs.readFileSync(path.join(source,name),'utf8'));
      const safe=name.endsWith('/ai-settings.json')?{defaultModel:cfg.defaultModel}:normalizeRegistry(cfg,undefined,{allowMissingCoordinator:true});
      fs.writeFileSync(path.join(home,name),JSON.stringify(safe,null,2)+'\n',{flag:'wx',mode:0o600});
    }
    const copy=path.join(home,legacyCatalog);
    const original=new DatabaseSync(path.join(source,legacyCatalog),{readOnly:true});
    try {await backup(original,copy);} finally {original.close();}
    const db=new DatabaseSync(copy);
    try {
      db.exec('BEGIN IMMEDIATE');
      for (const [ord,t] of topics.entries())if(ord>=previous.topics.length)
        db.prepare('INSERT INTO topics(id,ord,data) VALUES(?,?,?)').run(t.id,ord,JSON.stringify(t));
      for(const item of previous.roots) {
        const location=legacySource(source,item);
        const converted:CatalogSourceRoot={...item,location,path:'',...(!location?{status:'offline' as const}:{})};
        if(location && !stat(sourcePath(stage,converted))?.isDirectory())throw Error('未找到迁移后的资料来源。');
        db.prepare('UPDATE roots SET data=? WHERE id=?').run(JSON.stringify(converted),item.id);
      }
      db.exec('COMMIT; PRAGMA wal_checkpoint(TRUNCATE);');
      if(db.prepare('PRAGMA integrity_check').get()?.integrity_check!=='ok')throw Error('科研索引校验失败。');
    } finally {db.close();}
    if ((await paperIds(stage)).length!==before.papers || inventory(source).fingerprint!==expectedFingerprint)
      throw Error('源工作区有新改动或核对不一致，未切换。');
    if (stat(dest))throw Error('目标已存在，已停止迁移。');
    fs.renameSync(stage,dest);
    return {...before,verified,projectFolders:projects.size,projectPresentations:decks.size};
  } catch(error) {
    fs.rmSync(stage,{recursive:true,force:true});
    throw error;
  }
}
