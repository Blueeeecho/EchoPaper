import { internalRoot, isPortable, topicDirectories, topicDirectory } from '../layout.ts';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { PresentationDocument, PresentationFile, PresentationJob, PresentationSource, PresentationSummary } from '../../shared/presentation-types';
import { assertNoSymlinks, HttpError, projectId, registeredRoot } from '../security';
import { atomicWrite, hash, withLock } from '../storage';
import { expectedHash, outlineHash, parseDocument } from './schema';

export const now=()=>new Date().toISOString();
export function presentationStore(workspaceRoot:string){
 const projectBase=(directory:string)=>({root:workspaceRoot,relative:path.relative(workspaceRoot,path.join(directory,'汇报')).split(path.sep).join('/')});
 const sharedBase=()=>({root:internalRoot(workspaceRoot),relative:'workspace/presentations'});
 function fileMetadata(directory:string){
  return isPortable(workspaceRoot)?{storagePath:path.relative(workspaceRoot,path.join(directory,'presentation.json')).split(path.sep).join('/')}:{};
 }
 const locations=()=>[sharedBase(),...Array.from(topicDirectories(workspaceRoot).values(),projectBase)];
 async function root(id:string){
  projectId(id);
  const matches:string[]=[];
  for(const location of locations()){
   try{matches.push(await assertNoSymlinks(location.root,`${location.relative}/${id}`));}
   catch(error){if(!(error instanceof HttpError)||error.statusCode!==404)throw error;}
  }
  if(matches.length>1)throw new HttpError(409,'工作区内存在相同编号的汇报，请先核对副本。');
  if(!matches.length)throw new HttpError(404,'未找到这份汇报。');
  return matches[0];
 }
 async function createBase(input:Partial<PresentationDocument>){
  let topicId=input.topicId;
  if(!isPortable(workspaceRoot))return {location:sharedBase(),topicId};
  if(input.paperId){
   const paper=await registeredRoot(workspaceRoot,input.paperId);
   const parent=path.dirname(path.dirname(paper));
   topicId??=[...topicDirectories(workspaceRoot)].find(([,directory])=>directory===parent)?.[0];
  }
  if(!topicId)return {location:sharedBase(),topicId};
  projectId(topicId);
  return {location:projectBase(topicDirectory(workspaceRoot,topicId)),topicId};
 }
 async function read(id:string):Promise<PresentationFile>{const directory=await root(id),filename=await assertNoSymlinks(directory,'presentation.json');if((await fs.stat(filename)).size>12*1024*1024)throw new HttpError(413,'PPT 文档超过 12 MB。');const raw=await fs.readFile(filename,'utf8');let document: PresentationDocument;
  try { document = parseDocument(JSON.parse(raw)); }
  catch { throw new HttpError(409, '此汇报的文稿无法读取。请保留原 presentation.json 并检查备份。'); }
  if(document.id!==id)throw new HttpError(409,'文档编号与目录不符。');return{document,hash:hash(raw),...fileMetadata(directory)};}
 async function save(id:string,document:PresentationDocument,expected:unknown,options:{allowSources?:boolean;keepApproval?:boolean}={}):Promise<PresentationFile>{expectedHash(expected);return withLock(`presentation:${workspaceRoot}:${id}`,async()=>{const current=await read(id);if(current.hash!==expected)throw new HttpError(409,'PPT 已在其他窗口或外部修改，请重新载入比较；当前内容已保留。',{currentHash:current.hash});const next=parseDocument(document);if(next.id!==id||next.createdAt!==current.document.createdAt)throw new HttpError(400,'PPT 编号与创建时间不能修改。');if(isPortable(workspaceRoot)&&next.topicId!==current.document.topicId)throw new HttpError(400,'保存汇报时不能更改所属科研项目。');if(!options.allowSources&&JSON.stringify(next.sources)!==JSON.stringify(current.document.sources))throw new HttpError(400,'已冻结的材料不能在正文保存中修改，请通过材料接口添加。');next.updatedAt=now();if(!options.keepApproval&&outlineHash(next)!==outlineHash(current.document))delete next.approvedOutlineHash;const raw=JSON.stringify(next,null,2)+'\n';if(Buffer.byteLength(raw,'utf8')>12*1024*1024)throw new HttpError(413,'已选择材料与大纲总计超过 12 MB，请减少材料后保存；当前主稿已保留。');const directory=await root(id);await atomicWrite(await assertNoSymlinks(directory,'presentation.json'),raw);return{document:next,hash:hash(raw),...fileMetadata(directory)};});}
 async function create(input:Partial<PresentationDocument>, resourceIds:string[]=[], freezeResource?:(directory:string,resourceId:string)=>Promise<PresentationSource>):Promise<PresentationFile>{
  const {location,topicId}=await createBase(input);
  const id='ppt-'+randomUUID(),stamp=now(),document=parseDocument({schemaVersion:1,id,title:input.title,language:input.language??'zh',notesLanguage:input.notesLanguage??'zh',preserveExamples:input.preserveExamples??true,styleId:input.styleId??'hzau-clean',styleVersion:input.styleVersion??'1.0.0',presenter:'',advisor:'',durationMinutes:15,targetSlides:10,sources:[],slides:[],createdAt:stamp,updatedAt:stamp,...(topicId?{topicId}:{}),...(input.paperId?{paperId:input.paperId}:{})});
  const base=await assertNoSymlinks(location.root,location.relative,true);
  await fs.mkdir(base,{recursive:true});
  await assertNoSymlinks(location.root,location.relative);
  const temporary=await fs.mkdtemp(path.join(base,'.creating-'));
  try{
   let sourceBytes=0;
   for(const [index,resourceId] of resourceIds.entries()){
    if(!freezeResource)throw new HttpError(400,'当前未连接资料库。');
    let source:PresentationSource;
    try{source=await freezeResource(temporary,resourceId);}
    catch(error){if(error instanceof HttpError)throw new HttpError(error.statusCode,`第 ${index+1} 篇材料无法接入：${error.message}`,error.extra,error.expose);throw error;}
    sourceBytes+=Buffer.byteLength(JSON.stringify(source));
    if(sourceBytes>12*1024*1024)throw new HttpError(413,'所选文献总计超过 12 MB，请减少材料后创建。');
    document.sources.push(source);
   }
   const raw=JSON.stringify(parseDocument(document),null,2)+'\n';
   if(Buffer.byteLength(raw)>12*1024*1024)throw new HttpError(413,'所选文献总计超过 12 MB，请减少材料后创建。');
   await fs.writeFile(path.join(temporary,'presentation.json'),raw,{flag:'wx'});
   await fs.rename(temporary,path.join(base,id));
   return {document,hash:hash(raw),...fileMetadata(path.join(base,id))};
  }catch(error){await fs.rm(temporary,{recursive:true,force:true});throw error;}
 }
 async function jobs(id: string, onSkipped?: (error: unknown) => void): Promise<PresentationJob[]> {
  const directory = await assertNoSymlinks(await root(id), 'jobs', true);
  const files = await fs.readdir(directory).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  const values: PresentationJob[] = [];
  for (const name of files.filter(name => /^[A-Za-z0-9._-]+\.json$/.test(name))) {
    try { values.push(await job(id, name.slice(0, -5))); }
    catch (error) { if (!onSkipped) throw error; onSkipped(error); }
  }
  return values.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
 }
 async function job(id: string, jobId: string): Promise<PresentationJob> {
  projectId(jobId);
  const file = await assertNoSymlinks(await root(id), `jobs/${jobId}.json`);
  const raw = await fs.readFile(file, 'utf8');
  let value: PresentationJob;
  try { value = JSON.parse(raw); }
  catch { throw new HttpError(409, '汇报任务记录无法读取，请保留原文件。'); }
  if (value?.presentationId !== id || value.id !== jobId || typeof value.createdAt !== 'string') {
    throw new HttpError(409, '汇报任务记录无效，请保留原文件。');
  }
  return value;
 }
 async function writeJob(value:PresentationJob){const filename=await assertNoSymlinks(await root(value.presentationId),`jobs/${projectId(value.id)}.json`,true);await atomicWrite(filename,JSON.stringify(value,null,2)+'\n');}
 async function ids(){
  const result=new Set<string>();
  for(const location of locations()){
   const directory=await assertNoSymlinks(location.root,location.relative,true);
   const files=await fs.readdir(directory,{withFileTypes:true}).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
   for(const file of files)if(file.isDirectory()&&!file.name.startsWith('.'))result.add(file.name);
  }
  return [...result];
 }
 async function list(onSkipped: (id: string, error: unknown) => void): Promise<PresentationSummary[]> {
  const values: PresentationSummary[] = [];
  for (const id of await ids()) {
    try {
      const {document: d} = await read(id);
      const [latestJob] = await jobs(d.id, error => onSkipped(d.id, error));
      values.push({id:d.id,title:d.title,language:d.language,styleId:d.styleId,styleVersion:d.styleVersion,slideCount:d.slides.length,updatedAt:d.updatedAt,...(latestJob?{latestJob}:{}),...(d.paperId?{paperId:d.paperId}:{}),...(d.topicId?{topicId:d.topicId}:{})});
    } catch (error) { onSkipped(id, error); }
  }
  return values.sort((a,b) => b.updatedAt.localeCompare(a.updatedAt));
 }
 return{root,read,save,create,jobs,job,writeJob,list,ids};
}
