import { internalRoot, isPortable } from '../layout.ts';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { PresentationDocument, PresentationJob } from '../../shared/presentation-types';
import type { ProviderRegistry } from '../model-providers';
import type { AiOptions } from '../ai';
import { HttpError, assertNoSymlinks, projectId } from '../security';
import { hash, withLock } from '../storage';
import { checkAbort, redact } from '../agents/model-gateway';
import { expectedHash, outlineHash } from './schema';
import { now, presentationStore } from './store';
import { listStyles, readPreviewFrame, resolveStyle } from './styles';
import { sourceFromInput, snapshotBuffer, selectedAssets, inlinePreviewImages, assetMime, type ResourceFile } from './sources';
import { generateOutline, manualOutline, resolvePresentationModel, parseOutlineJson, prepareModelOutline } from './outline';
import { exportPresentation } from './export';
import { layoutSlide, layoutSvg, LayoutOverflowError } from './layout';

export interface PresentationRouteOptions {registry:ProviderRegistry;ai?:AiOptions;resourceFile?:ResourceFile;readingText?:import('../workspace').WorkspaceService['readingText'];linkTopic?:(presentationId:string,topicId:string)=>Promise<unknown>}
export async function registerPresentationRoutes(app:FastifyInstance,workspaceRoot:string,options:PresentationRouteOptions){
 const base=await assertNoSymlinks(internalRoot(workspaceRoot),'workspace/presentations',true);await fs.mkdir(base,{recursive:true});await assertNoSymlinks(internalRoot(workspaceRoot),'workspace/presentations');const store=presentationStore(workspaceRoot),active=new Map<string,{presentationId:string;controller:AbortController;promise:Promise<void>}>(),preparing=new Set<Promise<PresentationJob>>();let closing=false;
 const reportSkipped = (id: string, error: unknown) => app.log.warn({ presentationId: id, err: error }, 'Presentation record unavailable');
 // Resume only intact local task records, without sending any provider requests.
 for (const item of await store.list(reportSkipped)) {
  try {
   for (const job of await store.jobs(item.id, error => reportSkipped(item.id, error))) {
    if (!['queued','running'].includes(job.status)) continue;
    job.status='interrupted';job.phase='服务中断';job.finishedAt=now();job.error='上次服务在任务完成前结束；冻结输入和已有产物已保留，请手动重试。';
    await store.writeJob(job);
   }
  } catch (error) { reportSkipped(item.id, error); }
 }
 async function current(id:string,expected:unknown){expectedHash(expected);const result=await store.read(id);if(result.hash!==expected)throw new HttpError(409,'PPT 已变化，请重新读取与比较后再继续。',{currentHash:result.hash});return result;}
 async function recoverText(id: string, jobId: string, documentHash: string, styleHash: string) {
  const prior = await store.job(id,jobId);
  if (prior.kind!=='outline'||prior.status!=='failed'||prior.documentHash!==documentHash||prior.styleHash!==styleHash) {
   throw new HttpError(409,'上次任务与当前大纲或样式版本不一致，请重新生成。');
  }
  try {
   const filename = await assertNoSymlinks(await store.root(id),`build/${jobId}/outline-diagnostic.json`);
   if ((await fs.stat(filename)).size>32*1024*1024) throw Error('oversized diagnostic');
   const value = JSON.parse(await fs.readFile(filename,'utf8'));
   if (value?.schemaVersion===1&&value.stage==='schema'&&value.finishReason==='stop'&&typeof value.text==='string'&&value.text.trim()) {
    return value.text as string;
   }
  } catch { /* No complete model output available. */ }
  throw new HttpError(409,'上次任务没有可恢复的完整大纲。可重新生成或创建手动大纲。');
 }
 async function start(id:string,kind:PresentationJob['kind'],body:any):Promise<PresentationJob>{if(closing)throw new HttpError(503,'服务正在关闭。');if(body?.manual!==undefined&&typeof body.manual!=='boolean')throw new HttpError(400,'manual 必须是布尔值。');const preparation=withLock(`presentation-start:${workspaceRoot}:${id}`,async()=>{const before=await current(id,body?.expectedHash),style=await resolveStyle(workspaceRoot,before.document.styleId,before.document.styleVersion);if(kind==='export'&&!before.document.slides.length)throw new HttpError(400,'请先生成并审阅大纲。');if(kind==='slide'&&!before.document.slides.some(s=>s.id===body.slideId))throw new HttpError(404,'指定页面不存在。');if(body.approvedOutlineHash!==undefined&&body.approvedOutlineHash!==before.hash&&body.approvedOutlineHash!==outlineHash(before.document))throw new HttpError(409,'批准的大纲已变化，请重新审阅。');
  if ([...active.values()].some(entry=>entry.presentationId===id)) throw new HttpError(409,'此演示已有任务正在进行。请等待或取消当前任务。');
  let recovered:string|undefined;
  if (body.recoverJobId!==undefined) {
   if (kind!=='outline'||body.manual||typeof body.recoverJobId!=='string') throw new HttpError(400,'请指定需要恢复的失败大纲任务。');
   recovered=await recoverText(id,body.recoverJobId,before.hash,hash(style.manifestHash+style.style.templateHash));
  }
  const needsModel=kind==='slide'||(kind==='outline'&&!body.manual&&!recovered);
  if(!needsModel&&body.modelId!==undefined)throw new HttpError(400,'此操作不调用生成模型。');
  if(needsModel&&options.ai?.externalHarness)throw new HttpError(403,'请在宿主中生成内容，或使用手动大纲。');
  const selection=needsModel?await resolvePresentationModel(options.registry,body.modelId):undefined;
  const baseline=kind==='export'?await store.save(id,{...before.document,approvedOutlineHash:outlineHash(before.document)},before.hash,{keepApproval:true}):before;const frozen=structuredClone(baseline.document),job:PresentationJob={id:'job-'+randomUUID(),presentationId:id,kind,...(selection?{model:{id:selection.model.id,label:selection.model.label,providerId:selection.provider.id,name:selection.model.model}}:{}),status:'queued',phase:'等待处理',createdAt:now(),documentHash:baseline.hash,sourceHash:hash(JSON.stringify(frozen.sources)),styleHash:hash(style.manifestHash+style.style.templateHash),checks:[]};const controller=new AbortController(),directory=await assertNoSymlinks(await store.root(id),'build/'+job.id,true);await fs.mkdir(directory,{recursive:true});await fs.writeFile(path.join(directory,'document.json'),JSON.stringify(frozen,null,2)+'\n',{flag:'wx'});await fs.writeFile(path.join(directory,'manifest.json'),JSON.stringify({schemaVersion:1,jobId:job.id,model:job.model,documentHash:before.hash,baselineHash:baseline.hash,outlineHash:outlineHash(frozen),sourceHash:job.sourceHash,sourceHashes:frozen.sources.map(s=>({id:s.id,hash:s.hash})),style:{id:style.style.id,version:style.style.version,templateHash:style.style.templateHash,manifestHash:style.manifestHash},createdAt:job.createdAt},null,2)+'\n',{flag:'wx'});await fs.copyFile(style.template,path.join(directory,'template.pptx'));await fs.mkdir(path.join(directory,'style'));for(const name of['manifest.json','logo.png','logo.svg','preview.png','cover.jpeg'])await fs.copyFile(await assertNoSymlinks(style.directory,name),path.join(directory,'style',name));const frozenManifest=await fs.readFile(path.join(directory,'style/manifest.json'),'utf8');if(hash(frozenManifest)!==style.manifestHash)throw new HttpError(409,'样式包在冻结期间变化，请重新读取。');for(const[name,digest]of Object.entries(JSON.parse(frozenManifest).assetHashes??{}))if(hash(await fs.readFile(path.join(directory,'style',name)))!==digest)throw new HttpError(409,'样式资产在冻结期间变化，请重新读取。');
  if(closing){job.status='cancelled';job.phase='服务关闭，已取消';job.finishedAt=now();job.error='服务在任务准备期间关闭，没有启动模型或生成请求。';await store.writeJob(job);return structuredClone(job);}await store.writeJob(job);
  const phase=async(value:string)=>{checkAbort(controller.signal);job.phase=value;await store.writeJob(job);};
  const run=async()=>{try{checkAbort(controller.signal);job.status='running';await phase(kind==='export'?'准备导出':'准备大纲');if(kind==='export'){const assets=await selectedAssets(await store.root(id),frozen);for(const source of frozen.sources.filter(s=>s.assetId)){const original=await assertNoSymlinks(await store.root(id),'assets/'+source.assetId!);await fs.mkdir(path.join(directory,'assets'),{recursive:true});await fs.copyFile(original,path.join(directory,'assets',source.assetId!));if(hash(await fs.readFile(path.join(directory,'assets',source.assetId!)))!==source.hash)throw new HttpError(409,'材料在冻结复制期间变化，当前稿件和旧产物已保留。');if(assets[source.assetId!])assets[source.assetId!]=path.join(directory,'assets',source.assetId!);}const result=await exportPresentation({document:frozen,documentHash:before.hash,style:{...style,directory:path.join(directory,'style'),logo:path.join(directory,'style/logo.svg'),logoOriginal:path.join(directory,'style/logo.png'),preview:path.join(directory,'style/preview.png'),template:path.join(directory,'template.pptx')},directory,assets,signal:controller.signal,phase});job.checks=result.checks;checkAbort(controller.signal);job.downloadUrl=`/api/presentations/${id}/jobs/${job.id}/download`;job.previewUrls=frozen.slides.map((_,i)=>`/api/presentations/${id}/jobs/${job.id}/previews/${i+1}.svg`);}
    else {
     if (kind==='outline'&&body.manual) {
      job.checks=[{code:'manual_outline',status:'warning',message:'手动大纲仅含编辑占位内容，没有调用模型。'}];
     } else if (recovered) {
      await phase('校验上次大纲');
     } else {
      await phase(kind==='slide'?'正在重写页面':'正在生成大纲');
     }
     const result = kind==='outline'&&body.manual ? {slides:manualOutline(frozen),checks:[]} :
      recovered ? prepareModelOutline(parseOutlineJson(recovered),frozen) :
      await generateOutline(frozen,{selection:selection!,registry:options.registry,ai:options.ai,signal:controller.signal,
       onDiagnostic:async value=>{await fs.writeFile(path.join(directory,'outline-diagnostic.json'),JSON.stringify({schemaVersion:1,...value,recordedAt:now()},null,2)+'\n',{mode:0o600,flag:'wx'});},
       ...(kind==='slide'?{slideId:body.slideId,instruction:body.instruction}:{}),onUsage:(tokens,estimated)=>{job.usage={tokens,estimated};}});
     checkAbort(controller.signal);
     const next={...frozen,slides:kind==='slide'?frozen.slides.map(s=>s.id===body.slideId?result.slides[0]:s):result.slides};
     delete next.approvedOutlineHash;await store.save(id,next,baseline.hash);
     if (!body.manual) job.checks.push({code:'outline_schema',status:'passed',message:recovered?'已重新校验上次大纲，未调用模型。':'已校验大纲结构和来源编号。'});
     job.checks.push(...result.checks,{code:'author_review',status:'warning',message:'请逐页审阅材料、结论、图表和讲稿，批准后再导出。'});
    }
    job.status='succeeded';job.phase=kind==='export'?'导出完成；待原生 Office 验收':'待作者审阅';}
   catch(error){delete job.downloadUrl;delete job.previewUrls;job.status=controller.signal.aborted?'cancelled':'failed';job.phase=controller.signal.aborted?'已取消':'处理失败';job.error=redact(String((error as Error).message)).slice(0,3000);if(error instanceof LayoutOverflowError)job.checks=error.checks;if((error as any).statusCode===409)job.checks.push({code:'conflict',status:'failed',message:'外部修改已保留，生成结果未覆盖当前文档。'});}
   finally{job.finishedAt=now();try{await store.writeJob(job);}finally{active.delete(job.id);}}};
  const promise=Promise.resolve().then(run);active.set(job.id,{presentationId:id,controller,promise});return structuredClone(job);
 });preparing.add(preparation);try{return await preparation;}finally{preparing.delete(preparation);}}
 async function verifiedArtifact(id:string,jobId:string,name:string){const directory=await assertNoSymlinks(await store.root(id),'build/'+projectId(jobId)),filename=await assertNoSymlinks(directory,name);let manifest:{files?:Record<string,string>};try{manifest=JSON.parse(await fs.readFile(await assertNoSymlinks(directory,'artifacts.json'),'utf8'));}catch{throw new HttpError(409,'此产物缺少完整性记录，请保留原文件并重新导出。');}const bytes=await fs.readFile(filename);if(!manifest.files?.[name]||hash(bytes)!==manifest.files[name])throw new HttpError(409,'此产物已被外部修改，原文件已保留；请检查外部版本或重新导出。');return bytes;}
 app.get('/api/presentation-styles',async()=>({styles:await listStyles(workspaceRoot)}));
 for(const kind of['preview','logo']as const)app.get<{Params:{id:string;version:string}}>(`/api/presentation-styles/:id/:version/${kind}.png`,async(request,reply)=>{const style=await resolveStyle(workspaceRoot,request.params.id,request.params.version);return reply.type('image/png').send(createReadStream(kind==='logo'?style.logoOriginal:style.preview));});
 app.get<{Params:{id:string;version:string}}>('/api/presentation-styles/:id/:version/logo.svg',async(request,reply)=>{const style=await resolveStyle(workspaceRoot,request.params.id,request.params.version);return reply.type('image/svg+xml').header('Content-Security-Policy',"sandbox; default-src 'none'; img-src data:").send(createReadStream(style.logo));});
 app.get('/api/presentations', async () => {
  const unavailable = new Set<string>();
  const presentations = await store.list((id, error) => { unavailable.add(id); reportSkipped(id, error); });
  return { presentations, ...(unavailable.size ? { unavailable: [...unavailable] } : {}) };
 });
 app.post<{Body:Partial<PresentationDocument>&{sourceResourceIds?:string[]}}>('/api/presentations',async(request,reply)=>{
  const body=request.body??{},ids=body.sourceResourceIds??[];
  if(!Array.isArray(ids)||ids.length>200)throw new HttpError(400,'每份汇报最多可选 200 份材料。');
  const uniqueIds=[...new Set(ids.map(projectId))];
  await resolveStyle(workspaceRoot,body.styleId??'hzau-clean',body.styleVersion??'1.0.0');
  const file=await store.create(body,uniqueIds,(directory,resourceId)=>sourceFromInput(workspaceRoot,directory,{resourceId},options.resourceFile,options.readingText));
  if(isPortable(workspaceRoot)&&file.document.topicId)await options.linkTopic?.(file.document.id,file.document.topicId);
  return reply.code(201).send(file);
 });
 app.get<{Params:{id:string}}>('/api/presentations/:id',request=>store.read(request.params.id));
 app.put<{Params:{id:string};Body:{document:PresentationDocument;expectedHash:string}}>('/api/presentations/:id',async request=>{const body=request.body??{};await resolveStyle(workspaceRoot,body.document?.styleId,body.document?.styleVersion);return store.save(request.params.id,body.document,body.expectedHash);});
 app.post<{Params:{id:string};Body:Record<string,any>}>('/api/presentations/:id/sources',async request=>{const file=await current(request.params.id,request.body?.expectedHash),source=await sourceFromInput(workspaceRoot,await store.root(file.document.id),request.body??{},options.resourceFile,options.readingText);return store.save(file.document.id,{...file.document,sources:[...file.document.sources,source]},file.hash,{allowSources:true});});
 app.delete<{Params:{id:string;sourceId:string};Body:{expectedHash:string}}>('/api/presentations/:id/sources/:sourceId',async request=>{const file=await current(request.params.id,request.body?.expectedHash),source=file.document.sources.find(s=>s.id===request.params.sourceId);if(!source)throw new HttpError(404,'材料不存在。');if(file.document.slides.some(s=>s.sourceIds.includes(source.id)||s.blocks.some(b=>b.sourceIds?.includes(source.id)||source.assetId&&b.assetId===source.assetId)))throw new HttpError(409,'该材料仍被大纲页面引用，请先移除相关页面或来源标注。');return store.save(file.document.id,{...file.document,sources:file.document.sources.filter(s=>s.id!==source.id)},file.hash,{allowSources:true});});
 app.post<{Params:{id:string};Querystring:{expectedHash?:string}}>('/api/presentations/:id/sources/upload',async request=>{const file=await current(request.params.id,request.query.expectedHash),part=await request.file({limits:{fileSize:50*1024*1024,files:1}});if(!part)throw new HttpError(400,'请选择材料文件。');const bytes=await part.toBuffer();if(part.file.truncated)throw new HttpError(413,'单个材料不能超过 50 MB。');const source=await snapshotBuffer(await store.root(file.document.id),part.filename,bytes);return store.save(file.document.id,{...file.document,sources:[...file.document.sources,source]},file.hash,{allowSources:true});});
 app.get<{Params:{id:string;assetId:string}}>('/api/presentations/:id/assets/:assetId',async(request,reply)=>{projectId(request.params.assetId);const{document}=await store.read(request.params.id),source=document.sources.find(s=>s.assetId===request.params.assetId);if(!source)throw new HttpError(404,'材料资产不存在。');const filename=await assertNoSymlinks(await store.root(request.params.id),'assets/'+request.params.assetId);if(hash(await fs.readFile(filename))!==source.hash)throw new HttpError(409,'材料资产已被外部修改。');return reply.type(assetMime(filename)).header('Content-Security-Policy',"sandbox; default-src 'none'").send(createReadStream(filename));});
 app.post<{Params:{id:string};Body:Record<string,any>}>('/api/presentations/:id/outline',request=>start(request.params.id,'outline',request.body));
 app.post<{Params:{id:string;slideId:string};Body:Record<string,any>}>('/api/presentations/:id/slides/:slideId/regenerate',request=>{if(typeof request.body?.instruction!=='string'||!request.body.instruction.trim()||request.body.instruction.length>10000)throw new HttpError(400,'请填写不超过 10000 字的页面修改要求。');return start(request.params.id,'slide',{...request.body,slideId:request.params.slideId});});
 app.post<{Params:{id:string};Body:Record<string,any>}>('/api/presentations/:id/export',request=>start(request.params.id,'export',request.body));
 app.get<{Params:{id:string}}>('/api/presentations/:id/jobs',async request=>({jobs:await store.jobs(request.params.id, error => reportSkipped(request.params.id, error))}));
 app.get<{Params:{id:string;jobId:string}}>('/api/presentations/:id/jobs/:jobId',request=>store.job(request.params.id,request.params.jobId));
 app.post<{Params:{id:string;jobId:string}}>('/api/presentations/:id/jobs/:jobId/cancel',async request=>{const job=await store.job(request.params.id,request.params.jobId),entry=active.get(job.id);if(entry){entry.controller.abort(new Error('用户取消任务。'));await entry.promise;return store.job(job.presentationId,job.id);}return job;});
 app.get<{Params:{id:string;jobId:string}}>('/api/presentations/:id/jobs/:jobId/download',async(request,reply)=>{const job=await store.job(request.params.id,request.params.jobId);if(job.kind!=='export'||job.status!=='succeeded'||!job.downloadUrl)throw new HttpError(409,'此任务尚无可下载的成功产物。');const bytes=await verifiedArtifact(request.params.id,job.id,'presentation.pptx');return reply.type('application/vnd.openxmlformats-officedocument.presentationml.presentation').header('Content-Disposition',`attachment; filename="${job.presentationId}.pptx"`).send(bytes);});
 app.get<{Params:{id:string;jobId:string;page:string}}>('/api/presentations/:id/jobs/:jobId/previews/:page.svg',async(request,reply)=>{const job=await store.job(request.params.id,request.params.jobId);if(job.kind!=='export'||job.status!=='succeeded')throw new HttpError(409,'预览尚未生成。');if(!/^\d{1,3}$/.test(request.params.page))throw new HttpError(400,'页码无效。');const bytes=await verifiedArtifact(request.params.id,job.id,`slide-${Number(request.params.page)}.svg`);return reply.type('image/svg+xml').header('Content-Security-Policy',"sandbox; default-src 'none'; img-src data:").send(bytes);});
 app.get<{Params:{id:string;slideId:string};Querystring:{expectedHash?:string}}>('/api/presentations/:id/slides/:slideId/preview.svg',async(request,reply)=>{
  const{document}=request.query.expectedHash===undefined?await store.read(request.params.id):await current(request.params.id,request.query.expectedHash);
  const index=document.slides.findIndex(slide=>slide.id===request.params.slideId);
  if(index<0)throw new HttpError(404,'页面不存在。');
  const layout=layoutSlide(document,document.slides[index],index);
  const assetIds=layout.items.flatMap(item=>item.kind==='image'?[item.assetId]:[]);
  const [inline,frame]=await Promise.all([
   assetIds.length?inlinePreviewImages(await store.root(document.id),document,assetIds):{},
   readPreviewFrame(workspaceRoot,document.styleId,document.styleVersion,layout.kind),
  ]);
  return reply.type('image/svg+xml').header('Content-Security-Policy',"sandbox; default-src 'none'; img-src data:").send(layoutSvg(layout,inline,frame));
 });
 return{busy:()=>active.size>0||preparing.size>0,async checkpoint(){await Promise.all([...preparing]);await Promise.all([...active.values()].map(e=>e.promise));},async close(){closing=true;for(const entry of active.values())entry.controller.abort(new Error('服务关闭，任务取消。'));await Promise.allSettled([...preparing]);for(const entry of active.values())entry.controller.abort(new Error('服务关闭，任务取消。'));await Promise.allSettled([...active.values()].map(e=>e.promise));}};
}
