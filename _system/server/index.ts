import { internalRoot, workspaceManifest, topicDirectory, workspaceKey } from './layout.ts';
import { claimWorkbench } from './plugin/coordination.ts';
import { registerHostHandoff } from './plugin/host-handoff.ts';
import { attachPluginWriter } from './plugin/workbench.ts';
import {registerReadingRoutes} from './workspace/reading';
import {registerReadingCardRoutes} from './workspace/reading-cards';
import {registerReadingProcessingRoutes} from './workspace/reading-processing';
import {registerBilingualRoutes} from './workspace/bilingual';
import {registerDevSyncRoutes} from './dev-sync';
import {registerTopicNotebookRoutes} from './workspace/topic-notebook';
import {registerResearchInferenceRoutes} from './research-inference';
import Fastify, {type FastifyReply} from 'fastify';
import {registerProjectImportRoutes}from'./project-imports';
import staticPlugin from '@fastify/static';
import multipart from '@fastify/multipart';
import { watchDirectoryTree } from './fs-watch.ts';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tectonicExecutable } from './platform';
import type { ServerResponse } from 'node:http';
import type { BuildService, Project, WorkspaceEvent } from '../shared/types.ts';
import { createBuildService } from './builds.ts';
import { HttpError, assertNoSymlinks, relativePath, registeredRoot } from './security.ts';
import { createProject, getProject, listProjects, patchProject, type NewPaper } from './projects.ts';
import { createDirectory, document, listFiles, saveDocument, search, upload } from './files.ts';
import { entryVersion, renameEntry, type RenameInput } from './rename-entry.ts';
import { checkpoint, diff, history, restore } from './history.ts';
import { createReview, listReviews, updateReview } from './reviews.ts';
import { registerAiRoutes, type AiOptions } from './ai.ts';
import {registerEditorSessionRoutes} from './agents/editor-barrier';
import {withProjectMutation} from './storage';
import { registerAnnotationRoutes } from './annotations.ts';
import { registerReferenceRoutes } from './references.ts';
import { registerCompareRoutes } from './compare.ts';
import { registerBackupRoutes, recoverPendingRestore } from './backups.ts';
import { registerSyncRoutes } from './synctex.ts';
import { registerConferenceRoutes } from './conferences.ts';
import {registerAnalysisRoutes} from './workspace/analysis-routes.ts';
import {registerKnowledgeGraphRoutes} from './workspace/knowledge-graph-routes.ts';
import { registerWorkspaceRoutes } from './workspace/index';
import { registerPresentationRoutes } from './presentations/index';

