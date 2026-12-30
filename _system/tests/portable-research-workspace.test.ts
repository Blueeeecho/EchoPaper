import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import multipart from '@fastify/multipart';
import Fastify,{type FastifyInstance} from 'fastify';
import {PDFDocument} from 'pdf-lib';
import {prepareWorkspace} from '../scripts/workspace-layout.mjs';
import {topicDirectory} from '../server/layout.ts';
import {createProviderRegistry} from '../server/model-providers.ts';
import {registerPresentationRoutes} from '../server/presentations/routes.ts';
import {presentationStore} from '../server/presentations/store.ts';
import {hash} from '../server/storage.ts';
import {createAnalysisStore} from '../server/workspace/analysis.ts';
import {layoutStore} from '../server/workspace/document-layout.ts';
import {registerWorkspaceRoutes} from '../server/workspace/index.ts';
import {rootFile,type CatalogSourceRoot} from '../server/workspace/paths.ts';

async function fixture(t:test.TestContext,withPresentations=false){
  const base=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'portable-research-'));
  let root=path.join(base,'我的科研 新库');
  await fs.mkdir(root);
  root=await prepareWorkspace(root,{create:true});
  if(withPresentations){
    const styles=fileURLToPath(new URL('../../shared/presentation-styles',import.meta.url));
    await fs.cp(styles,path.join(root,'.echopaper','shared','presentation-styles'),{recursive:true});
  }
  let app:FastifyInstance;
  let service:Awaited<ReturnType<typeof registerWorkspaceRoutes>>;
  const close=async()=>{await app?.close();};
  async function open(){
    app=Fastify();
    await app.register(multipart);
    app.setErrorHandler((error,_request,reply)=>{
      reply.code((error as {statusCode?:number}).statusCode||500).send({error:(error as Error).message});
    });
    service=await registerWorkspaceRoutes(app,root,{watch:false,sourceBindingsDirectory:path.join(base,'host-bindings')});
    if(withPresentations){
      const registry=createProviderRegistry(root,{credentials:{read:async()=>'',write:async()=>{}}});
      const presentations=await registerPresentationRoutes(app,root,{registry,linkTopic:service.linkCreatedPresentation});
      app.addHook('onClose',()=>presentations.close());
    }
  }
  async function relocate(){
    await close();
    const destination=path.join(base,'研究库 新位置');
    await fs.rename(root,destination);
    root=destination;
    await open();
  }
  async function json(method:'GET'|'POST'|'PATCH'|'PUT',url:string,payload?:Record<string,unknown>,status=200){
    const response=await app.inject({method,url,payload});
    assert.equal(response.statusCode,status,response.body);
    return response.json();
  }
  async function upload(bytes:Buffer,topic?:{id:string;revision:number}){
    const query=new URLSearchParams({expectedHash:'null',...(topic?{topicId:topic.id,expectedRevision:String(topic.revision)}:{})});
    const response=await app.inject({
      method:'POST',url:`/api/workspace/resources/upload?${query}`,
      headers:{'content-type':'multipart/form-data; boundary=pdf'},
      payload:Buffer.concat([Buffer.from('--pdf\r\nContent-Disposition: form-data; name="file"; filename="paper.pdf"\r\nContent-Type: application/pdf\r\n\r\n'),bytes,Buffer.from('\r\n--pdf--\r\n')]),
    });
    assert.equal(response.statusCode,201,response.body);
    return response.json();
  }
  t.after(async()=>{await close();await fs.rm(base,{recursive:true,force:true});});
  await open();
  return {base,get root(){return root;},get service(){return service;},close,open,relocate,json,upload};
}

async function pdf(label:string){
  const document=await PDFDocument.create();
  document.setTitle(label);
  document.addPage().drawText(label);
  return Buffer.from(await document.save());
}

