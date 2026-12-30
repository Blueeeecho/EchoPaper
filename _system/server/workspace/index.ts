import {ensureTopicDirectory,internalRoot,isPortable} from '../layout.ts';
import {registerResearchEntryRoutes} from './research-entries.ts';
import {registerResearchNoteRoutes} from './research-notes.ts';
import {readTopicNotebook} from './topic-notebook';
import {createReadingSearch} from './reading-search';
import {createPaperMetadataService} from './paper-metadata';
import {layoutStore} from './document-layout';
import {MAX_INDEXED_PDF_BYTES,pdfTitle,pdfTitleFromFile} from './pdf-title';
import {isResourceGroup,resourceGroup} from '../../shared/resource-kind';
import {previousTaskIndex,safeWorkId} from '../../shared/research-targets.ts';
import {resolveWorkTarget,workTargetOptions,resolvedTargetPath} from './research-targets.ts';
import {progressNextSteps,validResearchDay} from '../../shared/research-calendar.ts';
import {compareResourceNames,uniquePaperResources} from '../../shared/resource-order.ts';
import fs from 'node:fs/promises';
import {
  arxivId,
  downloadLiterature,
  downloadPaperPdf,
  extractIdentifiersFromPdfText,
  lookupArxivById,
  paperToBibliography,
  parseBatchInputs,
  resolveLiteratureInput,
  searchMultiSource,
} from './literature.ts';
import {
  enrichResourceBibliography,
  existingCitekeys,
  findCompoundDuplicate,
  mergeBibliography,
  sanitizeBibPatch,
} from './bib-enrich.ts';
import type { BatchImportItemResult, LiteratureSearchPaper, LiteratureSource, PaperBibliography } from '../../shared/literature-types.ts';
import {constants,existsSync} from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import type {FastifyInstance} from 'fastify';
import type {FileOperationInput,ResearchTopic,Resource,SourceRoot,WorkspaceOverview,ResourcePage,PdfImportTarget,PdfImportResult} from '../../shared/workspace-types.ts';
import {RESEARCH_STAGES,type ResearchStage} from '../../shared/workspace-types.ts';
import type {TopicIdea} from '../../shared/topic-notebook.ts';
import {workspaceMaintenance} from '../agents/maintenance.ts';
import {watchDirectoryTree,type TreeWatcher} from '../fs-watch.ts';
import {HttpError,assertNoSymlinks,registeredRoot} from '../security.ts';
import {withLock} from '../storage.ts';
import {presentationStore} from '../presentations/store.ts';
import {openCatalog,type IndexedResource} from './catalog.ts';
import {parseTimelineConferences} from './conference-timeline.ts';
import {createTimelineSourceService} from './timeline-sources.ts';
import {createFileOperations,publicOperation,trashedResourceIds} from './operations.ts';
import {bindSourcePath,canonicalRoot,contains,fastFileSnapshot,fileError,overlaps,resourcePath,rootFile,sameFsPath,snapshot,sourcePath,topicRelative,type CatalogSourceRoot,type ManagedSourceLocation,type Tree} from './paths.ts';
import {openSourceBindings} from './source-bindings.ts';

const textExtensions=new Set(['.txt','.md','.markdown','.tex','.bib','.csv','.tsv','.json','.yaml','.yml','.xml','.html','.htm','.css','.js','.ts','.log','.rst']);
const previewTypes:Record<string,string>={'.pdf':'application/pdf','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp','.avif':'image/avif','.txt':'text/plain; charset=utf-8','.md':'text/plain; charset=utf-8','.tex':'text/plain; charset=utf-8','.bib':'text/plain; charset=utf-8','.csv':'text/plain; charset=utf-8','.tsv':'text/plain; charset=utf-8','.json':'text/plain; charset=utf-8'};
const clone=<T>(value:T):T=>structuredClone(value);
export function publicResource(item:IndexedResource):Resource{const{text,...resource}=item;return clone(resource);}
function bodyObject(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))throw new HttpError(400,'请求正文必须是对象。');return value as Record<string,unknown>;}
function stringValue(value:unknown,label:string,max:number,required=false){if(typeof value!=='string'||value.length>max||(required&&!value.trim()))throw new HttpError(400,`${label}无效。`);return value.trim();}
function revision(expected:unknown,current:number){if(!Number.isSafeInteger(expected)||expected!==current)throw new HttpError(409,'此记录已变化，请重新载入并比较后保存。');}
function progressDateFields(input:Record<string,unknown>,original?:{day?:string;kind?:'progress'|'task'}){
 const day=input.day===undefined?original?.day:input.day,kind=input.kind===undefined?original?.kind:input.kind;
 if(day!==undefined&&!validResearchDay(day))throw new HttpError(400,'请选择有效的工作日期。');
 if(kind!==undefined&&kind!=='progress'&&kind!=='task')throw new HttpError(400,'记录类型无效。');
 return {...(day?{day:day as string}:{}),...(kind?{kind:kind as 'progress'|'task'}:{})};
}
async function extractedText(filename:string,bytes:Buffer):Promise<string|undefined>{
  if(path.extname(filename).toLowerCase()!=='.pdf')return bytes.includes(0)?undefined:bytes.toString('utf8');
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs'),fonts=path.join(path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')),'standard_fonts')+path.sep;
  const loading=getDocument({data:new Uint8Array(bytes),disableFontFace:true,useSystemFonts:false,standardFontDataUrl:fonts,verbosity:0});
  try{
    const pdf=await loading.promise;
    let content='';
    for(let p=1;p<=Math.min(pdf.numPages,200)&&content.length<2*1024*1024;p++){
      const page=await pdf.getPage(p);
      try{
        const text=await page.getTextContent();
        content+=text.items.map(item=>'str'in item?item.str:'').join(' ')+'\n';
      }finally{page.cleanup();}
    }
    return content.slice(0,2*1024*1024);
  }finally{await loading.destroy();}
}

function indexTextSupported(filename:string,size:number){
  const ext=path.extname(filename).toLowerCase();
  return ext==='.pdf'?size<=MAX_INDEXED_PDF_BYTES:textExtensions.has(ext)&&size<=2*1024*1024;
}

async function withStableIndexedFile<T>(filename:string,hash:string,read:()=>Promise<T>):Promise<T>{
  const check=async()=>{
    const current=await fastFileSnapshot(filename);
    if(current.kind!=='file'||current.hash!==hash)throw new HttpError(409,'读取期间原始文件发生变化，请重新读取后比较。');
  };
  await check();
  try{return await read();}finally{await check();}
}

async function readIndexedBytes(filename:string,size:number,hash:string):Promise<Buffer>{
  const handle=await fs.open(filename,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    // Only the indexed byte count is read, so a concurrently growing file cannot inflate the buffer.
    const bytes=Buffer.alloc(size);
    let offset=0;
    while(offset<bytes.length){
      const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);
      if(!bytesRead)break;
      offset+=bytesRead;
    }
    if(offset!==bytes.length||createHash('sha256').update(bytes).digest('hex')!==hash)throw new HttpError(409,'读取期间原始文件发生变化，请重新读取后比较。');
    return bytes;
  }finally{await handle.close();}
}

async function extractIndexFields(filename:string,tree:{size:number;hash:string},options:{text:boolean;title:boolean}){
  const isPdf=/\.pdf$/i.test(filename),text=options.text&&indexTextSupported(filename,tree.size),title=options.title&&isPdf;
  if(!text&&!title)return {};
  return withStableIndexedFile(filename,tree.hash,async()=>{
    const bytes=(text||title&&tree.size<=MAX_INDEXED_PDF_BYTES)?await readIndexedBytes(filename,tree.size,tree.hash):undefined;
    return {
      ...(text&&bytes?{text:await extractedText(filename,bytes).catch(()=>undefined)}:{}),
      ...(title?{title:bytes?await pdfTitle(bytes):await pdfTitleFromFile(filename)}:{}),
    };
  });
}