export interface AppOptions { externalHarness?: boolean; pluginOwner?: boolean; workspaceRoot?: string; buildService?: BuildService; watch?: boolean; exitOnShutdown?: boolean; ai?: AiOptions; desktop?: { revealFile:(filename:string)=>Promise<void>; restart:()=>Promise<void> } }
const defaultRoot = fileURLToPath(new URL('../../', import.meta.url));
const mimeTypes: Record<string,string> = { '.json': 'application/json; charset=utf-8', '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.tex': 'text/plain; charset=utf-8', '.bib': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8' };
export async function createApp(options: AppOptions = {}) {
  const workspaceRoot = path.resolve(options.workspaceRoot ?? process.env.WORKBENCH_ROOT ?? defaultRoot);
  const owner = (options.pluginOwner ?? options.exitOnShutdown) ? await claimWorkbench(workspaceRoot) : undefined;
  try {
    return await assembleApp(options, workspaceRoot, owner);
  } catch (error) {
    await owner?.close();
    throw error;
  }
}

async function assembleApp(options:AppOptions, workspaceRoot:string, owner?:Awaited<ReturnType<typeof claimWorkbench>>) {
  const manifest = workspaceManifest(workspaceRoot);
  const portable = !!manifest;
  const sessionKey = workspaceKey(workspaceRoot);
  const externalHarness = portable || (options.externalHarness ?? (process.env.ECHOPAPER_EXTERNAL_HARNESS === '1'));
  const ai = {...options.ai, externalHarness};
  await recoverPendingRestore(workspaceRoot);
  const app = Fastify({ logger: process.env.WORKBENCH_LOG === '1', bodyLimit: 5 * 1024 * 1024, requestTimeout: 0 });
  if (owner) app.addHook('onClose', async () => owner.close());
  const clients = new Set<ServerResponse>();
  const emit = (event: WorkspaceEvent) => { const data = `data: ${JSON.stringify(event)}\n\n`; for (const client of clients) { try { client.write(data); } catch { clients.delete(client); } } };
  const builds = options.buildService ?? createBuildService({ workspaceRoot, emit });
  let workspaceLocked = () => false;
  const fileChanged = (id: string, changed: string) => {
    if (workspaceLocked()) return;
    emit({ type: 'file.changed', projectId: id, path: changed });
    if (changed === 'notes/pdf-annotations.json') { emit({ type: 'annotation.changed', projectId: id, path: changed }); return; }
    // File events synchronize editors and let build queries refresh staleness.
    // Even legacy projects with autoCompile=true only compile on explicit requests.
  };
  app.setErrorHandler((error, _request, reply) => {
    const failure = error as Error & { statusCode?: number; extra?: Record<string, unknown>; code?: string; expose?: boolean };
    const status = failure.statusCode ?? (failure.code === 'ENOENT' ? 404 : 500);
    if (status >= 500) console.error('[workbench]', error);
    reply.code(status >= 400 && status <= 599 ? status : 500).send({ error: status >= 500 && !failure.expose ? '服务器操作失败，请查看运行日志。' : failure.message, ...failure.extra });
  });
  app.addHook('onRequest', async (request,reply) => {
    let host: URL; try { host = new URL(`http://${request.headers.host ?? ''}`); } catch { return reply.code(403).send({error:'访问地址无效。'}); }
    if (!['127.0.0.1','localhost','[::1]'].includes(host.hostname)) return reply.code(403).send({error:'工作台仅允许本机地址访问。'});
    const requested = request.headers['x-echopaper-workspace'];
    if (requested !== undefined && requested !== sessionKey)
      return reply.code(409).send({error:'此页面所属的工作区已变化，请保留草稿并重新打开原工作区。'});
    if (!['GET','HEAD','OPTIONS'].includes(request.method) && request.headers.origin) {
      if (portable && !requested) return reply.code(409).send({error:'工作区已切换，请重新打开对应的页面。'});
      let origin: URL; try { origin = new URL(request.headers.origin); } catch { return reply.code(403).send({error:'请求来源无效。'}); }
      if (!['http:','https:'].includes(origin.protocol) || origin.host !== host.host) return reply.code(403).send({error:'不允许其他网页修改本地论文。'});
    }
    reply.header('X-Content-Type-Options','nosniff').header('Referrer-Policy','same-origin');
    if (request.url.startsWith('/api/')) reply.header('Cache-Control','no-store');
  });
  await app.register(multipart, { limits: { fileSize: 50 * 1024 * 1024, files: 1 } });
  app.get('/api/health', async () => ({ ok: true, workspaceRoot, pid: process.pid,...(manifest?{workspaceId:manifest.workspaceId,layoutVersion:2}:{}),capabilities:{externalHarness,agentTasks:!externalHarness,agentConversations:!externalHarness,agentEventPurposes:!externalHarness,chatLifecycle:!externalHarness,...(!externalHarness ? {modelConfigVersion:2} : {}),isolatedTranslation:true,academicWorkspace:true,presentations:true,researchProgressAmendment:true,researchInference:!externalHarness,researchCalendar:true} }));
  if (!externalHarness && !options.desktop && process.env.ECHOPAPER_DEV_SYNC === '1') registerDevSyncRoutes(app, workspaceRoot);
  app.get('/api/settings', async () => ({ compiler: tectonicExecutable(), workspaceRoot }));
  let readingResource:((id:string)=>Promise<unknown>)|undefined;
  const registry=await registerAiRoutes(app, workspaceRoot, {...ai,validateResource:async id=>{if(!readingResource)throw new Error('资料服务尚未就绪');return readingResource(id);},onChanged:(purpose)=>{options.ai?.onChanged?.(purpose);emit({type:'ai.config.changed',projectId:'',purpose});}});
  if (externalHarness) registerHostHandoff(app,workspaceRoot);
  registerEditorSessionRoutes(app,workspaceRoot,emit);
  let workspaceRef:Awaited<ReturnType<typeof registerWorkspaceRoutes>>|undefined;
  const agents=externalHarness ? undefined : await (await import('./agents/routes')).registerAgentRoutes(app,workspaceRoot,{registry,builds,emit,ai:options.ai,getWorkspace:()=>workspaceRef});
  const workspace=await registerWorkspaceRoutes(app,workspaceRoot,{watch:options.watch,onEvent:emit} as {watch?:boolean;onEvent?:(event:WorkspaceEvent)=>void});
  workspaceRef=workspace;
  readingResource=workspace.resourceFile;
  registerReadingRoutes(app,workspaceRoot,workspace);
  registerReadingCardRoutes(app,workspaceRoot,workspace);
  const bilingual=registerBilingualRoutes(app,workspaceRoot,workspace);
  const readingProcessing=await registerReadingProcessingRoutes(app,workspaceRoot,workspace,registry,bilingual,{
    translate: async (resourceId, sourceId, text, signal) => (await registry.translateSelection(
      { resourceId, sourceId, text, target: 'zh-CN', source: 'pdf' }, signal,
    )).text,
  });
  registerTopicNotebookRoutes(app,workspaceRoot,async id=>workspace.hasTopic(id));
  if (!externalHarness) registerResearchInferenceRoutes(app,workspaceRoot,registry,workspace,options.ai);
  const literatureAnalysis=registerAnalysisRoutes(app,workspaceRoot,{workspace,registry,ai});
  registerKnowledgeGraphRoutes(app,workspaceRoot,workspace,{externalHarness});
  app.addHook('onClose',async()=>{literatureAnalysis.close();});
  const presentations=await registerPresentationRoutes(app,workspaceRoot,{linkTopic:workspace.linkCreatedPresentation,registry,ai,resourceFile:workspace.resourceFile,readingText:workspace.readingText});
  if (portable) app.post<{Params:{id:string}}>('/api/workspace/topics/:id/reveal',async request=>{
    const id=request.params.id;
    if (!workspace.topics().some(topic=>topic.id===id)) throw new HttpError(404,'未找到科研项目。');
    const directory=topicDirectory(workspaceRoot,id);
    if (options.desktop) await options.desktop.revealFile(directory);
    else if (process.platform==='darwin') await promisify(execFile)('/usr/bin/open',[directory]);
    else if (process.platform==='win32') await promisify(execFile)('explorer.exe',[directory]);
    else await promisify(execFile)('xdg-open',[directory]);
    return {revealed:true};
  });
  app.post<{Params:{id:string}}>('/api/workspace/resources/:id/reveal',async request=>{
    const resource=await workspace.resourceFile(request.params.id);
    if (options.desktop) await options.desktop.revealFile(resource.filename);
    else if (process.platform === 'darwin') await promisify(execFile)('/usr/bin/open', ['-R',resource.filename]);
    else if (process.platform === 'win32') await promisify(execFile)('explorer.exe', ['/select,' + resource.filename]);
    else await promisify(execFile)('xdg-open', [path.dirname(resource.filename)]);
    return {revealed:true};
  });
  await registerAnnotationRoutes(app, workspaceRoot, builds, emit);
  await registerReferenceRoutes(app, workspaceRoot, workspace);
  await registerCompareRoutes(app, workspaceRoot, builds);
  if (agents) {
    const {registerChatRoutes}=await import('./chats.ts');
    await registerChatRoutes(app, workspaceRoot, emit,{conversationBusy:(projectId,conversationId)=>agents.conversationBusy(projectId,conversationId)});
  }
  const backupState = await registerBackupRoutes(app, workspaceRoot, builds, emit,{agentsBusy:()=>readingProcessing.busy()||agents?.busy()||workspace.busy()||presentations.busy()||literatureAnalysis.busy(),prepareAgentBackup:async()=>{await readingProcessing.checkpoint();await literatureAnalysis.checkpoint();await agents?.checkpointForBackup();await workspace.checkpoint();await presentations.checkpoint();},afterWorkspaceRestore:async()=>{await readingProcessing.close(false);await workspace.close();await presentations.close();},restart:options.desktop?.restart});
  workspaceLocked = backupState.isLocked;
  if (owner) attachPluginWriter(app, workspaceRoot, builds, owner, fileChanged, workspace,
    projectId=>emit({type:'project.changed',projectId}));
  await registerProjectImportRoutes(app,workspaceRoot,emit,workspace);
  await registerSyncRoutes(app, workspaceRoot, builds);
  await registerConferenceRoutes(app, internalRoot(workspaceRoot));
  app.get<{Querystring:{withTopics?:string;paperId?:string}}>('/api/projects', async request => ({
    projects: await listProjects(workspaceRoot,request.query.paperId),
    ...(request.query.withTopics==='1' ? {paperTopics:workspace.paperTopics()} : {}),
  }));
  app.get<{Params:{id:string}}>('/api/projects/:id', async request => getProject(workspaceRoot,request.params.id));
  app.post<{ Body: NewPaper }>('/api/projects', async (request,reply) => { const project = await createProject(workspaceRoot,request.body ?? {},undefined,workspace); emit({type:'project.changed',projectId:project.id}); return reply.code(201).send(project); });
  app.patch<{Params:{id:string};Body:Partial<Project>}>('/api/projects/:id', async request => { const project = await patchProject(workspaceRoot,request.params.id,request.body ?? {}); emit({type:'project.changed',projectId:project.id}); return project; });
  app.get<{Params:{id:string}}>('/api/projects/:id/files', async request => ({ files: await listFiles(await registeredRoot(workspaceRoot,request.params.id)) }));
  app.post<{Params:{id:string};Body:{path:string;expectedHash:null}}>('/api/projects/:id/directories',async request=>{const body=request.body??{};const result=await createDirectory(await registeredRoot(workspaceRoot,request.params.id),body.path,body.expectedHash);fileChanged(request.params.id,result.path);return result;});
  app.get<{Params:{id:string};Querystring:{path:string}}>('/api/projects/:id/file', async request => document(await registeredRoot(workspaceRoot,request.params.id),request.query.path));
  app.put<{Params:{id:string};Body:{path:string;content:string;expectedHash:string|null;provenance?:unknown;expectedProvenanceHash?:unknown}}>('/api/projects/:id/file', async request => { const body = request.body ?? {}; const result = await saveDocument(await registeredRoot(workspaceRoot,request.params.id),body.path,body.content,body.expectedHash,undefined,body.provenance,body.expectedProvenanceHash); fileChanged(request.params.id,result.path); return result; });
  app.get<{Params:{id:string};Querystring:{path:string}}>('/api/projects/:id/files/rename', async request =>
    entryVersion(await registeredRoot(workspaceRoot, request.params.id), request.query.path));
  app.post<{Params:{id:string};Body:RenameInput}>('/api/projects/:id/files/rename', async request => {
    const {id} = request.params;
    const body = request.body ?? {};
    const result = await renameEntry(workspaceRoot, id, body);
    fileChanged(id, body.from);
    fileChanged(id, result.path);
    if (result.project) emit({type:'project.changed',projectId:id});
    return result;
  });
  app.get<{Params:{id:string};Querystring:{path:string}}>('/api/projects/:id/raw', async (request,reply) => {
    const relative=relativePath(request.query.path); if (relative.split('/').some(part=>part.startsWith('.')) || relative==='project.json' || ['build','submissions'].includes(relative.split('/')[0])) throw new HttpError(403,'此文件不在预览区内。');
    const file = await assertNoSymlinks(await registeredRoot(workspaceRoot,request.params.id),relative); if (!(await fs.stat(file)).isFile()) throw new HttpError(400,'请选择文件。');
    reply.header('X-Content-Type-Options','nosniff');
    if (path.extname(file).toLowerCase()==='.json') reply.header('Content-Disposition',`inline; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`);
    if (path.extname(file).toLowerCase()==='.svg') reply.header('Content-Security-Policy',"sandbox; default-src 'none'; img-src data:");
    return reply.type(mimeTypes[path.extname(file).toLowerCase()] ?? 'application/octet-stream').send(createReadStream(file));
  });
  app.post<{Params:{id:string};Querystring:{directory?:string}}>('/api/projects/:id/upload', async request => { const root=await registeredRoot(workspaceRoot,request.params.id); const part=await request.file(); if (!part) throw new HttpError(400,'请选择上传文件。'); const buffer=await part.toBuffer(); const file=await upload(root,request.query.directory ?? 'manuscript',part.filename,buffer); fileChanged(request.params.id,file); return {path:file}; });
  app.get<{Params:{id:string};Querystring:{q?:string}}>('/api/projects/:id/search', async request => ({ results: await search(await registeredRoot(workspaceRoot,request.params.id),request.query.q ?? '') }));
  app.get<{Params:{id:string}}>('/api/projects/:id/builds', async request => { await registeredRoot(workspaceRoot,request.params.id); return {builds:await builds.list(request.params.id)}; });
  app.post<{Params:{id:string};Body:{targetId:string}}>('/api/projects/:id/builds', async request => { await registeredRoot(workspaceRoot,request.params.id); return builds.request(request.params.id,request.body?.targetId); });
  app.get<{Params:{id:string}}>('/api/builds/:id', async request => builds.get(request.params.id));
  app.post<{Params:{id:string}}>('/api/builds/:id/cancel', async request => builds.cancel(request.params.id));
  app.get<{Params:{id:string;name:string}}>('/api/builds/:id/artifacts/:name', async (request,reply) => { const file=await builds.artifact(request.params.id,request.params.name); return reply.type(mimeTypes[path.extname(file).toLowerCase()] ?? 'application/octet-stream').send(createReadStream(file)); });
  app.get('/api/events', (_request,reply) => {
    reply.hijack(); reply.raw.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache','Connection':'keep-alive','X-Accel-Buffering':'no'}); reply.raw.write(': connected\n\n'); clients.add(reply.raw);
    const heartbeat=setInterval(()=>{ if (!reply.raw.destroyed) reply.raw.write(': heartbeat\n\n'); },15000); heartbeat.unref();
    reply.raw.on('close',()=>{ clearInterval(heartbeat); clients.delete(reply.raw); });
  });
  app.get<{Params:{id:string}}>('/api/projects/:id/history', async request => ({history:await history(await registeredRoot(workspaceRoot,request.params.id))}));
  app.post<{Params:{id:string};Body:{message?:string;paths?:string[]}}>('/api/projects/:id/checkpoints', async request => { const body=request.body??{}; if (body.message !== undefined && typeof body.message !== 'string') throw new HttpError(400,'版本说明无效。'); if (body.paths !== undefined && (!Array.isArray(body.paths) || body.paths.length>100 || body.paths.some(path=>typeof path!=='string')) ) throw new HttpError(400,'版本文件列表无效。'); const entry=await checkpoint(await registeredRoot(workspaceRoot,request.params.id),body.message || '保存版本',body.paths); emit({type:'history.changed',projectId:request.params.id}); return entry; });
  app.get<{Params:{id:string};Querystring:{path:string;ref?:string}}>('/api/projects/:id/diff', async request => ({diff:await diff(await registeredRoot(workspaceRoot,request.params.id),request.query.path,request.query.ref)}));
  app.post<{Params:{id:string};Body:{path:string;ref:string}}>('/api/projects/:id/restore', async request => {
    const root = await registeredRoot(workspaceRoot, request.params.id);
    const { path: restoredPath, ref } = request.body ?? {};
    await restore(root, restoredPath, ref);
    fileChanged(request.params.id, restoredPath);
    emit({type:'history.changed',projectId:request.params.id});
    try { return await document(root, restoredPath); }
    catch (error) {
      if (error instanceof HttpError && [413, 415].includes(error.statusCode)) return { path: restoredPath, restored: true };
      throw error;
    }
  });
  app.get<{Params:{id:string}}>('/api/projects/:id/reviews', async request => ({rounds:await listReviews(workspaceRoot,request.params.id)}));
  app.post<{Params:{id:string};Body:{label?:string}}>('/api/projects/:id/reviews', async request => { const result=await createReview(workspaceRoot,request.params.id,request.body?.label); emit({type:'review.changed',projectId:request.params.id}); emit({type:'project.changed',projectId:request.params.id}); return result; });
  app.put<{Params:{id:string;roundId:string};Body:{items:unknown;expectedHash:string}}>('/api/projects/:id/reviews/:roundId', async request => {
    const { id, roundId } = request.params;
    const root = await registeredRoot(workspaceRoot, id);
    const result = await withProjectMutation(root, () => updateReview(workspaceRoot, id, roundId, request.body?.items, request.body?.expectedHash));
    emit({type:'review.changed', projectId:id});
    if (!result.needsSourceSync) fileChanged(id, `reviews/${roundId}/response/responses.tex`);
    return result;
  });
  app.get<{Params:{id:string}}>('/api/projects/:id/submissions', async request => { await registeredRoot(workspaceRoot,request.params.id); return {submissions:await builds.listSubmissions(request.params.id)}; });
  app.post<{Params:{id:string};Body:{targetId:string}}>('/api/projects/:id/submissions', async request => { await registeredRoot(workspaceRoot,request.params.id); return builds.createSubmission(request.params.id,request.body?.targetId); });
  app.get<{Params:{id:string;submissionId:string}}>('/api/projects/:id/submissions/:submissionId/download', async (request,reply) => { await registeredRoot(workspaceRoot,request.params.id); const file=await builds.submissionArtifact(request.params.id,request.params.submissionId); return reply.type('application/zip').header('Content-Disposition',`attachment; filename="${path.basename(file).replace(/[^A-Za-z0-9._-]/g,'_')}"`).send(createReadStream(file)); });
  app.post('/api/shutdown', async (_request,reply) => {
    reply.code(202).send({ok:true});
    setTimeout(()=>{
      const closing=app.close();
      if(options.exitOnShutdown)void closing.finally(()=>process.exit(0));
    },50).unref();
  });
  const dist=path.resolve(process.env.WORKBENCH_DIST_DIR || (portable ? fileURLToPath(new URL('../dist/',import.meta.url)) : path.join(workspaceRoot,'_system','dist')));
  const index=path.join(dist,'index.html');
  async function sendIndex(reply:FastifyReply) {
    if(await fs.stat(index).then(s=>s.isFile()).catch(()=>false)){
      reply.header('Cache-Control','no-store').type('text/html; charset=utf-8');
      if (!externalHarness) return reply.send(createReadStream(index));
      const html=await fs.readFile(index,'utf8');
      const marker='<meta name="echopaper-harness" content="external">'+
        '<meta name="echopaper-workspace" content="'+sessionKey+'">'+
        (portable?'<meta name="echopaper-layout" content="2">':'');
      return reply.send(/<head\b[^>]*>/i.test(html)
        ? html.replace(/<head\b[^>]*>/i, head => head + marker)
        : marker + html);
    }
    return reply.code(503).type('text/plain; charset=utf-8').send('网页尚未构建。请在 _system 中运行 npm run build。');
  }
  for(const url of ['/','/index.html'])app.get(url,(_request,reply)=>sendIndex(reply));
  if(await fs.stat(dist).then(s=>s.isDirectory()).catch(()=>false))await app.register(staticPlugin,{
    root:dist,
    cacheControl:false,
    setHeaders(response,filename) {
      // Only Vite's content-versioned assets survive upgrades without revalidation.
      const hashed=path.dirname(filename)===path.join(dist,'assets') &&
        /-[a-zA-Z0-9_-]{8}\.(?:m?js|css|woff2?|ttf|otf|wasm|webp|png|jpe?g|svg)$/.test(path.basename(filename));
      response.setHeader('Cache-Control',hashed?'public, max-age=31536000, immutable':'public, max-age=0');
    },
  });
  app.setNotFoundHandler((request,reply) => {
    const [pathname]=request.url.split('?');
    if(pathname==='/api'||pathname.startsWith('/api/'))return reply.code(404).send({error:'接口不存在。'});
    if(!['GET','HEAD'].includes(request.method)||/^\/(assets|pdfjs|presentation-covers)(\/|$)/.test(pathname)){
      return reply.code(404).type('text/plain; charset=utf-8').send('文件不存在。');
    }
    return sendIndex(reply);
  });
  const papersRoot=portable?workspaceRoot:path.join(workspaceRoot,'papers');
  await fs.mkdir(papersRoot,{recursive:true});
  const watcher=options.watch===false ? null : watchDirectoryTree(papersRoot,{
    debounceMs:100,
    ignore:(relative)=>{const parts=relative.split('/').filter(Boolean); if (portable && parts[1]!=='写作') return true; return parts.some((part,index)=>part.startsWith('.') || (index>0 && ['build','submissions'].includes(part)));},
    onChange:(changedPaths)=>{
      for(const rel of changedPaths){
        const parts=rel.split('/').filter(Boolean);
        if(parts.length<2 || parts[0].startsWith('.'))continue;
        const [id,...rest]=portable?parts.slice(2):parts;
        if (!id || !rest.length) continue;
        if(rest.join('/')==='project.json')emit({type:'project.changed',projectId:id});
        else fileChanged(id,rest.join('/'));
      }
    },
  });
  app.addHook('preClose',async()=>{ for(const client of clients) client.end(); clients.clear(); await watcher?.close(); });
  app.addHook('onClose',async()=>{ await presentations.close();await workspace.close();await agents?.close(); await builds.close(); });
  return app;
}
const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  const app=await createApp({exitOnShutdown:true});
  const port=Number(process.env.WORKBENCH_PORT ?? 4173); if (!Number.isInteger(port) || port<1024 || port>65535) throw new Error('WORKBENCH_PORT must be between 1024 and 65535');
  await app.listen({host:'127.0.0.1',port});
  console.log(`Paper Workbench http://127.0.0.1:${port}`);
  for(const signal of ['SIGINT','SIGTERM'] as const) process.once(signal,()=>void app.close().then(()=>process.exit(0)));
}
