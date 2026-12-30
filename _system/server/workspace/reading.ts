import {internalRoot} from '../layout.ts';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {FastifyInstance} from 'fastify';
import {assertNoSymlinks,HttpError} from '../security';
import {atomicWrite,hash,withLock} from '../storage';
import {workspaceMaintenance} from '../agents/maintenance';
import type {WorkspaceService} from './index';
import {validReadingLocation,validReadingResourceId,type ReadingDocument,type ReadingIndexItem,type ReadingSource} from '../../shared/reading';
type ReadingWorkspace=Pick<WorkspaceService,'resourceFile'>&Partial<Pick<WorkspaceService,'resourcesRef'>>;
export function registerReadingRoutes(app:FastifyInstance,root:string,workspace:ReadingWorkspace){
 const filename=async(id:string)=>{if(!validReadingResourceId(id))throw new HttpError(400,'资料ID无效');return assertNoSymlinks(internalRoot(root),`workspace/reading/${id}.json`,true);};
 async function read(id:string){const file=await filename(id);try{const raw=await fs.readFile(file,'utf8');return {document:JSON.parse(raw) as ReadingDocument,hash:hash(raw)};}catch(e:any){if(e.code!=='ENOENT')throw e;return {document:{version:1,resourceId:id,content:'',notes:[]} as ReadingDocument,hash:null};}}
 // The default list keeps the existing document contract. The notebook can request
 // a compact source index, while Home needs only counts for recent and open files.
 app.get<{Querystring:{recent?:string;include?:string;sources?:string;ids?:string}}>('/api/workspace/reading',async request=>{
  const recent=request.query.recent==='1',withSources=!recent&&request.query.sources==='1';
  const include=new Set(typeof request.query.include==='string'?request.query.include.split(',').slice(0,8):[]);
  let allowed:Set<string>|undefined;
  if(withSources&&request.query.ids!==undefined){
   const ids=typeof request.query.ids==='string'?request.query.ids.split(','):[];
   if(!ids.length||ids.length>2000||!ids.every(validReadingResourceId))throw new HttpError(400,'阅读资料范围无效。');
   allowed=new Set(ids);
  }
  let dir:string;
  try{dir=await assertNoSymlinks(internalRoot(root),'workspace/reading');}
  catch(e:any){if(e.statusCode===404||e.code==='ENOENT')return withSources?{documents:[],sources:[]}:{documents:[]};throw e;}
  const names=(await fs.readdir(dir)).filter(name=>name.endsWith('.json')&&validReadingResourceId(name.slice(0,-5))&&(!allowed||allowed.has(name.slice(0,-5)))).slice(0,2000);
  const candidates:{id:string;updatedAt:string}[]=[];
  let unreadable=false;
  for(let start=0;start<names.length;start+=24){
   const batch=await Promise.all(names.slice(start,start+24).map(async name=>{
    const stat=await fs.lstat(path.join(dir,name)).catch(error=>{
     if(error.code!=='ENOENT')unreadable=true;
     return null;
    });
    if(!stat?.isFile())return;
    if(stat.size>5*1024*1024){if(withSources)unreadable=true;return;}
    return {id:name.slice(0,-5),updatedAt:stat.mtime.toISOString()};
   }));
   for(const entry of batch)if(entry)candidates.push(entry);
  }
  candidates.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  const documents:ReadingIndexItem[]=[];
  async function load({id,updatedAt}:typeof candidates[number]){
   try{
    const document=JSON.parse(await fs.readFile(await filename(id),'utf8')) as ReadingDocument;
    if(document?.version!==1||!Array.isArray(document.notes)||(withSources&&(document.resourceId!==id||document.notes.some(n=>typeof n?.quote!=='string')))){unreadable=true;return;}
    if(document.content.trim()||document.notes.length)return {resourceId:document.resourceId,updatedAt,document};
   }catch{unreadable=true;}
  }
  if(recent){
   for(const candidate of candidates){
    if(documents.length>=4&&!include.has(candidate.id))continue;
    const item=await load(candidate);
    if(item)documents.push(item);
   }
  }else{
   // Bound open files and retain the stable timestamp order, even on slow disks.
   for(let start=0;start<candidates.length;start+=8){
    const batch=await Promise.all(candidates.slice(start,start+8).map(load));
    for(const item of batch)if(item)documents.push(item);
   }
  }
  if((recent||withSources)&&unreadable&&!documents.length)throw new HttpError(503,'阅读记录暂时无法读取。');
  if(recent)return {documents:documents.map(({resourceId,updatedAt,document})=>({resourceId,updatedAt,noteCount:document.notes.length,hasContent:!!document.content.trim()}))};
  if(!withSources)return {documents};
  // Never open a PDF or expose catalog text, paths or unrelated resources to render the list.
  const ids=new Set(documents.map(item=>item.resourceId));
  const sources:ReadingSource[]=[];
  for(const {id,name,title,hash,missing} of workspace.resourcesRef?.()??[]){
   if(ids.has(id))sources.push({id,name,title,hash,missing});
  }
  return {documents,sources,...(unreadable?{incomplete:true}:{})};
 });
 app.get<{Params:{id:string}}>('/api/workspace/resources/:id/reading',async req=>{const current=await read(req.params.id);if(current.hash===null)await workspace.resourceFile(req.params.id);return current;});
 app.put<{Params:{id:string};Body:{document:ReadingDocument;expectedHash:string|null}}>('/api/workspace/resources/:id/reading',{bodyLimit:2*1024*1024},async req=>{const id=req.params.id;return withLock(`reading:${root}:${id}`,async()=>{workspaceMaintenance(root).assertAvailable();const current=await read(id),b=req.body,d=b?.document;if(current.hash===null)await workspace.resourceFile(id);if(b?.expectedHash!==current.hash)throw new HttpError(409,'笔记已有其他修改，本地草稿已保留；请比较后保存。');if(!d||d.version!==1||d.resourceId!==id||typeof d.content!=='string'||d.content.length>200000||!Array.isArray(d.notes)||d.notes.length>1000||d.notes.some(n=>!n||['id','quote','translation','comment','sourceHash','sourcePath','createdAt'].some(k=>typeof (n as any)[k]!=='string')||!validReadingLocation(n)))throw new HttpError(400,'笔记格式无效');const raw=JSON.stringify(d);await atomicWrite(await filename(id),raw);return {document:d,hash:hash(raw)};});});
}