export interface WorkspaceService {
  close():Promise<void>;
  busy():boolean;
  checkpoint():Promise<void>;
  resourceFile(id:string):Promise<{filename:string;resource:Resource;hash:string}>;
  overview():Promise<WorkspaceOverview>;
  hasTopic(id:string):boolean;
  topics():ResearchTopic[];
  paperTopics():Pick<ResearchTopic,'id'|'title'|'paperIds'|'archived'>[];
  createTopic(input:{title:string}):Promise<ResearchTopic>;
  linkCreatedPaper(paperId:string,topicId:string):Promise<ResearchTopic>;
  linkCreatedPresentation(presentationId:string,topicId:string):Promise<ResearchTopic>;
  getResource(id:string):Resource|undefined;
  markResourcesCited(ids:readonly string[]):Promise<void>;
  resources():Resource[];
  resourcesRef():readonly Resource[];
  onResourcesChanged(listener:()=>void):()=>void;
  onEvent?:(event:any)=>void;
  readingText:ReturnType<typeof createReadingSearch>['readText'];
}
export async function registerWorkspaceRoutes(app:FastifyInstance,workspaceRoot:string,options:{watch?:boolean;onEvent?:(event:any)=>void;sourceBindingsDirectory?:string}={}):Promise<WorkspaceService>{
  const sourceBindings=await openSourceBindings(workspaceRoot,options.sourceBindingsDirectory);
  const catalog=await openCatalog(workspaceRoot),state=catalog.state,maintenance=workspaceMaintenance(workspaceRoot),lock=`workspace-catalog:${path.resolve(workspaceRoot)}`;
  if(sourceBindings)for(const item of state.roots){
    item.path='';
    if(!item.location)bindSourcePath(item,sourceBindings.get(item.id));
  }
  const paperMeta=createPaperMetadataService(workspaceRoot);
  const readingSearch=createReadingSearch(workspaceRoot,{getText:catalog.getPersistedText,getMeta:item=>paperMeta.computeMeta(item)});
  const readingCache=layoutStore(workspaceRoot);
  const presentations=presentationStore(workspaceRoot);
  const timelineSources=createTimelineSourceService(workspaceRoot);
  let active=0,closing=false,closed:Promise<void>|undefined;
  const scans=new Map<string,Promise<void>>(),rescan=new Set<string>(),scanProgress=new Map<string,number>(),watchers=new Map<string,{directory:string;watcher:TreeWatcher}>();
  const resourceListeners=new Set<()=>void>();
  const notifyResources=()=>{for(const listener of resourceListeners)try{listener();}catch{}};
  const notebookSummaryCache=new Map<string,{stamp:string;summary:{latestIdea:TopicIdea|null;openCount:number;openIdeaCount:number;keyRefCount:number}}>();
  async function topicNotebookSummary(topicId:string){
    if(!/^[a-zA-Z0-9_-]{1,100}$/.test(topicId))return undefined;
    try{
      const filename=await assertNoSymlinks(internalRoot(workspaceRoot),`workspace/topic-notebooks/${topicId}.json`,true);
      const stat=await fs.stat(filename).catch(error=>{if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;});
      const stamp=stat?`${stat.mtimeMs}:${stat.size}`:'missing';
      const cached=notebookSummaryCache.get(topicId);
      if(cached&&cached.stamp===stamp)return cached.summary;
      const {notebook}=await readTopicNotebook(workspaceRoot,topicId);
      const openCount=notebook.ideas.filter(idea=>(idea.kind==='question'||idea.kind==='hypothesis'||idea.kind==='todo')&&!idea.done).length;
      const summary={
        latestIdea:notebook.ideas[0]??null,
        openCount,
        openIdeaCount:openCount,
        keyRefCount:notebook.keyRefs.length,
      };
      notebookSummaryCache.set(topicId,{stamp,summary});
      if(notebookSummaryCache.size>500)notebookSummaryCache.delete(notebookSummaryCache.keys().next().value!);
      return summary;
    }catch{return undefined;}
  }
  async function mutate<T>(work:()=>Promise<T>,acceptedScan=false):Promise<T>{active++;try{return await withLock(lock,async()=>{maintenance.assertAvailable();if(closing&&!acceptedScan)throw new HttpError(503,'工作区目录服务正在停止。');return work();});}finally{active--;}}
  const operations=createFileOperations(workspaceRoot,state,()=>catalog.save());await operations.recover();
  const root=(id:string)=>{const item=state.roots.find(r=>r.id===id);if(!item)throw new HttpError(404,'来源目录不存在。');return item;};
  const resource=(id:string)=>{const item=state.resources.find(r=>r.id===id);if(!item)throw new HttpError(404,'资源不存在。');return item;};
  function resolvedSourcePath(item:CatalogSourceRoot){
    try{return sourcePath(workspaceRoot,item);}catch{return undefined;}
  }
  function publicRoot(source:CatalogSourceRoot):SourceRoot{
    const {location,...item}=source;
    const directory=resolvedSourcePath(source);
    const error=location?'科研项目目录暂不可用，已保留来源编号和索引。':'请在此设备上重新定位外部来源，原索引和关联仍保留。';
    const needsRelink=!!sourceBindings&&!location&&(!directory||!existsSync(directory)||item.status==='offline');
    return {...item,path:directory??'',...(!directory||needsRelink?{status:'offline',error}:{}),...(needsRelink?{needsRelink}:{}),scannedFiles:item.status==='scanning'?scanProgress.get(item.id)??item.scannedFiles:item.scannedFiles};
  }
  async function scanRoot(item:CatalogSourceRoot){
    for(let pass=0;pass<6;pass++){
      const {baseline,titles,directory}=await mutate(async()=>{
        rescan.delete(item.id);
        scanProgress.set(item.id,0);
        const baseline=new Map<string,IndexedResource>(),titles=new Map<string,string>();
        for(const entry of state.resources){
          if(entry.rootId===item.id)baseline.set(entry.id,{...entry});
          if(entry.hash&&entry.title&&!titles.has(entry.hash))titles.set(entry.hash,entry.title);
        }
        return {baseline,titles,directory:resolvedSourcePath(item)};
      },true);
      let count=0;
      const found=new Map<string,IndexedResource>(),existing=new Map<string,IndexedResource>();
      for(const entry of baseline.values()){
        const previous=existing.get(entry.path);
        if(!previous||previous.missing&&!entry.missing)existing.set(entry.path,entry);
      }
      async function walk(relative:string):Promise<Tree>{
        maintenance.assertAvailable();if(count>=100000)throw new HttpError(413,'来源超过 10 万个文件和目录，请连接更小的目录。');
        const filename=await rootFile(workspaceRoot,item,relative),stat=await fs.lstat(filename);let tree:Tree;
        const old=relative?existing.get(relative):undefined;
        if(stat.isDirectory()){
          const children=new Map<string,Tree>();for(const entry of (await fs.readdir(filename,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){if(entry.name.startsWith('.')||entry.isSymbolicLink()||(!entry.isDirectory()&&!entry.isFile()))continue;try{children.set(entry.name,await walk(relative?relative+'/'+entry.name:entry.name));}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT'||(error as HttpError).statusCode===404)continue;throw error;}}
          const digest=createHash('sha256');let size=0;for(const[name,child]of [...children].sort(([a],[b])=>a<b?-1:a>b?1:0)){digest.update(JSON.stringify([name,child.kind,child.hash]));size+=child.size;}tree={kind:'directory',children,hash:digest.digest('hex'),size,modifiedAt:stat.mtime.toISOString(),mode:stat.mode&0o777};
        }else tree=await fastFileSnapshot(filename);
        if(relative){count++;const record:IndexedResource={id:old?.id||randomUUID(),rootId:item.id,path:relative,name:path.posix.basename(relative),kind:tree.kind,size:tree.size,modifiedAt:tree.modifiedAt,tags:old?.tags||[],...(old?.title&&old.hash===tree.hash?{title:old.title}:{}),...(old?.bib&&old.hash===tree.hash?{bib:clone(old.bib)}:{}),...(old?.snippet&&old.hash===tree.hash?{snippet:old.snippet}:{}),missing:false,revision:old?.revision||1,hash:tree.hash};if(old&&(old.hash!==record.hash||old.missing||old.kind!==record.kind||old.modifiedAt!==record.modifiedAt))record.revision++;
          if(tree.kind==='file'){
            const contentChanged=!old||old.hash!==record.hash;
            const knownTitle=record.title||(record.hash?titles.get(record.hash):undefined);
            const fields=await extractIndexFields(filename,tree,{text:contentChanged,title:!knownTitle});
            if(contentChanged){
              record.text=fields.text;
              record.snippet=fields.text?.replace(/\s+/g,' ').slice(0,240);
            }
            if(/\.pdf$/i.test(record.name))record.title=knownTitle||fields.title;
          }
          if(old&&record.title!==old.title&&record.revision===old.revision)record.revision++;found.set(record.id,record);
          if(count%100===0)scanProgress.set(item.id,count);}
        return tree;
      }
      let failure:Error|undefined;
      try{await walk('');}catch(error){if(error instanceof HttpError&&error.statusCode===409&&pass<5)continue;failure=error as Error;}
      const published=await mutate(async()=>{
        const current=state.resources.filter(entry=>entry.rootId===item.id);
        // A concurrent edit or watcher event invalidates this snapshot before publication.
        if(rescan.has(item.id)||directory!==resolvedSourcePath(item)||current.length!==baseline.size||current.some(entry=>{
          const old=baseline.get(entry.id);
          return !old||old.revision!==entry.revision;
        }))return false;
        const previous=state.resources;
        if(failure){
          const code=(failure as NodeJS.ErrnoException).code;
          item.status=(failure as HttpError).statusCode===503||code==='ENOENT'||code==='ENOTDIR'?'offline':'error';
          item.error=failure.message;
        }else{
          state.resources=previous.map(entry=>{
            if(entry.rootId!==item.id)return entry;
            const scanned=found.get(entry.id);
            if(scanned){found.delete(entry.id);return scanned;}
            return entry.missing?entry:{...entry,missing:true,revision:entry.revision+1};
          });
          for(const entry of found.values())state.resources.push(entry);
          item.status='ready';
          item.indexedAt=new Date().toISOString();
          delete item.error;
        }
        item.scannedFiles=count;
        item.revision++;
        try{await catalog.save();}catch(error){state.resources=previous;throw error;}
        return true;
      },true);
      if(published){notifyResources();return;}
    }
    rescan.add(item.id);
  }
  async function requestScan(id:string,changedWhileScanning=false){return mutate(async()=>{
    const item=root(id);
    watch(item);
    if(scans.has(id)){if(changedWhileScanning)rescan.add(id);return publicRoot(item);}
    item.status='scanning';item.scannedFiles=0;item.revision++;delete item.error;
    await catalog.save();
    const job=withLock(`${lock}:scan`,()=>scanRoot(item)).catch(error=>{
      if(!closing){item.status='error';item.error=(error as Error).message;}
    }).finally(()=>{
      scans.delete(id);
      scanProgress.delete(id);
      if(rescan.delete(id)&&!closing)void requestScan(id,true).catch(()=>{});
    });
    scans.set(id,job);
    return publicRoot(item);
  });}
  function watch(item:CatalogSourceRoot){
    if(options.watch===false||closing)return;
    const directory=resolvedSourcePath(item),existing=watchers.get(item.id);
    if(existing&&directory===existing.directory)return;
    if(existing){watchers.delete(item.id);void existing.watcher.close();}
    if(!directory)return;
    const watcher=watchDirectoryTree(directory,{
      debounceMs:250,
      ignore:relative=>relative.split('/').some(part=>part.startsWith('.')),
      onChange:()=>{if(!closing)void requestScan(item.id,true).catch(()=>{});},
      onError:()=>{if(!closing)void requestScan(item.id,true).catch(()=>{});},
    });
    watchers.set(item.id,{directory,watcher});
  }
  async function associationIds(value:unknown,kind:'paperIds'|'presentationIds'|'resourceIds'){
    if(!Array.isArray(value)||value.length>5000||value.some(v=>typeof v!=='string'||!v||v.length>200))throw new HttpError(400,'主题关联列表无效。');const ids=[...new Set(value as string[])];
    for(const id of ids){if(kind==='resourceIds'){if(!state.resources.some(r=>r.id===id))throw new HttpError(400,`资源关联不存在：${id}`);}
      else{
        if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(id))throw new HttpError(400,'关联编号无效。');
        try{
          if(kind==='paperIds')await registeredRoot(workspaceRoot,id);
          else await assertNoSymlinks(await presentations.root(id),'presentation.json');
        }catch{throw new HttpError(400,`关联项目不存在：${id}`);}
      }
    }
    return ids;
  }
  async function topicFields(input:Record<string,unknown>,old?:ResearchTopic){
    const title=input.title===undefined&&old?old.title:stringValue(input.title,'主题标题',200,true),description=input.description===undefined?old?.description||'':stringValue(input.description,'主题说明',10000);
    const associations={} as Pick<ResearchTopic,'paperIds'|'presentationIds'|'resourceIds'>;for(const key of ['paperIds','presentationIds','resourceIds']as const)associations[key]=input[key]===undefined?old?.[key]||[]:await associationIds(input[key],key);
    const research:Pick<ResearchTopic,'stage'|'experimentPlan'|'resultSummary'|'researchBasis'>={};
    if(input.stage!==undefined){if(typeof input.stage!=='string'||!Object.hasOwn(RESEARCH_STAGES,input.stage))throw new HttpError(400,'研究阶段无效。');research.stage=input.stage as ResearchStage;}
    for(const key of ['experimentPlan','resultSummary','researchBasis'] as const)if(input[key]!==undefined)research[key]=stringValue(input[key],key==='experimentPlan'?'实验记录':key==='researchBasis'?'研究依据':'结果整理',100000);
    if(input.archived!==undefined&&typeof input.archived!=='boolean')throw new HttpError(400,'归档状态无效。');return{title,description,...associations,...research,archived:input.archived===undefined?old?.archived||false:input.archived as boolean};
  }
  function createTopic(input:Record<string,unknown>):Promise<ResearchTopic>{
    return mutate(async()=>{
      const now=new Date().toISOString();
      const topic:ResearchTopic={id:randomUUID(),...await topicFields(input),revision:1,createdAt:now,updatedAt:now};
      if(isPortable(workspaceRoot))await ensureTopicDirectory(workspaceRoot,topic.id,topic.title);
      state.topics.push(topic);
      try{await catalog.save();}catch(error){state.topics.pop();throw error;}
      return clone(topic);
    });
  }
  function linkTopicItem(key:'paperIds'|'presentationIds',itemId:string,topicId:string):Promise<ResearchTopic>{
    return mutate(async()=>{
      const topic=state.topics.find(item=>item.id===topicId);
      if(!topic)throw new HttpError(404,'研究主题不存在。');
      await associationIds([itemId],key);
      if(topic[key].includes(itemId))return clone(topic);
      const previous={[key]:topic[key],revision:topic.revision,updatedAt:topic.updatedAt};
      Object.assign(topic,{[key]:[...topic[key],itemId],revision:topic.revision+1,updatedAt:new Date().toISOString()});
      try{await catalog.save();}catch(error){Object.assign(topic,previous);throw error;}
      return clone(topic);
    });
  }
  async function resourceFile(id:string){
    maintenance.assertAvailable();
    const initial=resource(id);
    if(initial.missing)throw new HttpError(404,'资源原位置已不存在，索引和关联仍保留。');
    const source=root(initial.rootId);
    const filename=await rootFile(workspaceRoot,source,initial.path);
    watch(source);
    const actual=initial.kind==='file'?await fastFileSnapshot(filename):await snapshot(filename);
    if(initial.hash===actual.hash&&initial.modifiedAt===actual.modifiedAt&&initial.size===actual.size){
      return {filename,resource:publicResource(initial),hash:actual.hash};
    }
    return mutate(async()=>{
      const item=resource(id);
      if(item.missing)throw new HttpError(404,'资源原位置已不存在，索引和关联仍保留。');
      const checkedFilename=await rootFile(workspaceRoot,root(item.rootId),item.path);
      const checked=item.kind==='file'?await fastFileSnapshot(checkedFilename):await snapshot(checkedFilename);
      if(item.hash!==checked.hash||item.modifiedAt!==checked.modifiedAt||item.size!==checked.size){
        const contentChanged=item.hash!==checked.hash;
        const fields=contentChanged&&checked.kind==='file'?await extractIndexFields(checkedFilename,checked,{text:true,title:true}):undefined;
        Object.assign(item,{hash:checked.hash,size:checked.size,modifiedAt:checked.modifiedAt,revision:item.revision+1});
        if(fields){
          if(/\.pdf$/i.test(item.name))item.title=fields.title;
          item.text=fields.text;
          item.snippet=fields.text?.replace(/\s+/g,' ').slice(0,240);
        }
        await catalog.save();
        notifyResources();
      }
      return {filename:checkedFilename,resource:publicResource(item),hash:checked.hash};
    });
  }
  async function overview(includeResources=true):Promise<WorkspaceOverview>{
    const topics=await Promise.all(state.topics.map(async topic=>{
      const cloned=clone(topic);
      const summary=await topicNotebookSummary(topic.id);
      return summary?Object.assign(cloned,summary):cloned;
    }));
    // Home and calendar don't display the resource list. Skip the sort and per-PDF probes.
    let resources:Resource[]=[];
    if(includeResources){
      const trashed=trashedResourceIds(state);
      const recent=state.resources.filter(item=>!item.missing||!trashed.has(item.id)).sort((a,b)=>Number(b.kind==='file'&&!b.missing)-Number(a.kind==='file'&&!a.missing)||b.modifiedAt.localeCompare(a.modifiedAt)).slice(0,200).map(publicResource);
      resources=await paperMeta.enrich(recent,state.resources);
    }
    return{topics,roots:state.roots.map(publicRoot),resources,operations:state.operations.slice(-50).reverse().map(publicOperation),externalOriginalsIncludedInBackup:false};
  }
  const service:WorkspaceService={overview,resourceFile,readingText:readingSearch.readText,topics:()=>clone(state.topics),
    hasTopic:id=>state.topics.some(topic=>topic.id===id),
    paperTopics:()=>state.topics.filter(t=>!t.archived).map(({id,title,paperIds,archived})=>({id,title,paperIds:[...paperIds],archived})),
    createTopic,linkCreatedPaper:(id,topicId)=>linkTopicItem('paperIds',id,topicId),linkCreatedPresentation:(id,topicId)=>linkTopicItem('presentationIds',id,topicId),getResource:id=>{const item=state.resources.find(r=>r.id===id);return item?publicResource(item):undefined;},async markResourcesCited(ids){if(!ids.length)return;await mutate(async()=>{let changed=false;for(const id of ids){const item=state.resources.find(r=>r.id===id);if(!item||item.bib?.readingStatus==='cited')continue;item.bib={...(item.bib??{}),readingStatus:'cited'};item.revision++;changed=true;}if(changed){await catalog.save();notifyResources();}});},resources:()=>state.resources.map(publicResource),resourcesRef:()=>state.resources,onResourcesChanged:listener=>{resourceListeners.add(listener);return()=>resourceListeners.delete(listener);},onEvent:options.onEvent,busy:()=>active>0||scans.size>0,async checkpoint(){await Promise.all([...scans.values()]);await withLock(lock,async()=>{await catalog.save();catalog.checkpoint();});},async close(){
    if(closed)return closed;
    closing=true;
    closed=(async()=>{
      paperMeta.close();
      await Promise.all([...watchers.values()].map(({watcher})=>watcher.close()));
      watchers.clear();
      // Let a request already persisting a scan publish its job before draining.
      await withLock(lock,async()=>{});
      await Promise.allSettled([...scans.values()]);
      await withLock(lock,async()=>{await catalog.save();catalog.close();});
    })();
    return closed;
  }};
  registerResearchEntryRoutes(app,{root:workspaceRoot,state,mutate,save:()=>catalog.save()});
  registerResearchNoteRoutes(app,{root:workspaceRoot,state,mutate,save:()=>catalog.save(),watch,operations});
  app.get<{Querystring:{resources?:string}}>('/api/workspace/overview',request=>overview(request.query.resources!=='0'));
  app.get('/api/workspace/conference-timeline',()=>clone(state.conferenceTimeline));
  app.post('/api/workspace/conference-timeline/resolve',async request=>{
    const input=bodyObject(request.body),conferenceId=stringValue(input.conferenceId,'会议编号',200,true),roundId=input.roundId===undefined?undefined:stringValue(input.roundId,'会议轮次',250,true);
    if(input.refresh!==undefined&&typeof input.refresh!=='boolean')throw new HttpError(400,'刷新选项无效。');
    return timelineSources.resolve({conferenceId,roundId,refresh:input.refresh as boolean|undefined});
  });
  app.put('/api/workspace/conference-timeline',async request=>mutate(async()=>{
    const input=bodyObject(request.body);revision(input.expectedRevision,state.conferenceTimeline.revision);
    const next={revision:state.conferenceTimeline.revision+1,conferences:parseTimelineConferences(input.conferences)},previous=state.conferenceTimeline;
    state.conferenceTimeline=next;try{await catalog.save();}catch(error){state.conferenceTimeline=previous;throw error;}
    return clone(next);
  }));
  app.get('/api/workspace/topics',async()=>({topics:clone(state.topics)}));
  async function importPdf(target:PdfImportTarget,filename:string,bytes:Buffer,keepBoth=false,meta?:{bib?:PaperBibliography;title?:string}):Promise<PdfImportResult>{return mutate(async()=>{
    const topic=target.topicId?state.topics.find(t=>t.id===target.topicId):undefined;
    if(target.topicId&&!topic)throw new HttpError(404,'课题不存在。');
    if(topic){revision(target.expectedRevision,topic.revision);if(topic.archived)throw new HttpError(409,'该课题已归档，请恢复课题后导入。');}
    const selectedRoot=target.rootId?root(target.rootId):undefined;
    const location:ManagedSourceLocation|undefined=isPortable(workspaceRoot)
      ?topic?{kind:'literature',topicId:topic.id}:{kind:'library'}
      :undefined;
    const archivePath=location
      ?topic?topicRelative(workspaceRoot,topic.id,'文献'):'共享文献'
      :`materials/${topic?.id ?? 'library'}/参考文献`;
    const directory=path.join(workspaceRoot,archivePath);
    let folder='';
    if(selectedRoot){
      folder=target.directory?resourcePath(target.directory):'';
      const topicReferences=!!topic&&sameFsPath(sourcePath(workspaceRoot,selectedRoot),directory)&&!folder;
      if(selectedRoot.permission!=='write'&&!topicReferences)throw new HttpError(403,'所选目录为只读，请选择可整理的目录。');
      const destination=await rootFile(workspaceRoot,selectedRoot,folder);
      if(!(await fs.stat(destination)).isDirectory())throw new HttpError(400,'PDF 归档位置必须是目录。');
    }else if(target.directory)throw new HttpError(400,'子目录需要指定来源目录。');
    if(!bytes.length||bytes.length>50*1024*1024||!bytes.subarray(0,1024).includes(Buffer.from('%PDF-')))throw new HttpError(400,'请上传不超过 50 MB 的 PDF。');
    const hash=createHash('sha256').update(bytes).digest('hex');
    const candidates=state.resources.filter(item=>item.kind==='file'&&!item.missing&&item.hash===hash&&/\.pdf$/i.test(item.name));
    const ranked=await Promise.all(candidates.map(async item=>{
      let cached=0;
      try{
        const layout=await readingCache.readLayout(item.id);
        if(layout?.sourceHash===hash){
          const translations=await readingCache.readTranslations(item.id);
          cached=1+Object.values(translations).filter(value=>typeof value==='string'&&value.trim()).length;
        }
      }catch{/* Cache availability only affects the preferred existing resource. */}
      return {item,cached};
    }));
    ranked.sort((first,second)=>Number(!!topic?.resourceIds.includes(second.item.id))-Number(!!topic?.resourceIds.includes(first.item.id))||second.cached-first.cached);
    for(const {item} of ranked){
      try{
        const filename=await rootFile(workspaceRoot,root(item.rootId),item.path);
        if((await snapshot(filename)).hash!==hash)continue;
      }catch(error){
        if(['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code||'')||error instanceof HttpError&&[403,404,409,503].includes(error.statusCode))continue;
        throw error;
      }
      const alreadyLinked=!!topic?.resourceIds.includes(item.id);
      let touched=false;
      if(meta?.bib){
        const used=existingCitekeys(state.resources,item.id);
        const merged=mergeBibliography(item.bib,meta.bib,item.title||meta.title,used);
        if(merged&&JSON.stringify(merged)!==JSON.stringify(item.bib)){item.bib=merged;item.revision++;touched=true;}
      }
      if(!item.title&&meta?.title){item.title=meta.title;if(!touched)item.revision++;touched=true;}
      if(topic&&!alreadyLinked){
        const previous={resourceIds:topic.resourceIds,revision:topic.revision,updatedAt:topic.updatedAt};
        Object.assign(topic,{resourceIds:[...topic.resourceIds,item.id],revision:topic.revision+1,updatedAt:new Date().toISOString()});
        try{await catalog.save();}catch(error){Object.assign(topic,previous);throw error;}
      }else if(touched){
        await catalog.save();
        notifyResources();
      }
      return {topic:topic?clone(topic):undefined,resource:publicResource(item),root:publicRoot(root(item.rootId)),reused:true,alreadyLinked};
    }
    const existingSource=selectedRoot||state.roots.find(item=>{
      const existing=resolvedSourcePath(item);
      return existing!==undefined&&contains(existing,directory);
    });
    if(!selectedRoot){
      if(existingSource){
        const existing=sourcePath(workspaceRoot,existingSource);
        const topicReferences=!!topic&&sameFsPath(existing,directory);
        if(existingSource.permission!=='write'&&!topicReferences)throw new HttpError(403,'归档目录为只读，请选择可整理的目录。');
        folder=path.relative(existing,directory).split(path.sep).join('/');
      }else if(state.roots.some(item=>{
        const existing=resolvedSourcePath(item);
        return existing!==undefined&&overlaps(existing,directory);
      }))throw new HttpError(409,'归档目录包含已连接的位置，请选择现有文件位置后导入。');
      await assertNoSymlinks(workspaceRoot,archivePath,true);
      await fs.mkdir(directory,{recursive:true});
      if(!location)await canonicalRoot(workspaceRoot,directory);
    }
    const source:CatalogSourceRoot=existingSource??{id:randomUUID(),label:topic?`${topic.title} · 参考文献`:'资料库 · 参考文献',...(location?{location,path:''}:{path:directory}),permission:topic?'read':'write',status:'ready',scannedFiles:0,revision:1,createdAt:new Date().toISOString()};
    const name=path.basename(filename).replace(/[^\p{L}\p{N} ._-]/gu,'_').slice(0,160)||'paper.pdf';
    let leaf=name.toLowerCase().endsWith('.pdf')?name:name+'.pdf';
    let relative=folder?`${folder}/${leaf}`:leaf;
    let destination=await rootFile(workspaceRoot,source,relative,{missing:true});
    if(keepBoth){
      const existing=await snapshot(destination).catch(error=>{if(error.code==='ENOENT')return undefined;throw error;});
      if(existing&&existing.hash!==hash){leaf=`${leaf.slice(0,-4)}-${hash.slice(0,12)}.pdf`;relative=folder?`${folder}/${leaf}`:leaf;destination=await rootFile(workspaceRoot,source,relative,{missing:true});}
    }
    try{await fs.writeFile(destination,bytes,{flag:'wx'});}
    catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
    const tree=await snapshot(destination);
    if(tree.kind!=='file'||tree.hash!==hash)throw new HttpError(409,'参考文献中已有同名的不同内容，请比较后改名导入。');
    if(state.resources.some(item=>item.rootId===source.id&&item.path===relative))throw new HttpError(409,'此路径的资料索引已变化，请重新读取后比较。');
    const title=(await pdfTitle(bytes))||meta?.title;
    const text=await extractedText(destination,bytes).catch(()=>undefined);
    const localIds=text?extractIdentifiersFromPdfText(text):{};
    const usedKeys=existingCitekeys(state.resources);
    const initialBib=(meta?.bib||localIds.doi||localIds.arxivId||localIds.affiliations?.length)
      ?mergeBibliography(localIds,meta?.bib,title||leaf,usedKeys)
      :undefined;
    const duplicateHint=findCompoundDuplicate(state.resources,{hash:tree.hash,title,bib:initialBib});
    const item:IndexedResource={...(title?{title}:{}),...(initialBib?{bib:initialBib}:{}),...(text!==undefined?{text,snippet:text.replace(/\s+/g,' ').slice(0,240)}:{}),id:randomUUID(),rootId:source.id,path:relative,name:leaf,kind:'file',size:tree.size,hash:tree.hash,modifiedAt:tree.modifiedAt,tags:[],missing:false,revision:1};
    const previous=topic?{resourceIds:topic.resourceIds,revision:topic.revision,updatedAt:topic.updatedAt}:undefined;
    if(!existingSource)state.roots.push(source);
    state.resources.push(item);
    if(topic){topic.resourceIds=[...topic.resourceIds,item.id];topic.revision++;topic.updatedAt=new Date().toISOString();}
    source.scannedFiles++;
    try{await catalog.save();}
    catch(error){
      state.resources.splice(state.resources.indexOf(item),1);source.scannedFiles--;if(topic&&previous)Object.assign(topic,previous);
      if(!existingSource)state.roots.splice(state.roots.indexOf(source),1);
      // The exclusively created original can be adopted by an identical retry.
      throw error;
    }
    watch(source);
    notifyResources();
    return {topic:topic?clone(topic):undefined,resource:publicResource(item),root:publicRoot(source),reused:false,alreadyLinked:false,...(duplicateHint?{duplicateHint}:{})};
  });}
  app.post<{Params:{id:string};Querystring:{expectedRevision:string}}>('/api/workspace/topics/:id/upload',async(request,reply)=>{
    const file=await request.file();if(!file)throw new HttpError(400,'请选择 PDF 文件。');const bytes=await file.toBuffer();if(file.file.truncated)throw new HttpError(413,'文件超过 50 MB。');return reply.code(201).send(await importPdf({topicId:request.params.id,expectedRevision:Number(request.query.expectedRevision)},file.filename,bytes));
  });
  app.post<{Querystring:{topicId?:string;expectedRevision?:string;rootId?:string;directory?:string;expectedHash?:string}}>('/api/workspace/resources/upload',async(request,reply)=>{
    if(request.query.expectedHash!=='null')throw new HttpError(400,'新建 PDF 需要 expectedHash=null。');
    const file=await request.file();if(!file)throw new HttpError(400,'请选择 PDF 文件。');
    const bytes=await file.toBuffer();if(file.file.truncated)throw new HttpError(413,'文件超过 50 MB。');
    const {topicId,expectedRevision,rootId,directory}=request.query;
    return reply.code(201).send(await importPdf({topicId,expectedRevision:Number(expectedRevision),rootId,directory},file.filename,bytes,true));
  });
  app.get<{Querystring:{q:string;source?:string;limit?:string}}>('/api/workspace/literature',async request=>{
    const q=stringValue(request.query.q,'检索词',500,true);
    const rawSource=request.query.source||'all';
    if(!['all','openalex','arxiv','crossref','dblp'].includes(rawSource))throw new HttpError(400,'文献来源无效。');
    const limit=request.query.limit===undefined?12:Number(request.query.limit);
    if(!Number.isSafeInteger(limit)||limit<1||limit>25)throw new HttpError(400,'检索数量范围应为 1..25。');
    return searchMultiSource(q,{source:rawSource as LiteratureSource,limit,workspaceRoot});
  });
  app.post('/api/workspace/literature/resolve',async request=>{
    const input=bodyObject(request.body),raw=stringValue(input.input,'文献标识或链接',1000,true);
    return resolveLiteratureInput(raw,{workspaceRoot,limit:8});
  });
  async function handleDownloadLiterature(topicId:string|undefined,input:Record<string,unknown>){
    const expectedRev=topicId?Number(input.expectedRevision):undefined;
    if(topicId){
      const topicCheck=state.topics.find(t=>t.id===topicId);
      if(!topicCheck)throw new HttpError(404,'课题不存在。');
      revision(expectedRev,topicCheck.revision);
      if(topicCheck.archived)throw new HttpError(409,'该课题已归档，请恢复课题后导入。');
    }
    const paperInput=sanitizeSearchPaperInput(input.paper);
    if(typeof input.arxivId==='string'&&!paperInput&&!input.doi&&!input.pdfUrl&&!input.url){
      const id=arxivId(input.arxivId);
      const [bytes,resolved]=await Promise.all([downloadLiterature(id),lookupArxivById(id,{workspaceRoot}).catch(()=>null)]);
      const bib:PaperBibliography=resolved
        ?{...paperToBibliography(resolved),citekey:undefined}
        :{arxivId:id,venue:'arXiv',venueStatus:'preprint'};
      return importPdf({topicId,expectedRevision:expectedRev},`arxiv-${id}.pdf`,bytes,!topicId,{bib,title:resolved?.title});
    }
    let resolved:LiteratureSearchPaper|undefined=paperInput;
    if(!resolved){
      const lookup=typeof input.doi==='string'&&input.doi.trim()?input.doi.trim():typeof input.url==='string'&&input.url.trim()?input.url.trim():typeof input.arxivId==='string'&&input.arxivId.trim()?input.arxivId.trim():'';
      if(lookup){
        const found=await resolveLiteratureInput(lookup,{workspaceRoot,limit:3});
        resolved=found.papers[0];
      }
    }
    const target={
      arxivId:resolved?.arxivId||(typeof input.arxivId==='string'?input.arxivId:undefined),
      doi:resolved?.doi||(typeof input.doi==='string'?input.doi:undefined),
      pdfUrl:(typeof input.pdfUrl==='string'?input.pdfUrl:undefined)||resolved?.pdfUrl,
      url:(typeof input.url==='string'?input.url:undefined)||resolved?.url||'',
    };
    const downloaded=await downloadPaperPdf(target,{workspaceRoot});
    // Leave citekey unset here so importPdf computes a collision-free key inside its mutate() lock.
    const bib=resolved?{...paperToBibliography(resolved),citekey:undefined}:undefined;
    return importPdf({topicId,expectedRevision:expectedRev},downloaded.filename,downloaded.bytes,true,{bib,title:resolved?.title});
  }
  async function handleBatchImportLiterature(topicId:string|undefined,input:Record<string,unknown>){
    let currentRevision=topicId?Number(input.expectedRevision):undefined;
    const rawInputs=Array.isArray(input.inputs)
      ?input.inputs.filter((v):v is string=>typeof v==='string'&&!!v.trim()).slice(0,30)
      :typeof input.text==='string'?parseBatchInputs(input.text,30):[];
    if(!rawInputs.length)throw new HttpError(400,'请提供至少一条 DOI、arXiv 编号或论文链接。');
    let latestTopic:ResearchTopic|undefined;
    if(topicId){
      const topicCheck=state.topics.find(t=>t.id===topicId);
      if(!topicCheck)throw new HttpError(404,'课题不存在。');
      revision(currentRevision,topicCheck.revision);
      if(topicCheck.archived)throw new HttpError(409,'该课题已归档，请恢复课题后导入。');
      latestTopic=clone(topicCheck);
    }
    const results:BatchImportItemResult[]=[];
    let conflicted=false;
    for(const itemText of rawInputs){
      if(topicId){
        const liveTopic=state.topics.find(t=>t.id===topicId);
        if(!liveTopic||liveTopic.archived||liveTopic.revision!==currentRevision){
          conflicted=true;
          results.push({input:itemText,status:'failed',error:'课题在批量导入期间已被其他窗口修改，已停止后续下载以避免冲突。'});
          break;
        }
      }
      try{
        const resolved=await resolveLiteratureInput(itemText,{workspaceRoot,limit:3});
        const paper=resolved.papers[0];
        if(!paper){results.push({input:itemText,status:'failed',error:'未在 OpenAlex / Crossref / arXiv 中找到匹配文献。'});continue;}
        let downloaded;
        try{downloaded=await downloadPaperPdf(paper,{workspaceRoot});}
        catch(err){
          const httpErr=err as HttpError;
          results.push({input:itemText,status:httpErr.statusCode===422?'no_pdf':'failed',title:paper.title,url:paper.url,error:httpErr.message});
          continue;
        }
        const bib={...paperToBibliography(paper),citekey:undefined};
        const imported=await importPdf({topicId,expectedRevision:currentRevision},downloaded.filename,downloaded.bytes,true,{bib,title:paper.title});
        if(imported.topic){latestTopic=imported.topic;currentRevision=imported.topic.revision;}
        results.push({input:itemText,status:imported.alreadyLinked?'already_linked':imported.reused?'reused':'imported',title:imported.resource.title||paper.title,resourceId:imported.resource.id,url:paper.url});
      }catch(error){
        if(error instanceof HttpError&&error.statusCode===409){
          conflicted=true;
          results.push({input:itemText,status:'failed',error:error.message});
          break;
        }
        results.push({input:itemText,status:'failed',error:(error as Error).message});
      }
    }
    return {...(latestTopic?{topic:latestTopic}:{}),results,...(conflicted?{conflicted:true}:{})};
  }
  app.post('/api/workspace/literature/download',async(request,reply)=>{
    const input=bodyObject(request.body);
    const topicId=typeof input.topicId==='string'&&input.topicId.trim()?input.topicId.trim():undefined;
    return reply.code(201).send(await handleDownloadLiterature(topicId,input));
  });
  app.post('/api/workspace/literature/batch-import',async(request,reply)=>{
    const input=bodyObject(request.body);
    const topicId=typeof input.topicId==='string'&&input.topicId.trim()?input.topicId.trim():undefined;
    return reply.code(200).send(await handleBatchImportLiterature(topicId,input));
  });
  function sanitizeSearchPaperInput(raw:unknown):LiteratureSearchPaper|undefined{
    if(!raw||typeof raw!=='object'||Array.isArray(raw))return undefined;
    const obj=raw as Record<string,unknown>;
    const title=typeof obj.title==='string'?obj.title.trim().slice(0,1000):'';
    if(!title)return undefined;
    const str=(k:string,max=500)=>typeof obj[k]==='string'?(obj[k] as string).trim().slice(0,max)||undefined:undefined;
    const authors=Array.isArray(obj.authors)?obj.authors.filter((a):a is string=>typeof a==='string'&&!!a.trim()).map(a=>a.trim().slice(0,200)).slice(0,100):[];
    const affiliations=Array.isArray(obj.affiliations)?obj.affiliations.filter((a):a is string=>typeof a==='string'&&!!a.trim()).map(a=>a.trim().slice(0,200)).slice(0,20):undefined;
    const year=typeof obj.year==='string'||typeof obj.year==='number'?String(obj.year).trim().slice(0,10):undefined;
    const source=(typeof obj.source==='string'&&['openalex','arxiv','crossref','dblp'].includes(obj.source)?obj.source:'openalex') as LiteratureSearchPaper['source'];
    return{
      id:str('id',200)||title.slice(0,40),
      source,
      title,
      summary:str('summary',20000)||'',
      authors,
      ...(affiliations?.length?{affiliations}:{}),
      published:str('published',40)||'',
      ...(year?{year}:{}),
      ...(str('venue',300)?{venue:str('venue',300)}:{}),
      ...(typeof obj.venueStatus==='string'&&['preprint','published','journal','workshop','unknown'].includes(obj.venueStatus)?{venueStatus:obj.venueStatus as LiteratureSearchPaper['venueStatus']}:{}),
      url:str('url',1000)||'',
      ...(str('pdfUrl',1000)?{pdfUrl:str('pdfUrl',1000)}:{}),
      ...(str('doi',300)?{doi:str('doi',300)}:{}),
      ...(str('arxivId',60)?{arxivId:str('arxivId',60)}:{}),
      ...(str('openAlexId',100)?{openAlexId:str('openAlexId',100)}:{}),
      ...(typeof obj.citationCount==='number'&&Number.isFinite(obj.citationCount)?{citationCount:obj.citationCount}:{}),
      ...(obj.retracted===true?{retracted:true}:{}),
      ...(str('entryType',40)?{entryType:str('entryType',40)}:{}),
    };
  }
  app.post<{Params:{id:string}}>('/api/workspace/topics/:id/download',async(request,reply)=>reply.code(201).send(await handleDownloadLiterature(request.params.id,bodyObject(request.body))));
  app.post<{Params:{id:string}}>('/api/workspace/topics/:id/batch-import',async(request,reply)=>reply.code(200).send(await handleBatchImportLiterature(request.params.id,bodyObject(request.body))));
  app.post<{Params:{id:string}}>('/api/workspace/resources/:id/enrich',async request=>{
    const input=bodyObject(request.body??{});
    const current=resource(request.params.id);
    revision(input.expectedRevision,current.revision);
    if(current.kind!=='file'||!/\.pdf$/i.test(current.name))throw new HttpError(400,'仅支持为 PDF 文献补全书目元数据。');
    let text=current.text??catalog.getPersistedText(current.id);
    if(!text&&!current.missing){
      const {filename,resource:detail,hash}=await resourceFile(current.id);
      revision(input.expectedRevision,detail.revision);
      text=(await extractIndexFields(filename,{size:detail.size,hash},{text:true,title:false})).text;
    }
    const usedKeys=existingCitekeys(state.resources,current.id);
    const enriched=await enrichResourceBibliography(publicResource(current),text,usedKeys,{workspaceRoot});
    return mutate(async()=>{
      const item=resource(request.params.id);
      revision(input.expectedRevision,item.revision);
      const previous=clone(item);
      item.bib=mergeBibliography(item.bib,{...enriched.bib,citekey:item.bib?.citekey},item.title||enriched.title||item.name,existingCitekeys(state.resources,item.id));
      if(!item.title&&enriched.title)item.title=enriched.title;
      item.revision++;
      try{await catalog.save();}catch(error){Object.assign(item,previous);if(previous.title===undefined)delete item.title;if(previous.bib===undefined)delete item.bib;throw error;}
      notifyResources();
      return {resource:await paperMeta.enrichOne(publicResource(item),state.resources),matched:enriched.matched};
    });
  });
  app.post<{Params:{id:string}}>('/api/workspace/topics/:id/enrich',async request=>{
    const input=bodyObject(request.body??{});
    const force=input.force===true;
    const topic=state.topics.find(t=>t.id===request.params.id);
    if(!topic)throw new HttpError(404,'课题不存在。');
    const targets=topic.resourceIds
      .map(id=>state.resources.find(r=>r.id===id))
      .filter((r):r is IndexedResource=>!!r&&!r.missing&&r.kind==='file'&&/\.pdf$/i.test(r.name)&&(force||!r.bib?.verifiedAt))
      .slice(0,25)
      .map(r=>({id:r.id,snapshot:publicResource(r),text:r.text}));
    const results:Array<{resourceId:string;title?:string;matched:boolean;citekey?:string;venue?:string;error?:string}>=[];
    for(const target of targets){
      try{
        const text=target.text??catalog.getPersistedText(target.id);
        const usedKeys=existingCitekeys(state.resources,target.id);
        const enriched=await enrichResourceBibliography(target.snapshot,text,usedKeys,{workspaceRoot});
        let savedCitekey:string|undefined;
        let savedVenue:string|undefined;
        await mutate(async()=>{
          const item=state.resources.find(r=>r.id===target.id);
          if(!item)return;
          const previous=clone(item);
          // Re-merge against live item.bib so concurrent readingStatus/citekey/abstractZh edits survive.
          const liveKeys=existingCitekeys(state.resources,item.id);
          item.bib=mergeBibliography(item.bib,{...enriched.bib,citekey:item.bib?.citekey},item.title||enriched.title||item.name,liveKeys);
          if(!item.title&&enriched.title)item.title=enriched.title;
          item.revision++;
          try{await catalog.save();}
          catch(error){
            Object.assign(item,previous);
            if(previous.title===undefined)delete item.title;
            if(previous.bib===undefined)delete item.bib;
            throw error;
          }
          savedCitekey=item.bib?.citekey;
          savedVenue=item.bib?.venue;
        });
        results.push({resourceId:target.id,title:enriched.title||target.snapshot.title||target.snapshot.name,matched:enriched.matched,citekey:savedCitekey,venue:savedVenue});
      }catch(error){
        results.push({resourceId:target.id,title:target.snapshot.title||target.snapshot.name,matched:false,error:(error as Error).message});
      }
    }
    if(results.some(r=>!r.error))notifyResources();
    return {topicId:topic.id,processed:results.length,matched:results.filter(r=>r.matched).length,results};
  });
  app.post('/api/workspace/topics',async(request,reply)=>reply.code(201).send(await createTopic(bodyObject(request.body))));
  app.patch<{Params:{id:string}}>('/api/workspace/topics/:id',async request=>mutate(async()=>{const input=bodyObject(request.body),topic=state.topics.find(t=>t.id===request.params.id);if(!topic)throw new HttpError(404,'研究主题不存在。');revision(input.expectedRevision,topic.revision);Object.assign(topic,await topicFields(input,topic),{revision:topic.revision+1,updatedAt:new Date().toISOString()});await catalog.save();return clone(topic);}));
  app.post<{Params:{id:string}}>('/api/workspace/topics/:id/progress',async(request,reply)=>mutate(async()=>{
    const input=bodyObject(request.body),topic=state.topics.find(t=>t.id===request.params.id);if(!topic)throw new HttpError(404,'研究课题不存在。');revision(input.expectedRevision,topic.revision);
    const content=stringValue(input.content,'进度内容',10000,true),nextStep=input.nextStep===undefined?'':stringValue(input.nextStep,'下一步',2000);
    const dateFields=progressDateFields(input);
    if(dateFields.kind==='task'&&nextStep)throw new HttpError(400,'待办请直接填写任务内容。');
    if((topic.progressEntries?.length||0)>=5000)throw new HttpError(413,'该课题已达到 5000 条进度记录上限。');
    const before=clone(topic),now=new Date().toISOString();topic.progressEntries=[...(topic.progressEntries||[]),{id:randomUUID(),content,nextStep,createdAt:now,...dateFields}];topic.revision++;topic.updatedAt=now;
    try{await catalog.save();}catch(error){Object.assign(topic,before);throw error;}
    return reply.code(201).send(clone(topic));
  }));
  app.patch<{Params:{id:string;entryId:string}}>('/api/workspace/topics/:id/progress/:entryId',async(request,reply)=>mutate(async()=>{
    const input=bodyObject(request.body),topic=state.topics.find(t=>t.id===request.params.id);
    if(!topic)throw new HttpError(404,'研究课题不存在。');
    revision(input.expectedRevision,topic.revision);
    const original=topic.progressEntries?.find(entry=>entry.id===request.params.entryId);
    if(!original)throw new HttpError(404,'进度记录不存在。');
    if(original.supersededBy||topic.progressEntries?.some(entry=>entry.amendsId===original.id))throw new HttpError(409,'该记录已有更正，请读取并比较最新版本后更正。');
    const content=stringValue(input.content,'进度内容',10000,true),nextStep=input.nextStep===undefined?'':stringValue(input.nextStep,'下一步',2000);
    const dateFields=progressDateFields(input,original);
    if(dateFields.kind==='task'&&nextStep)throw new HttpError(400,'待办请直接填写任务内容。');
    if((topic.progressEntries?.length||0)>=5000)throw new HttpError(413,'该课题已达到 5000 条进度记录上限。');
    const before=clone(topic),now=new Date().toISOString(),id=randomUUID();
    topic.progressEntries=[...(topic.progressEntries||[]).map(entry=>entry.id===original.id?{...entry,supersededBy:id}:entry),{id,content,nextStep,createdAt:now,amendsId:original.id,...dateFields}];
    if(original.kind==='task'&&dateFields.kind==='task'&&topic.dailyTaskStates?.[`${original.id}:0`])topic.dailyTaskStates={...topic.dailyTaskStates,[`${id}:0`]:topic.dailyTaskStates[`${original.id}:0`]};
    if(original.kind!=='task'&&dateFields.kind!=='task'){
      const previous=progressNextSteps(original.nextStep),updated=progressNextSteps(nextStep);
      updated.forEach((_,index)=>{const prior=previousTaskIndex(previous,updated,index),state=topic.dailyTaskStates?.[`${original.id}:${prior}`];if(state)topic.dailyTaskStates={...topic.dailyTaskStates,[`${id}:${index}`]:state};});
    }
    topic.revision++;topic.updatedAt=now;
    try{await catalog.save();}catch(error){Object.assign(topic,before);throw error;}
    return reply.code(200).send(clone(topic));
  }));
  app.patch<{Params:{id:string;entryId:string;index:string}}>('/api/workspace/topics/:id/daily-tasks/:entryId/:index',async request=>mutate(async()=>{
    const input=bodyObject(request.body),topic=state.topics.find(t=>t.id===request.params.id);
    if(!topic)throw new HttpError(404,'研究课题不存在。');
    revision(input.expectedRevision,topic.revision);
    if(topic.archived)throw new HttpError(409,'该课题已归档，请先恢复课题。');
    if(input.done===undefined&&!Object.hasOwn(input,'target'))throw new HttpError(400,'请选择待办状态或关联对象。');
    if(input.done!==undefined&&typeof input.done!=='boolean')throw new HttpError(400,'待办完成状态无效。');
    const entry=topic.progressEntries?.find(e=>e.id===request.params.entryId);
    if(!entry)throw new HttpError(404,'待办来源记录不存在。');
    if(entry.supersededBy||topic.progressEntries?.some(e=>e.amendsId===entry.id))throw new HttpError(409,'来源记录已更正，请刷新后查看最新待办。');
    if(!/^(0|[1-9]\d{0,3})$/.test(request.params.index))throw new HttpError(400,'待办编号无效。');
    const index=Number(request.params.index);
    if(index>=(entry.kind==='task'?1:progressNextSteps(entry.nextStep).length))throw new HttpError(404,'待办不存在。');
    const before=clone(topic),now=new Date().toISOString(),key=`${entry.id}:${index}`;
    if(!Object.hasOwn(topic.dailyTaskStates||{},key)&&Object.keys(topic.dailyTaskStates||{}).length>=10000)throw new HttpError(413,'待办状态已达到上限。');
    const current=topic.dailyTaskStates?.[key];
    const target=Object.hasOwn(input,'target')?(input.target===null?undefined:(await resolveWorkTarget({root:workspaceRoot,topic,resources:state.resources,roots:state.roots},input.target)).target):current?.target;
    topic.dailyTaskStates={...topic.dailyTaskStates,[key]:{done:input.done===undefined?current?.done===true:input.done as boolean,updatedAt:now,...(target?{target}:{})}};topic.revision++;topic.updatedAt=now;
    try{await catalog.save();}catch(error){Object.assign(topic,before);if(before.dailyTaskStates===undefined)delete topic.dailyTaskStates;throw error;}
    return clone(topic);
  }));
  function currentTask(id:string,entryId:string,indexValue:string){
    const topic=state.topics.find(t=>t.id===id);if(!topic)throw new HttpError(404,'研究课题不存在。');
    if(topic.archived)throw new HttpError(409,'该课题已归档，请先恢复。');
    const entry=topic.progressEntries?.find(e=>e.id===entryId);
    if(!entry)throw new HttpError(404,'待办来源记录不存在。');
    if(entry.supersededBy||topic.progressEntries?.some(e=>e.amendsId===entry.id))throw new HttpError(409,'待办来源记录已更正，请刷新后重新打开。');
    if(!/^(0|[1-9]\d{0,3})$/.test(indexValue))throw new HttpError(400,'待办编号无效。');
    const index=Number(indexValue),texts=entry.kind==='task'?[entry.content]:progressNextSteps(entry.nextStep);
    if(index>=texts.length)throw new HttpError(404,'待办不存在。');
    return{topic,entry,index,text:texts[index],target:topic.dailyTaskStates?.[`${entry.id}:${index}`]?.target};
  }
  app.get<{Params:{id:string;entryId:string;index:string}}>('/api/workspace/topics/:id/daily-tasks/:entryId/:index/target-options',async request=>mutate(async()=>{
    const task=currentTask(request.params.id,request.params.entryId,request.params.index);
    const options=await workTargetOptions({root:workspaceRoot,topic:task.topic,resources:state.resources,roots:state.roots});
    return{revision:task.topic.revision,target:task.target,taskText:task.text,options};
  }));
  app.get<{Params:{id:string;entryId:string;index:string}}>('/api/workspace/topics/:id/daily-tasks/:entryId/:index/target',async request=>mutate(async()=>{
    const task=currentTask(request.params.id,request.params.entryId,request.params.index);if(!task.target)throw new HttpError(404,'待办尚未关联工作对象。');
    const resolved=await resolveWorkTarget({root:workspaceRoot,topic:task.topic,resources:state.resources,roots:state.roots},task.target);
    return{...resolved,path:resolvedTargetPath({root:workspaceRoot,topic:task.topic,resources:state.resources,roots:state.roots},resolved.target),revision:task.topic.revision};
  }));
  app.get('/api/workspace/roots',async()=>({roots:state.roots.map(publicRoot)}));
  async function validateExternalSource(value:unknown,ignoreId?:string){
    const filename=await canonicalRoot(workspaceRoot,value);
    if(state.roots.some(item=>{
      const current=item.id===ignoreId?undefined:resolvedSourcePath(item);
      return current!==undefined&&overlaps(current,filename);
    }))throw new HttpError(409,'此目录已连接或与已有来源重叠。');
    return filename;
  }
  app.post('/api/workspace/roots',async(request,reply)=>{
    const item=await mutate(async()=>{
      const input=bodyObject(request.body),filename=await validateExternalSource(input.path);
      if(input.permission!==undefined&&!['read','write'].includes(input.permission as string))throw new HttpError(400,'来源权限无效。');
      const item:CatalogSourceRoot={id:randomUUID(),label:input.label===undefined?path.basename(filename):stringValue(input.label,'来源名称',200,true),path:sourceBindings?'':filename,permission:input.permission==='write'?'write':'read',status:'scanning',scannedFiles:0,revision:1,createdAt:new Date().toISOString()};
      if(sourceBindings){await sourceBindings.set(item.id,filename);bindSourcePath(item,filename);}
      state.roots.push(item);
      try{await catalog.save();}
      catch(error){
        state.roots.pop();
        await sourceBindings?.set(item.id,undefined).catch(()=>{});
        throw error;
      }
      return item;
    });
    watch(item);const pending=await requestScan(item.id);return reply.code(201).send(pending);
  });
  app.patch<{Params:{id:string}}>('/api/workspace/roots/:id',async request=>{
    const {item,rebound}=await mutate(async()=>{
      const input=bodyObject(request.body),item=root(request.params.id);
      revision(input.expectedRevision,item.revision);
      if(input.permission!==undefined&&!['read','write'].includes(input.permission as string))throw new HttpError(400,'来源权限无效。');
      const label=input.label===undefined?item.label:stringValue(input.label,'来源名称',200,true);
      let rebound=false;
      const previous={...item};
      const previousPath=sourceBindings?.get(item.id);
      if(input.path!==undefined&&sourceBindings){
        if(item.location)throw new HttpError(403,'项目资料随项目目录定位，无需绑定外部目录。');
        const filename=await validateExternalSource(input.path,item.id);
        rebound=previousPath!==filename||item.status==='offline';
        if(rebound){
          await sourceBindings.set(item.id,filename);
          bindSourcePath(item,filename);
          item.status='scanning';
          delete item.error;
        }
      }
      Object.assign(item,{label,permission:input.permission??item.permission,revision:item.revision+1});
      try{await catalog.save();}
      catch(error){
        Object.assign(item,previous);
        if(rebound){
          await sourceBindings?.set(item.id,previousPath).catch(()=>{});
          bindSourcePath(item,previousPath);
        }
        throw error;
      }
      return {item,rebound};
    });
    return rebound?requestScan(item.id,true):publicRoot(item);
  });
  app.post<{Params:{id:string}}>('/api/workspace/roots/:id/scan',async(request,reply)=>reply.code(202).send(await requestScan(request.params.id)));
  // An explicit library choice overrides inherited topic stars for identical PDFs.
  // Saving this never edits the topic notebook or the resource metadata.
  const starKey=(r:Resource)=>r.hash?'pdf:'+r.hash:'id:'+r.id;
  app.patch<{Params:{id:string}}>('/api/workspace/resources/:id/library-star',async request=>mutate(async()=>{
    const input=bodyObject(request.body),item=resource(request.params.id);
    revision(input.expectedRevision,item.revision);
    if(item.kind!=='file'||resourceGroup(item.name)!=='paper'||typeof input.starred!=='boolean')throw new HttpError(400,'请选择要收藏的 PDF 文献。');
    const key=starKey(item),previous=state.libraryStars;
    if((previous?.[key]??null)!==input.expectedStar)throw new HttpError(409,'资料库收藏已变化，请核对最新状态。');
    state.libraryStars={...previous,[key]:input.starred};
    try{await catalog.save();}catch(error){state.libraryStars=previous;throw error;}
    return {starred:input.starred};
  }));
  app.get<{Querystring:{ids?:string;rootId?:string;q?:string;path?:string;topicId?:string;offset?:string;limit?:string;group?:string;starredFirst?:string;favorites?:string;sort?:string;deduplicate?:string}}>('/api/workspace/resources',async request=>{
    const group=request.query.group;if(group!==undefined&&!isResourceGroup(group))throw new HttpError(400,'资料类型无效。');
    const query=request.query;if(query.rootId)root(query.rootId);const parent=query.path===undefined?undefined:query.path===''?'':resourcePath(query.path),q=(query.q||'').trim().toLocaleLowerCase();if(q.length>1000)throw new HttpError(400,'检索词过长。');
    if(query.starredFirst!==undefined&&!['true','false'].includes(query.starredFirst)||query.sort!==undefined&&!['name','recent'].includes(query.sort))throw new HttpError(400,'资料排序参数无效。');
    const topic=query.topicId?state.topics.find(t=>t.id===query.topicId):undefined;if(query.topicId&&!topic)throw new HttpError(404,'研究主题不存在。');const offset=query.offset===undefined?0:Number(query.offset),limit=query.limit===undefined?200:Number(query.limit);if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>1000)throw new HttpError(400,'分页参数无效。');
    const trashed=trashedResourceIds(state);
    const topicResources=topic&&new Set(topic.resourceIds);
    const ids=query.ids===undefined?undefined:typeof query.ids==='string'?query.ids.split(','):[];
    if(ids&&(!ids.length||ids.length>200||!ids.every(safeWorkId)))throw new HttpError(400,'资料编号列表无效。');
    const selected=ids&&new Set(ids);
    const candidates=state.resources.filter(item=>(!selected||selected.has(item.id))&&(!item.missing||!trashed.has(item.id))&&(!query.rootId||item.rootId===query.rootId)&&(parent===undefined||(path.posix.dirname(item.path)==='.'?'':path.posix.dirname(item.path))===parent)&&(!topicResources||topicResources.has(item.id)));
    const signal=q?request.signal:undefined;
    const matches=q?await readingSearch.find(candidates,q,signal):undefined;
    if(signal?.aborted)return;
    if(query.deduplicate!==undefined&&!['true','false'].includes(query.deduplicate))throw new HttpError(400,'去重参数无效。');
    const favorites=query.favorites;
    if(favorites!==undefined&&(!['show','only'].includes(favorites)||(group!=='paper'&&(group!==undefined||favorites!=='show'))||query.starredFirst==='true'))throw new HttpError(400,'文献收藏筛选参数无效。');
    const priority=new Set<string>();
    let priorityUnavailable=false;
    if(topic&&query.starredFirst==='true'){
      try{
        const {notebook}=await readTopicNotebook(workspaceRoot,topic.id);
        for(const reference of notebook.keyRefs)priority.add(reference.resourceId);
      }catch{priorityUnavailable=true;}
    }
    if(signal?.aborted)return;
    const found=matches?candidates.filter(item=>matches.has(item.id)):candidates;
    const matching=query.deduplicate==='true'?uniquePaperResources(found,priority):found;
    const groupCounts={paper:0,note:0,summary:0,other:0};
    for(const item of matching)if(item.kind==='file')groupCounts[resourceGroup(item.name)]++;
    const items=matching.filter(item=>!group||(item.kind==='file'&&resourceGroup(item.name)===group)).sort((first,second)=>Number(priority.has(second.id))-Number(priority.has(first.id))||(query.sort==='recent'?second.modifiedAt.localeCompare(first.modifiedAt):0)||compareResourceNames(first,second));
    // Number before filtering or paging. Stars belong to topics, including when
    // the library shows a different copy of a byte-identical PDF.
    const readingList:ResourcePage['readingList']={};
    let visible=items;
    if(favorites){
      const ids=new Set<string>();
      await Promise.all((topic?[topic]:state.topics).map(async current=>{
        try{
          const {notebook}=await readTopicNotebook(workspaceRoot,current.id);
          const linked=new Set(current.resourceIds);
          for(const ref of notebook.keyRefs)if(linked.has(ref.resourceId))ids.add(ref.resourceId);
        }catch{priorityUnavailable=true;}
      }));
      const hashes=new Set(candidates.filter(r=>ids.has(r.id)&&r.hash).map(r=>r.hash));
      const libraryStar=(r:Resource)=>topic?undefined:state.libraryStars?.[starKey(r)];
      const starred=(r:Resource)=>r.kind==='file'&&resourceGroup(r.name)==='paper'&&
        (libraryStar(r)??(ids.has(r.id)||query.deduplicate==='true'&&!!r.hash&&hashes.has(r.hash)));
      const numbers=new Map(items.map((r,i)=>[r.id,i+1]));
      // Assign numbers in catalog order, then pin across the whole result before paging.
      const pinned=items.filter(starred);
      visible=favorites==='only'?pinned:group==='paper'?[...pinned,...items.filter(item=>!starred(item))]:items;
      for(const r of visible.slice(offset,offset+limit))readingList[r.id]={number:numbers.get(r.id)!,starred:starred(r),libraryStar:libraryStar(r)};
    }
    const pageItems=visible.slice(offset,offset+limit).map(item=>({...publicResource(item),...(matches?.has(item.id)?{searchMatch:matches.get(item.id)}:{})}));
    const enriched=await paperMeta.enrich(pageItems,state.resources);
    if(signal?.aborted)return;
    return{resources:enriched,total:visible.length,...(favorites?{readingList}:{}),groupCounts,roots:state.roots.map(publicRoot),indexing:state.roots.some(r=>r.status==='scanning'),...(priorityUnavailable?{priorityUnavailable}: {})}satisfies ResourcePage;
  });
  app.get<{Params:{id:string}}>('/api/workspace/resources/:id',async request=>{const item=resource(request.params.id);const base=item.missing?publicResource(item):(await resourceFile(item.id)).resource;return paperMeta.enrichOne(base,state.resources);});
  app.get<{Params:{id:string};Querystring:{q?:string}}>('/api/workspace/resources/:id/search',async request=>{
    const q=String(request.query.q||'').trim();
    if(q.length>1000)throw new HttpError(400,'检索词过长。');
    const item=resource(request.params.id);
    return readingSearch.searchDocument(item,q);
  });
  app.patch<{Params:{id:string}}>('/api/workspace/resources/:id',async request=>mutate(async()=>{
    const input=bodyObject(request.body),item=resource(request.params.id);revision(input.expectedRevision,item.revision);
    if(input.tags===undefined&&!Object.hasOwn(input,'title')&&!Object.hasOwn(input,'bib'))throw new HttpError(400,'请提供资源标题、标签或书目信息。');
    if(input.tags!==undefined&&(!Array.isArray(input.tags)||input.tags.length>100||input.tags.some(v=>typeof v!=='string'||!v.trim()||v.length>100)))throw new HttpError(400,'资源标签无效。');
    const title=Object.hasOwn(input,'title')?(input.title===null?'':stringValue(input.title,'资源标题',1000)):item.title;
    const nextBib=Object.hasOwn(input,'bib')
      ?(input.bib===null?undefined:sanitizeBibPatch(input.bib,item.bib,title||item.name,existingCitekeys(state.resources,item.id)))
      :item.bib;
    const previous=clone(item);
    if(input.tags!==undefined)item.tags=[...new Set((input.tags as string[]).map(value=>value.trim()))];
    if(title)item.title=title;else delete item.title;
    if(nextBib)item.bib=nextBib;else delete item.bib;
    item.revision++;
    try{await catalog.save();}catch(error){Object.assign(item,previous);if(previous.title===undefined)delete item.title;if(previous.bib===undefined)delete item.bib;throw error;}
    notifyResources();
    return paperMeta.enrichOne(publicResource(item),state.resources);
  }));
  app.post<{Params:{id:string}}>('/api/workspace/resources/:id/relink',async request=>mutate(async()=>{
    const input=bodyObject(request.body),item=resource(request.params.id);revision(input.expectedRevision,item.revision);if(!item.missing)throw new HttpError(409,'只有原位置缺失的资源才能重新关联。');
    const targetRoot=root(typeof input.rootId==='string'?input.rootId:''),targetPath=resourcePath(input.path),filename=await rootFile(workspaceRoot,targetRoot,targetPath),actual=await snapshot(filename);if(actual.kind!==item.kind)throw new HttpError(409,'新位置的资源类型与原资源不同。');
    const originalRoot=root(item.rootId);try{const original=await rootFile(workspaceRoot,originalRoot,item.path,{missing:true});if(await fs.lstat(original).then(()=>true).catch(()=>false))throw new HttpError(409,'原位置已恢复内容，请重新扫描后比较。');}catch(error){if((error as HttpError).statusCode!==503)throw error;}
    const base=item.path,affected=state.resources.filter(r=>r.rootId===item.rootId&&(r.path===base||r.path.startsWith(base+'/'))),remove=new Set<string>();
    async function referenced(id:string){
      // Reading notes retain their resource identity, including when the source is missing.
      try{const noteFile=await assertNoSymlinks(internalRoot(workspaceRoot),`workspace/reading/${id}.json`);await fs.stat(noteFile);return true;}catch(error){if((error as any).code!=='ENOENT'&&(error as HttpError).statusCode!==404)throw error;}
      if(state.topics.some(t=>t.resourceIds.includes(id))||state.operations.some(o=>o.resourceId===id||o.records?.some(r=>r.id===id)))return true;
      for(const presentationId of await presentations.ids()){
        try{
          const file=await assertNoSymlinks(await presentations.root(presentationId),'presentation.json');
          if((await fs.stat(file)).size>10*1024*1024)return true;
          const data=JSON.parse(await fs.readFile(file,'utf8')) as {sources?:{resourceId?:string}[]};
          if(data.sources?.some(source=>source.resourceId===id))return true;
        }catch{return true;}
      }
      return false;
    }
    const planned:{record:IndexedResource;nextPath:string;tree?:Tree;duplicate?:IndexedResource}[]=[];
    for(const record of affected){let tree:Tree|undefined=actual;const suffix=record.path.slice(base.length);for(const part of suffix.split('/').filter(Boolean))tree=tree?.children?.get(part);const nextPath=targetPath+suffix,duplicate=state.resources.find(r=>r.rootId===targetRoot.id&&r.path===nextPath&&!affected.some(a=>a.id===r.id));
      if(duplicate){if(!tree||tree.hash!==record.hash||tree.hash!==duplicate.hash||duplicate.tags.length||await referenced(duplicate.id))throw new HttpError(409,'新位置已有另一个有独立内容或关联的资源，未合并资源身份。');remove.add(duplicate.id);}planned.push({record,nextPath,tree,duplicate});
    }
    const fields=actual.kind==='file'?await extractIndexFields(filename,actual,{text:true,title:false}):undefined;
    for(const{record,nextPath,tree,duplicate}of planned){record.rootId=targetRoot.id;record.path=nextPath;record.name=path.posix.basename(nextPath);record.missing=!tree;record.revision++;if(tree){record.hash=tree.hash;record.size=tree.size;record.modifiedAt=tree.modifiedAt;record.text=duplicate?.text||record.text;}}
    state.resources=state.resources.filter(r=>!remove.has(r.id));if(fields){item.text=fields.text;item.snippet=item.text?.replace(/\s+/g,' ').slice(0,240);}await catalog.save();return publicResource(item);
  }));
  app.get<{Params:{id:string}}>('/api/workspace/resources/:id/text',async request=>{
    const detail=await resourceFile(request.params.id);
    if(detail.resource.kind!=='file')throw new HttpError(415,'目录不能读取为文本。');
    const content=indexTextSupported(detail.filename,detail.resource.size)?await withStableIndexedFile(detail.filename,detail.hash,async()=>
      extractedText(detail.filename,await readIndexedBytes(detail.filename,detail.resource.size,detail.hash))):undefined;
    if(content===undefined)throw new HttpError(415,'此文件暂不支持文本读取，或超过文本预览大小限制。');
    return{content,hash:detail.hash};
  });
  app.get<{Params:{id:string};Querystring:{sourceHash?:string}}>('/api/workspace/resources/:id/raw',async(request,reply)=>{
    const detail=await resourceFile(request.params.id);
    if(request.query.sourceHash!==undefined&&request.query.sourceHash!==detail.hash)throw new HttpError(409,'原文已变更，请更新知识关系图后重新打开。');
    if(detail.resource.kind!=='file')throw new HttpError(415,'目录不支持原始文件预览。');
    const filename=await rootFile(workspaceRoot,root(detail.resource.rootId),detail.resource.path),ext=path.extname(filename).toLowerCase(),type=previewTypes[ext],handle=await fs.open(filename,constants.O_RDONLY|constants.O_NOFOLLOW);
    try{
      const stat=await handle.stat();
      const total=stat.size;
      reply.header('Accept-Ranges','bytes').header('X-Content-Type-Options','nosniff').header('Content-Security-Policy',"default-src 'none'; sandbox").header('Content-Disposition',`${type?'inline':'attachment'}; filename*=UTF-8''${encodeURIComponent(detail.resource.name)}`).type(type||'application/octet-stream');
      const rangeHeader=request.headers.range;
      if(rangeHeader&&total>0){
        const match=/^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
        if(!match||(!match[1]&&!match[2])){await handle.close();return reply.code(416).header('Content-Range',`bytes */${total}`).send();}
        let start=match[1]?Number(match[1]):Math.max(0,total-Number(match[2]));
        let end=match[2]&&match[1]?Math.min(total-1,Number(match[2])):total-1;
        if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=total||end<start){
          await handle.close();
          return reply.code(416).header('Content-Range',`bytes */${total}`).send();
        }
        reply.code(206).header('Content-Range',`bytes ${start}-${end}/${total}`).header('Content-Length',String(end-start+1));
        return reply.send(handle.createReadStream({start,end}));
      }
      reply.header('Content-Length',String(total));
      return reply.send(handle.createReadStream());
    }catch(error){
      await handle.close().catch(()=>{});
      throw error;
    }
  });
  app.get('/api/workspace/operations',async()=>({operations:state.operations.slice().reverse().map(publicOperation)}));
  app.get<{Params:{id:string}}>('/api/workspace/operations/:id/recovery',async(request,reply)=>mutate(async()=>{try{const result=await operations.recoveryDownload(request.params.id);return reply.header('X-Content-Type-Options','nosniff').header('Content-Security-Policy',"default-src 'none'; sandbox").header('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent(result.name)}`).type('application/octet-stream').send(result.content);}catch(error){return fileError(error);}}));
  app.post<{Body:FileOperationInput}>('/api/workspace/operations',async(request,reply)=>mutate(async()=>{try{return reply.code(201).send(await operations.apply(request.body));}catch(error){return fileError(error);}}));
  app.post<{Params:{id:string}}>('/api/workspace/operations/:id/undo',async request=>mutate(async()=>{try{return await operations.undo(request.params.id);}catch(error){return fileError(error);}}));
  app.addHook('onClose',async()=>{await readingSearch.close();await service.close();});
  for(const item of state.roots){
    watch(item);
    if(item.status==='scanning')await requestScan(item.id).catch(()=>{});
  }
  return service;
}