test('project folders, shared PDFs, research notes and reading caches follow stable IDs after rename and move',async t=>{
  const f=await fixture(t);
  const first=await f.json('POST','/api/workspace/topics',{title:'图推理 项目'},201);
  const second=await f.json('POST','/api/workspace/topics',{title:'检索研究'},201);
  assert.deepEqual(first.paperIds,[]);
  const project=topicDirectory(f.root,first.id);
  assert.equal(project,path.join(f.root,'图推理 项目'));
  const content=await pdf('Project reading');
  const attached=await f.upload(content,first);
  assert.equal(attached.root.path,path.join(project,'文献'));
  const resourceId=attached.resource.id;
  const linked=await f.upload(content,second);
  assert.equal(linked.resource.id,resourceId);
  assert.equal(linked.root.id,attached.root.id);
  assert.deepEqual(linked.topic.resourceIds,[resourceId]);
  await assert.rejects(fs.stat(path.join(topicDirectory(f.root,second.id),'文献')),{code:'ENOENT'});

  const shared=await f.upload(await pdf('Shared reading'));
  assert.equal(shared.root.path,path.join(f.root,'共享文献'));
  const sharedLinked=await f.json('PATCH',`/api/workspace/topics/${second.id}`,{expectedRevision:linked.topic.revision,resourceIds:[resourceId,shared.resource.id]});
  assert.equal(sharedLinked.resourceIds.length,2);
  await f.json('POST','/api/workspace/operations',{kind:'trash',rootId:shared.root.id,resourceId:shared.resource.id,expectedRevision:shared.resource.revision,expectedHash:shared.resource.hash},409);

  const notes=`/api/workspace/topics/${first.id}/notes`;
  const day='2026-12-20';
  const experiments=await f.json('POST',`${notes}/experiments`,{requestId:'first-experiment',expectedHash:null,day},201);
  const result=await f.json('POST',`${notes}/results`,{requestId:'first-result',expectedHash:null,day},201);
  const idea=await f.json('POST',`${notes}/ideation`,{requestId:'first-idea',expectedHash:null,day},201);
  assert.equal(idea.path,'图推理 项目/问题与选题/26_12_20.md');
  assert.equal(experiments.path,'图推理 项目/实验与结果/实验记录/26_12_20.md');
  assert.equal(result.path,'图推理 项目/实验与结果/论文证据/26_12_20.md');
  const saved=await f.json('PUT',`${notes}/experiments/${experiments.id}`,{expectedHash:experiments.hash,content:'# 实验记录\n\n已有原始记录。'});
  await f.json('PUT',`${notes}/experiments/${experiments.id}`,{expectedHash:experiments.hash,content:'另一次编辑'},409);
  const cache=layoutStore(f.root);
  const layout={version:1 as const,resourceId,sourceHash:attached.resource.hash,parsedAt:new Date().toISOString(),pageCount:1,costPages:1,pages:[]};
  await cache.writeLayout(layout);
  const analysis=await createAnalysisStore(f.root).save(first.id,[],null);
  assert.match(await fs.readFile(path.join(project,'.echopaper','文献分析','analysis.json'),'utf8'),new RegExp(first.id));

  const renamed=path.join(f.root,'已改名的科研项目');
  await fs.rename(project,renamed);
  assert.equal((await f.service.resourceFile(resourceId)).filename,path.join(renamed,'文献','paper.pdf'));
  assert.equal((await f.json('GET',`${notes}/experiments/${experiments.id}`)).path,'已改名的科研项目/实验与结果/实验记录/26_12_20.md');

  await f.relocate();
  const recovered=await f.service.resourceFile(resourceId);
  assert.deepEqual(await fs.readFile(recovered.filename),content);
  assert.equal(recovered.filename,path.join(f.root,'已改名的科研项目','文献','paper.pdf'));
  assert.equal((await f.json('GET',`${notes}/experiments/${experiments.id}`)).hash,saved.hash);
  assert.deepEqual(await layoutStore(f.root).readLayout(resourceId),layout);
  assert.equal((await createAnalysisStore(f.root).read(first.id)).hash,analysis.hash);
  assert.deepEqual((await f.json('GET',`/api/workspace/resources?topicId=${second.id}`)).resources.map((item:{id:string})=>item.id).sort(),[resourceId,shared.resource.id].sort());
  for(const name of ['materials','workspace','papers'])await assert.rejects(fs.stat(path.join(f.root,name)),{code:'ENOENT'});
});

test('external sources require local authorization after workspace relocation and keep source and resource IDs',async t=>{
  const f=await fixture(t);
  const topic=await f.json('POST','/api/workspace/topics',{title:'外部阅读'},201);
  const external=path.join(f.base,'外部资料');
  await fs.mkdir(external);
  await fs.writeFile(path.join(external,'evidence.md'),'# Source evidence');
  for(const directory of [f.root,topicDirectory(f.root,topic.id),path.join(f.root,'.echopaper'),f.base]){
    await f.json('POST','/api/workspace/roots',{path:directory},403);
  }
  const root=(await f.json('POST','/api/workspace/roots',{path:external},201));
  await f.service.checkpoint();
  const indexed=(await f.json('GET',`/api/workspace/resources?rootId=${root.id}`)).resources[0];
  await f.json('PATCH',`/api/workspace/topics/${topic.id}`,{expectedRevision:topic.revision,resourceIds:[indexed.id]});
  await f.close();
  const internals=path.join(f.root,'.echopaper','workspace');
  const catalogs=(await fs.readdir(internals)).filter(name=>name==='catalog.sqlite'||name==='catalog.json');
  assert.ok(catalogs.length);
  for(const name of catalogs)assert.equal((await fs.readFile(path.join(internals,name))).includes(Buffer.from(external)),false);
  await f.open();
  assert.equal((await f.service.resourceFile(indexed.id)).filename,path.join(external,'evidence.md'));

  await f.relocate();
  let current=(await f.json('GET','/api/workspace/roots')).roots[0];
  assert.equal(current.id,root.id);
  assert.equal(current.path,'');
  assert.equal(current.status,'offline');
  assert.equal(current.needsRelink,true);
  await assert.rejects(f.service.resourceFile(indexed.id),{statusCode:503});
  const moved=path.join(f.base,'新硬盘的资料');
  await fs.rename(external,moved);
  await f.json('PATCH',`/api/workspace/roots/${root.id}`,{expectedRevision:current.revision,path:f.root},403);
  await f.json('PATCH',`/api/workspace/roots/${root.id}`,{expectedRevision:current.revision,path:moved});
  await f.service.checkpoint();
  current=(await f.json('GET','/api/workspace/roots')).roots[0];
  assert.equal(current.id,root.id);
  assert.equal(current.path,moved);
  assert.equal(current.needsRelink,undefined);
  assert.equal((await f.service.resourceFile(indexed.id)).filename,path.join(moved,'evidence.md'));
  assert.deepEqual(f.service.topics()[0].resourceIds,[indexed.id]);
});

test('the migrated material source locator stays within a single project-owned directory',async t=>{
  const f=await fixture(t);
  const topic=await f.json('POST','/api/workspace/topics',{title:'Research material'},201);
  const directory=path.join(topicDirectory(f.root,topic.id),'资料','近一年顶会综述_20261111');
  await fs.mkdir(directory,{recursive:true});
  await fs.writeFile(path.join(directory,'README.md'),'literature summary');
  const source:CatalogSourceRoot={id:'material',label:'Materials',path:'',permission:'read',status:'ready',revision:1,scannedFiles:1,createdAt:new Date().toISOString(),location:{kind:'material',topicId:topic.id,folder:path.basename(directory)}};
  assert.equal(await rootFile(f.root,source,'README.md'),path.join(directory,'README.md'));
  source.location={kind:'material',topicId:topic.id,folder:'../写作'};
  await assert.rejects(rootFile(f.root,source,'README.md'),{statusCode:400});
  source.location={kind:'material',topicId:topic.id,folder:'one/two'};
  await assert.rejects(rootFile(f.root,source,'README.md'),{statusCode:400});
});

test('project and paper presentations retain frozen material and stable IDs when the workspace moves',async t=>{
  const f=await fixture(t,true);
  const topic=await f.json('POST','/api/workspace/topics',{title:'图推理汇报'},201);
  const project=topicDirectory(f.root,topic.id);
  const paper=path.join(project,'写作','one-paper');
  await fs.mkdir(paper,{recursive:true});
  await fs.writeFile(path.join(paper,'project.json'),JSON.stringify({id:'one-paper'}));
  const store=presentationStore(f.root);
  const asset='src-frozen.png',contents='frozen file bytes';
  const a=await store.create({title:'项目汇报',topicId:topic.id},['asset'],async (directory,id)=>{
    await fs.mkdir(path.join(directory,'assets'));
    await fs.writeFile(path.join(directory,'assets',asset),contents);
    return {id:'src-frozen',name:'Frozen figure',kind:'image',hash:hash(contents),text:'Frozen figure',assetId:asset,resourceId:id};
  });
  await f.service.linkCreatedPresentation(a.document.id,topic.id);
  const b=await f.json('POST','/api/presentations',{title:'论文汇报',paperId:'one-paper'},201);
  const c=await f.json('POST','/api/presentations',{title:'通用汇报'},201);
  assert.equal(b.document.topicId,topic.id);
  assert.equal(await store.root(a.document.id),path.join(project,'汇报',a.document.id));
  assert.equal(await store.root(b.document.id),path.join(project,'汇报',b.document.id));
  assert.equal(await store.root(c.document.id),path.join(f.root,'.echopaper','workspace','presentations',c.document.id));
  assert.deepEqual(f.service.topics()[0].presentationIds,[a.document.id,b.document.id]);
  assert.equal((await f.json('GET','/api/presentations')).presentations.length,3);

  const oldFile=await store.read(a.document.id);
  const oldRoot=await store.root(a.document.id);
  const global=path.dirname(await store.root(c.document.id));
  const duplicate=path.join(global,a.document.id);
  await fs.cp(oldRoot,duplicate,{recursive:true});
  await assert.rejects(store.read(a.document.id),{statusCode:409});
  await fs.rm(duplicate,{force:true,recursive:true});
  await f.relocate();
  const reopened=presentationStore(f.root);
  assert.equal((await reopened.read(a.document.id)).hash,oldFile.hash);
  assert.equal((await reopened.read(a.document.id)).storagePath,`图推理汇报/汇报/${a.document.id}/presentation.json`);
  assert.equal(await fs.readFile(path.join(await reopened.root(a.document.id),'assets',asset),'utf8'),contents);
});
