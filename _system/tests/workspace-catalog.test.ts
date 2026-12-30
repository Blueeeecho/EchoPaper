import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import Fastify from 'fastify';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {openCatalog} from '../server/workspace/catalog';
import {registerWorkspaceRoutes} from '../server/workspace/index';
import {registerTopicNotebookRoutes} from '../server/workspace/topic-notebook';

async function fixture(watch=false) {
  const directory=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'workspace-catalog-'));
  const root=path.join(directory,'app'),source=path.join(directory,'originals');
  await fs.mkdir(root);await fs.mkdir(source);await fs.mkdir(path.join(root,'papers'));
  const app=Fastify();app.setErrorHandler((error,_request,reply)=>{const known=error as Error&{statusCode?:number};return reply.code(known.statusCode||500).send({error:known.message});});
  const service=await registerWorkspaceRoutes(app,root,{watch});
  registerTopicNotebookRoutes(app,root,async id=>(await service.overview()).topics.some(topic=>topic.id===id));
  async function call(method:'GET'|'POST'|'PATCH',url:string,payload?:unknown,expected=200) {const response=await app.inject({method,url,payload:payload as any});assert.equal(response.statusCode,expected,response.body);return response.json();}
  async function settle(id:string) {for(let i=0;i<300;i++){const {roots}=await call('GET','/api/workspace/roots');const item=roots.find((r:any)=>r.id===id);if(item.status!=='scanning')return item;await new Promise(resolve=>setTimeout(resolve,10));}throw new Error('scan did not finish');}
  async function connect(directoryPath=source,permission='write') {const item=await call('POST','/api/workspace/roots',{path:directoryPath,label:'Originals',permission},201);await settle(item.id);return item;}
  return {directory,root,source,app,service,call,settle,connect,async close(){await service.close();await app.close();await fs.rm(directory,{recursive:true,force:true});}};
}

test('catalog starts empty and persists topic CAS edits without scanning the workspace',async()=>{
  const f=await fixture();try{
    assert.deepEqual((await f.call('GET','/api/workspace/overview')).roots,[]);
    const topic=await f.call('POST','/api/workspace/topics',{title:'Reasoning',description:'Evidence'},201);
    const edited=await f.call('PATCH',`/api/workspace/topics/${topic.id}`,{title:'Controlled reasoning',expectedRevision:topic.revision});
    assert.equal(edited.revision,topic.revision+1);
    await f.call('PATCH',`/api/workspace/topics/${topic.id}`,{title:'Stale edit',expectedRevision:topic.revision},409);
    await f.call('PATCH',`/api/workspace/topics/${topic.id}`,{resourceIds:['unknown'],expectedRevision:edited.revision},400);
    await f.service.checkpoint();assert.equal(f.service.busy(),false);
    assert.ok((await fs.readdir(path.join(f.root,'workspace'))).some(file=>file.startsWith('catalog.')));
    const other=Fastify();const reopened=await registerWorkspaceRoutes(other,f.root,{watch:false});
    try{assert.equal((await reopened.overview()).topics[0].title,'Controlled reasoning');}finally{await reopened.close();await other.close();}
  }finally{await f.close();}
});

test('resource index searches file names, text and tags, lists parents and validates topic associations',async()=>{
  const f=await fixture();try{
    await fs.mkdir(path.join(f.source,'folder'));await fs.writeFile(path.join(f.source,'folder','evidence.md'),'A falsifiable probability tree');await fs.writeFile(path.join(f.source,'top.txt'),'root document');
    const root=await f.connect();const all=await f.call('GET',`/api/workspace/resources?rootId=${root.id}`);assert.equal(all.total,3);
    const nested=all.resources.find((r:any)=>r.name==='evidence.md');assert.ok(nested.hash);
    const selection=await f.call('GET',`/api/workspace/resources?ids=${nested.id},unknown,${nested.id}`);
    assert.deepEqual(selection.resources.map((item:{id:string})=>item.id),[nested.id]);
    assert.equal((await f.call('GET','/api/workspace/resources?ids=unknown')).total,0);
    for(const ids of ['', 'id,,id',Array(201).fill('id').join(',')]){
      await f.call('GET','/api/workspace/resources?ids='+ids,undefined,400);
    }
    assert.equal((await f.call('GET',`/api/workspace/resources?rootId=${root.id}&path=`)).total,2);
    assert.equal((await f.call('GET',`/api/workspace/resources?rootId=${root.id}&path=folder`)).resources[0].id,nested.id);
    assert.equal((await f.call('GET','/api/workspace/resources?q=probability')).resources[0].id,nested.id);
    const tagged=await f.call('PATCH',`/api/workspace/resources/${nested.id}`,{tags:['baseline'],expectedRevision:nested.revision});
    await f.call('PATCH',`/api/workspace/resources/${nested.id}`,{tags:['stale'],expectedRevision:nested.revision},409);
    assert.equal((await f.call('GET','/api/workspace/resources?q=baseline')).resources[0].id,nested.id);
    const topic=await f.call('POST','/api/workspace/topics',{title:'Sampling',resourceIds:[nested.id]},201);
    assert.equal((await f.call('GET',`/api/workspace/resources?topicId=${topic.id}`)).resources[0].id,nested.id);
    assert.equal((await f.call('GET',`/api/workspace/resources/${nested.id}/text`)).content,'A falsifiable probability tree');
    assert.equal((await f.service.resourceFile(nested.id)).resource.revision,tagged.revision);
  }finally{await f.close();}
});

test('resource search reads indexed text without scanning the catalog for each row',async()=>{
  const f=await fixture();
  try{
    await Promise.all(Array.from({length:24},(_,i)=>fs.writeFile(path.join(f.source,`row-${i}.txt`),i===7?'needle-body-only':'ordinary content')));
    await f.connect();
    const rows=f.service.resourcesRef();
    const find=rows.find.bind(rows);
    let fullCatalogLookups=0;
    rows.find=((...args:Parameters<typeof find>)=>{fullCatalogLookups++;return find(...args);}) as typeof rows.find;
    const result=await f.call('GET','/api/workspace/resources?q=needle-body-only');
    assert.equal(result.total,1);
    assert.equal(result.resources[0].name,'row-7.txt');
    assert.equal(result.resources[0].searchMatch.source,'text');
    assert.equal(fullCatalogLookups,0);
  }finally{await f.close();}
});

test('rescan detects a same-size source replacement with the original modified time',async()=>{
  const f=await fixture();
  try{
    const filename=path.join(f.source,'evidence.md');
    const original='Unicorn evidence',updated='Dolphin evidence',old=new Date('2020-01-01T00:00:00Z');
    assert.equal(original.length,updated.length);
    await fs.writeFile(filename,original);await fs.utimes(filename,old,old);
    const root=await f.connect();
    const [first]=(await f.call('GET','/api/workspace/resources?q=unicorn')).resources;
    const {mtime}=await fs.stat(filename);
    await fs.writeFile(filename,updated);await fs.utimes(filename,mtime,mtime);
    await f.call('POST',`/api/workspace/roots/${root.id}/scan`,{},202);
    assert.equal((await f.settle(root.id)).status,'ready');
    assert.equal((await f.call('GET','/api/workspace/resources?q=unicorn')).total,0);
    const [found]=(await f.call('GET','/api/workspace/resources?q=dolphin')).resources;
    assert.equal(found.id,first.id);
    assert.equal(found.revision,first.revision+1);
    assert.notEqual(found.hash,first.hash);
    assert.deepEqual(await f.call('GET',`/api/workspace/resources/${first.id}/text`),{content:updated,hash:createHash('sha256').update(updated).digest('hex')});
  }finally{await f.close();}
});

test('a source changing during preview is never returned with another version hash',async t=>{
  const f=await fixture();
  try{
    const filename=path.join(f.source,'evidence.md');
    await fs.writeFile(filename,'Unicorn evidence');await f.connect();
    const [first]=(await f.call('GET','/api/workspace/resources')).resources;
    const open=fs.open;
    let changed=false;
    const mock=t.mock.method(fs,'open',async(...args:Parameters<typeof open>)=>{
      const handle=await open(...args);
      if(args[0]===filename&&!changed){
        const read=handle.read.bind(handle);
        handle.read=(async(...args:Parameters<typeof read>)=>{
          if(!changed){changed=true;await fs.writeFile(filename,'Dolphin evidence');}
          return read(...args);
        }) as typeof handle.read;
      }
      return handle;
    });
    try{await f.call('GET',`/api/workspace/resources/${first.id}/text`,undefined,409);}finally{mock.mock.restore();}
    assert.equal(changed,true);
    assert.deepEqual(await f.call('GET',`/api/workspace/resources/${first.id}/text`),{content:'Dolphin evidence',hash:createHash('sha256').update('Dolphin evidence').digest('hex')});
  }finally{await f.close();}
});

test('large PDFs retain first-page titles without title loading the entire file',async t=>{
  const f=await fixture();
  try{
    const filename=path.join(f.source,'large.pdf');
    const pdf=await PDFDocument.create(),page=pdf.addPage([600,800]),font=await pdf.embedFont(StandardFonts.Helvetica);
    const title='Reliable Evaluation of Research Projects';
    page.drawText(title,{x:60,y:725,size:18,font});
    const bytes=Buffer.from(await pdf.save());
    // Keep the original xref offsets and put a copy of its trailer at EOF.
    const trailer=bytes.subarray(bytes.lastIndexOf(Buffer.from('startxref')));
    const file=await fs.open(filename,'w');
    try{await file.write(bytes);await file.write(trailer,0,trailer.length,40*1024*1024);}finally{await file.close();}
    const open=fs.open;
    let rangeBytes=0,wholeReads=0;
    const mock=t.mock.method(fs,'open',async(...args:Parameters<typeof open>)=>{
      const handle=await open(...args);
      if(args[0]===filename){
        const read=handle.read.bind(handle),readFile=handle.readFile.bind(handle),createStream=handle.createReadStream.bind(handle);
        let hashing=false;
        handle.createReadStream=(...args)=>{hashing=true;return createStream(...args);};
        handle.read=(async(...args:Parameters<typeof read>)=>{
          const result=await read(...args);if(!hashing)rangeBytes+=result.bytesRead;return result;
        }) as typeof handle.read;
        handle.readFile=(async(...args:Parameters<typeof readFile>)=>{wholeReads++;return readFile(...args);}) as typeof handle.readFile;
      }
      return handle;
    });
    try{
      await f.connect();
      const [row]=(await f.call('GET','/api/workspace/resources')).resources;
      assert.equal(row.title,title);
      assert.ok(row.size>40*1024*1024);
      assert.equal(wholeReads,0);
      assert.ok(rangeBytes>0&&rangeBytes<=256*1024,`title-only range reads: ${rangeBytes}`);
      await f.call('GET',`/api/workspace/resources/${row.id}/text`,undefined,415);
    }finally{mock.mock.restore();}
  }finally{await f.close();}
});

test('replacing a PDF at the same path drops stale OCR metadata from list, detail and search',async()=>{
  const f=await fixture();
  try{
    const filename=path.join(f.source,'fixture.pdf');
    const writePdf=async(pages:number)=>{
      const pdf=await PDFDocument.create();
      for(let n=0;n<pages;n++)pdf.addPage();
      await fs.writeFile(filename,await pdf.save());
    };
    await writePdf(1);
    const source=await f.connect();
    const [original]=(await f.call('GET','/api/workspace/resources')).resources;
    const layoutDir=path.join(f.root,'workspace','reading-layout');
    await fs.mkdir(layoutDir,{recursive:true});
    await fs.writeFile(path.join(layoutDir,`${original.id}.json`),JSON.stringify({
      version:1,resourceId:original.id,sourceHash:original.hash,
      pages:[{layouts:[{type:'footer',text:'Published in ACL 2025.'}]}],
    }));
    await fs.writeFile(path.join(layoutDir,`${original.id}.analysis.json`),JSON.stringify({
      sourceHash:original.hash,
      blocks:[{type:'title',role:'doc_title',page:0,text:'A fixture title',translationKey:'fixture-title'}],
    }));
    await fs.writeFile(path.join(layoutDir,`${original.id}.translations.json`),JSON.stringify({'fixture-title':'测试论文标题'}));
    const [before]=(await f.call('GET','/api/workspace/resources')).resources;
    assert.equal(before.titleZh,'测试论文标题');
    assert.equal(before.venue,'ACL');
    assert.equal(before.year,'2025');
    await writePdf(2);
    await f.call('POST',`/api/workspace/roots/${source.id}/scan`,{},202);
    await f.settle(source.id);
    const [after]=(await f.call('GET','/api/workspace/resources')).resources;
    assert.equal(after.id,original.id);
    assert.notEqual(after.hash,original.hash);
    assert.equal(after.venue,undefined);
    assert.equal(after.year,undefined);
    assert.equal(after.titleZh,undefined);
    const detail=await f.call('GET',`/api/workspace/resources/${after.id}`);
    assert.equal(detail.venue,undefined);
    assert.equal((await f.call('GET','/api/workspace/resources?q=ACL')).total,0);
    await fs.writeFile(path.join(layoutDir,`${after.id}.json`),JSON.stringify({
      version:1,resourceId:after.id,sourceHash:after.hash,
      pages:[{layouts:[{type:'footer',text:'Published in ICML 2026.'}]}],
    }));
    const [reparsed]=(await f.call('GET','/api/workspace/resources')).resources;
    assert.equal(reparsed.venue,'ICML');
    assert.equal(reparsed.titleZh,undefined); // Old analysis is still on disk.
  }finally{await f.close();}
});

test('a blocked directory scan leaves saves responsive and drains during shutdown without publishing stale identities',async t=>{
  const f=await fixture();
  let release!:()=>void, entered!:()=>void;
  const scanBlocked=new Promise<void>(resolve=>{entered=resolve;}),resume=new Promise<void>(resolve=>{release=resolve;});
  try{
    await fs.writeFile(path.join(f.source,'before.md'),'fixture');
    const root=await f.connect();
    const item=(await f.call('GET',`/api/workspace/resources?rootId=${root.id}`)).resources[0];
    const readdir=fs.readdir;
    let first=true;
    t.mock.method(fs,'readdir',async(...args:Parameters<typeof readdir>)=>{
      const names=await readdir(...args);
      if(first&&args[0]===f.source){first=false;entered();await resume;}
      return names;
    });
    await f.call('POST',`/api/workspace/roots/${root.id}/scan`,{},202);
    await scanBlocked;
    const rename=async()=>{
      const topic=await f.call('POST','/api/workspace/topics',{title:'Save during scan',resourceIds:[item.id]},201);
      const tagged=await f.call('PATCH',`/api/workspace/resources/${item.id}`,{tags:['edited while scanning'],expectedRevision:item.revision});
      await f.call('POST','/api/workspace/operations',{kind:'move',rootId:root.id,resourceId:item.id,expectedRevision:tagged.revision,expectedHash:tagged.hash,destinationRootId:root.id,destinationPath:'after.md'},201);
      return topic;
    };
    const topic=await Promise.race([rename(),delay(1500,undefined,{ref:false}).then(()=>assert.fail('saves waited on directory scan'))]);
    assert.equal(f.service.busy(),true);
    const closing=f.service.close();
    await f.call('POST',`/api/workspace/roots/${root.id}/scan`,{},503);
    release();
    await closing;
    const {resources}=await f.call('GET',`/api/workspace/resources?rootId=${root.id}&topicId=${topic.id}`);
    assert.equal(resources.length,1);
    assert.equal(resources[0].id,item.id);
    assert.equal(resources[0].name,'after.md');
    assert.equal(resources[0].missing,false);
    assert.deepEqual(resources[0].tags,['edited while scanning']);
  }finally{release();await f.close();}
});

test('startup resumes an interrupted folder scan',async()=>{
 const f=await fixture(),other=Fastify();
 try{
  const root=await f.connect();
  await f.service.close();
  const catalog=await openCatalog(f.root);
  try{
   catalog.state.roots[0].status='scanning';
   await catalog.save();
  }finally{catalog.close();}
  await fs.writeFile(path.join(f.source,'pending.md'),'resume fixture');
  const reopened=await registerWorkspaceRoutes(other,f.root,{watch:false});
  await reopened.checkpoint();
  const info=await reopened.overview();
  assert.equal(info.roots.find(item=>item.id===root.id)?.status,'ready');
  assert.equal(info.resources[0].name,'pending.md');
 }finally{await other.close();await f.close();}
});

test('library categories return separate files and scoped counts before pagination',async()=>{
 const f=await fixture();try{
  await fs.mkdir(path.join(f.source,'cards'));
  await fs.writeFile(path.join(f.source,'paper.pdf'),'%PDF-invalid fixture');
  await fs.writeFile(path.join(f.source,'cards/B01.md'),'Shared keyword in a reading card');
  await fs.writeFile(path.join(f.source,'整体分析报告.md'),'Shared keyword in a synthesis');
  await fs.writeFile(path.join(f.source,'references.bib'),'@article{evidence,title={Shared keyword}}');
  await fs.writeFile(path.join(f.source,'library.csv'),'title\nShared keyword');
  const root=await f.connect();
  const expected={paper:1,note:1,summary:1,other:2};
  for(const group of ['paper','note','summary','other']){
   const page=await f.call('GET',`/api/workspace/resources?rootId=${root.id}&group=${group}&limit=1`);
   assert.equal(page.total,expected[group as keyof typeof expected]);
   assert.deepEqual(page.groupCounts,expected);assert.equal(page.resources.length,1);
   assert.ok(page.resources.every((item:any)=>item.kind==='file'));
  }
  const all=await f.call('GET','/api/workspace/resources');
  assert.equal(all.total,6);assert.ok(all.resources.some((item:any)=>item.kind==='directory'));
  const note=all.resources.find((item:any)=>item.name==='B01.md');
  const summary=all.resources.find((item:any)=>item.name==='整体分析报告.md');
  const topic=await f.call('POST','/api/workspace/topics',{title:'Categorized topic',resourceIds:[note.id,summary.id]},201);
  const scoped=await f.call('GET',`/api/workspace/resources?topicId=${topic.id}&group=summary&q=Shared`);
  assert.deepEqual(scoped.groupCounts,{paper:0,note:1,summary:1,other:0});
  assert.deepEqual(scoped.resources.map((item:any)=>item.id),[summary.id]);
  await f.call('GET','/api/workspace/resources?group=invalid',undefined,400);
 }finally{await f.close();}
});

test('offline roots retain resource metadata and recover on explicit rescan',async()=>{
  const f=await fixture();try{
    await fs.writeFile(path.join(f.source,'keep.md'),'not deleted');const root=await f.connect();const before=(await f.call('GET','/api/workspace/resources')).resources[0];
    await fs.rename(f.source,f.source+'-offline');await f.call('POST',`/api/workspace/roots/${root.id}/scan`,{},202);
    assert.equal((await f.settle(root.id)).status,'offline');const after=(await f.call('GET','/api/workspace/resources')).resources[0];assert.equal(after.id,before.id);assert.equal(after.missing,false);
    await fs.rename(f.source+'-offline',f.source);await f.call('POST',`/api/workspace/roots/${root.id}/scan`,{},202);assert.equal((await f.settle(root.id)).status,'ready');
    await fs.unlink(path.join(f.source,'keep.md'));await f.call('POST',`/api/workspace/roots/${root.id}/scan`,{},202);await f.settle(root.id);assert.equal((await f.call('GET','/api/workspace/resources')).resources[0].missing,true);
  }finally{await f.close();}
});

test('root registration rejects duplicates, overlaps, symlinks and managed subtrees',async()=>{
  const f=await fixture();try{
    await fs.mkdir(path.join(f.source,'child'));const root=await f.connect();
    for(const candidate of [f.source,path.join(f.source,'child')])await f.call('POST','/api/workspace/roots',{path:candidate,label:'Overlap',permission:'write'},409);
    for(const candidate of [path.join(f.root,'papers'),f.root,f.directory])await f.call('POST','/api/workspace/roots',{path:candidate,label:'Managed',permission:'write'},403);
    await fs.symlink(f.source,path.join(f.directory,'alias'));await f.call('POST','/api/workspace/roots',{path:path.join(f.directory,'alias'),permission:'read'},403);
    const changed=await f.call('PATCH',`/api/workspace/roots/${root.id}`,{permission:'read',expectedRevision:(await f.settle(root.id)).revision});assert.equal(changed.permission,'read');
    await f.call('PATCH',`/api/workspace/roots/${root.id}`,{label:'stale',expectedRevision:root.revision},409);
  }finally{await f.close();}
});

test('raw responses download active formats and never follow indexed symlinks',async()=>{
  const f=await fixture();try{
    await fs.writeFile(path.join(f.source,'page.html'),'<script>unsafe()</script>');await fs.symlink(path.join(f.source,'page.html'),path.join(f.source,'linked.txt'));await f.connect();
    const items=(await f.call('GET','/api/workspace/resources')).resources;assert.equal(items.length,1);
    const raw=await f.app.inject(`/api/workspace/resources/${items[0].id}/raw`);assert.equal(raw.statusCode,200);assert.match(raw.headers['content-disposition']||'',/^attachment/);assert.match(raw.headers['content-type']||'',/application\/octet-stream/);assert.equal(raw.headers['x-content-type-options'],'nosniff');
    await fs.unlink(path.join(f.source,'page.html'));await fs.symlink('/etc/passwd',path.join(f.source,'page.html'));await f.call('GET',`/api/workspace/resources/${items[0].id}/text`,undefined,403);
  }finally{await f.close();}
});

test('relink restores a missing identity after an external move and refuses active identities',async()=>{
  const f=await fixture();try{
    await fs.writeFile(path.join(f.source,'old.md'),'stable evidence');const root=await f.connect();const original=(await f.call('GET','/api/workspace/resources')).resources[0];
    const tagged=await f.call('PATCH',`/api/workspace/resources/${original.id}`,{tags:['retained'],expectedRevision:original.revision});const topic=await f.call('POST','/api/workspace/topics',{title:'Kept topic',resourceIds:[original.id]},201);
    await f.call('POST',`/api/workspace/resources/${original.id}/relink`,{rootId:root.id,path:'old.md',expectedRevision:tagged.revision},409);
    await fs.rename(path.join(f.source,'old.md'),path.join(f.source,'new.md'));await f.call('POST',`/api/workspace/roots/${root.id}/scan`,{},202);await f.settle(root.id);
    const missing=await f.call('GET',`/api/workspace/resources/${original.id}`);assert.equal(missing.missing,true);
    const linked=await f.call('POST',`/api/workspace/resources/${original.id}/relink`,{rootId:root.id,path:'new.md',expectedRevision:missing.revision});assert.equal(linked.id,original.id);assert.equal(linked.path,'new.md');assert.deepEqual(linked.tags,['retained']);
    assert.equal((await f.call('GET',`/api/workspace/resources?topicId=${topic.id}`)).resources[0].id,original.id);assert.equal((await f.call('GET','/api/workspace/resources')).resources.filter((r:any)=>r.path==='new.md').length,1);
  }finally{await f.close();}
});

test('relink rejects a differently edited or independently tagged target',async()=>{
  const f=await fixture();try{
    await fs.writeFile(path.join(f.source,'old.txt'),'original');const root=await f.connect(),original=(await f.call('GET','/api/workspace/resources')).resources[0];await fs.rename(path.join(f.source,'old.txt'),path.join(f.source,'new.txt'));await fs.writeFile(path.join(f.source,'new.txt'),'different');
    await f.call('POST',`/api/workspace/roots/${root.id}/scan`,{},202);await f.settle(root.id);let missing=await f.call('GET',`/api/workspace/resources/${original.id}`);await f.call('POST',`/api/workspace/resources/${original.id}/relink`,{rootId:root.id,path:'new.txt',expectedRevision:missing.revision},409);
    await fs.writeFile(path.join(f.source,'new.txt'),'original');await f.call('POST',`/api/workspace/roots/${root.id}/scan`,{},202);await f.settle(root.id);const target=(await f.call('GET','/api/workspace/resources')).resources.find((r:any)=>r.path==='new.txt');await f.call('PATCH',`/api/workspace/resources/${target.id}`,{tags:['independent'],expectedRevision:target.revision});missing=await f.call('GET',`/api/workspace/resources/${original.id}`);await f.call('POST',`/api/workspace/resources/${original.id}/relink`,{rootId:root.id,path:'new.txt',expectedRevision:missing.revision},409);assert.equal((await f.call('GET',`/api/workspace/resources/${target.id}`)).id,target.id);
  }finally{await f.close();}
});

test('repeated checkpoints and close preserve an unchanged catalog byte for byte',async()=>{
  const f=await fixture();try{
    await f.call('POST','/api/workspace/topics',{title:'Stable backup'},201);await f.service.checkpoint();const files=(await fs.readdir(path.join(f.root,'workspace'))).filter(name=>name.startsWith('catalog.'));
    const fingerprint=async()=>{const digest=createHash('sha256');for(const name of files){digest.update(name);digest.update(await fs.readFile(path.join(f.root,'workspace',name)));}return digest.digest('hex');};
    const before=await fingerprint(),statBefore=await fs.stat(path.join(f.root,'workspace',files[0]),{bigint:true});await f.service.checkpoint();await f.service.checkpoint();assert.equal(await fingerprint(),before);assert.equal((await fs.stat(path.join(f.root,'workspace',files[0]),{bigint:true})).mtimeNs,statBefore.mtimeNs);await f.service.close();assert.equal(await fingerprint(),before);
  }finally{await f.close();}
});

test('relink protects an otherwise untagged resource already used by a presentation',async()=>{
  const f=await fixture();try{
    await fs.writeFile(path.join(f.source,'old.txt'),'original');const root=await f.connect(),original=(await f.call('GET','/api/workspace/resources')).resources[0];await fs.rename(path.join(f.source,'old.txt'),path.join(f.source,'new.txt'));await f.call('POST',`/api/workspace/roots/${root.id}/scan`,{},202);await f.settle(root.id);
    const target=(await f.call('GET','/api/workspace/resources')).resources.find((r:any)=>r.path==='new.txt'),missing=await f.call('GET',`/api/workspace/resources/${original.id}`),folder=path.join(f.root,'workspace/presentations/test-deck');await fs.mkdir(folder,{recursive:true});await fs.writeFile(path.join(folder,'presentation.json'),JSON.stringify({sources:[{resourceId:target.id}]}));
    await f.call('POST',`/api/workspace/resources/${original.id}/relink`,{rootId:root.id,path:'new.txt',expectedRevision:missing.revision},409);assert.equal((await f.call('GET',`/api/workspace/resources/${target.id}`)).id,target.id);
  }finally{await f.close();}
});

test('relink protects an otherwise untagged resource with independent reading notes',async()=>{
  const f=await fixture();try{
    await fs.writeFile(path.join(f.source,'old.txt'),'original');const root=await f.connect(),original=(await f.call('GET','/api/workspace/resources')).resources[0];await fs.rename(path.join(f.source,'old.txt'),path.join(f.source,'new.txt'));await f.call('POST',`/api/workspace/roots/${root.id}/scan`,{},202);await f.settle(root.id);
    const target=(await f.call('GET','/api/workspace/resources')).resources.find((r:any)=>r.path==='new.txt'),missing=await f.call('GET',`/api/workspace/resources/${original.id}`),folder=path.join(f.root,'workspace/reading');await fs.mkdir(folder,{recursive:true});await fs.writeFile(path.join(folder,target.id+'.json'),JSON.stringify({version:1,resourceId:target.id,content:'retain this note',notes:[]}));
    await f.call('POST',`/api/workspace/resources/${original.id}/relink`,{rootId:root.id,path:'new.txt',expectedRevision:missing.revision},409);assert.equal((await f.call('GET',`/api/workspace/resources/${target.id}`)).id,target.id);
  }finally{await f.close();}
});

test('PDF resources expose extracted text and an inline PDF stream',async()=>{
  const f=await fixture();try{
    const{PDFDocument,StandardFonts}=await import('pdf-lib'),document=await PDFDocument.create(),page=document.addPage(),font=await document.embedFont(StandardFonts.Helvetica);page.drawText('Verified probability tree',{font,size:16});await fs.writeFile(path.join(f.source,'evidence.pdf'),await document.save());await f.connect();
    const item=(await f.call('GET','/api/workspace/resources?q=probability')).resources[0];assert.equal(item.name,'evidence.pdf');assert.match((await f.call('GET',`/api/workspace/resources/${item.id}/text`)).content,/Verified probability tree/);const raw=await f.app.inject(`/api/workspace/resources/${item.id}/raw`);assert.equal(raw.statusCode,200);assert.match(raw.headers['content-type']||'',/application\/pdf/);assert.match(raw.headers['content-disposition']||'',/^inline/);
  }finally{await f.close();}
});

test('an explicitly connected root indexes later external edits through its watcher',async()=>{
  const f=await fixture(true);try{
    await fs.writeFile(path.join(f.source,'before.txt'),'initial');await f.connect();await fs.writeFile(path.join(f.source,'later.txt'),'watcher evidence');let found=false;
    for(let i=0;i<200;i++){if((await f.call('GET','/api/workspace/resources?q=watcher')).total===1){found=true;break;}await new Promise(resolve=>setTimeout(resolve,20));}assert.equal(found,true,'a later external file should be indexed without an explicit scan');
  }finally{await f.close();}
});

test('overview recent resources are ordered by actual modification time',async()=>{
  const f=await fixture();try{await fs.writeFile(path.join(f.source,'a-old.txt'),'old');await fs.writeFile(path.join(f.source,'z-recent.txt'),'recent');await fs.utimes(path.join(f.source,'a-old.txt'),new Date('2020-01-01T00:00:00Z'),new Date('2020-01-01T00:00:00Z'));await fs.utimes(path.join(f.source,'z-recent.txt'),new Date('2026-01-01T00:00:00Z'),new Date('2026-01-01T00:00:00Z'));await f.connect();assert.equal((await f.service.overview()).resources[0].name,'z-recent.txt');}finally{await f.close();}
});

test('library priorities are applied before pagination and keep original file names',async()=>{
 const f=await fixture();try{
  for(const number of [1,2,10])await fs.writeFile(path.join(f.source,`${number}_Paper ${number}.pdf`),'fixture');
  await f.connect();
  const papers=(await f.call('GET','/api/workspace/resources?group=paper')).resources;
  const last=papers.find((item:any)=>item.name==='10_Paper 10.pdf');
  const topic=await f.call('POST','/api/workspace/topics',{title:'Priority list',resourceIds:papers.map((item:any)=>item.id)},201);
  await fs.mkdir(path.join(f.root,'workspace/topic-notebooks'),{recursive:true});
  await fs.writeFile(path.join(f.root,'workspace/topic-notebooks',topic.id+'.json'),JSON.stringify({version:1,topicId:topic.id,ideas:[],keyRefs:[{resourceId:last.id,note:'',addedAt:'2026-11-13T00:00:00Z'}]}));
  const base=`/api/workspace/resources?topicId=${topic.id}&group=paper`;
  const marked=await f.call('GET',base+'&favorites=show&limit=1');
  assert.equal(marked.resources[0].id,last.id);
  assert.deepEqual(marked.readingList[last.id],{number:3,starred:true});
  const next=await f.call('GET',base+'&favorites=show&limit=1&offset=1');
  assert.equal(next.resources[0].name,'1_Paper 1.pdf');
  assert.deepEqual(next.readingList[next.resources[0].id],{number:1,starred:false});
  const only=await f.call('GET',base+'&favorites=only&limit=1');
  assert.equal(only.total,1);
  assert.deepEqual(only.readingList,marked.readingList);
  const library=await f.call('GET','/api/workspace/resources?group=paper&favorites=only&q=Paper');
  assert.deepEqual(library.readingList,marked.readingList);
  const first=await f.call('GET',`/api/workspace/resources?topicId=${topic.id}&group=paper&starredFirst=true&limit=1`);
  assert.equal(first.total,3);assert.equal(first.resources[0].name,'10_Paper 10.pdf');
  const second=await f.call('GET',`/api/workspace/resources?topicId=${topic.id}&group=paper&starredFirst=true&limit=1&offset=1`);
  assert.equal(second.resources[0].name,'1_Paper 1.pdf');
  const natural=await f.call('GET',`/api/workspace/resources?topicId=${topic.id}&group=paper&limit=1`);
  assert.equal(natural.resources[0].name,'1_Paper 1.pdf');
  const searched=await f.call('GET',`/api/workspace/resources?topicId=${topic.id}&group=paper&q=Paper&starredFirst=true&limit=1`);
  assert.equal(searched.resources[0].id,last.id);
 }finally{await f.close();}
});

test('broken topic priority records preserve originals and leave ordinary listing and search available',async()=>{
 const f=await fixture();try{
  await fs.writeFile(path.join(f.source,'paper.txt'),'falsifiable fixture');
  await f.connect();
  const item=(await f.call('GET','/api/workspace/resources')).resources[0];
  const topic=await f.call('POST','/api/workspace/topics',{title:'Degraded priorities',resourceIds:[item.id]},201);
  const directory=path.join(f.root,'workspace','topic-notebooks'),filename=path.join(directory,topic.id+'.json');
  await fs.mkdir(directory,{recursive:true});
  for(const invalid of ['{invalid',JSON.stringify({version:1,topicId:topic.id,ideas:[],keyRefs:null})]){
   await fs.writeFile(filename,invalid);
   const notebook=await f.call('GET',`/api/workspace/topics/${topic.id}/notebook`,undefined,409);
   assert.match(notebook.error,/无法读取/);
   const result=await f.call('GET',`/api/workspace/resources?topicId=${topic.id}&starredFirst=true&q=falsifiable`);
   assert.equal(result.priorityUnavailable,true);
   assert.equal(result.resources[0].id,item.id);
   assert.equal(await fs.readFile(filename,'utf8'),invalid);
  }
 }finally{await f.close();}
});

test('library notes can sort newest first across pages and reject invalid sorting options',async()=>{
 const f=await fixture();try{
  await fs.writeFile(path.join(f.source,'a-old.md'),'older note');
  await fs.writeFile(path.join(f.source,'z-new.md'),'newer note');
  await fs.utimes(path.join(f.source,'a-old.md'),new Date('2026-01-01'),new Date('2026-01-01'));
  await fs.utimes(path.join(f.source,'z-new.md'),new Date('2026-11-13'),new Date('2026-11-13'));
  await f.connect();
  const page=await f.call('GET','/api/workspace/resources?group=note&sort=recent&limit=1');
  assert.equal(page.resources[0].name,'z-new.md');assert.equal(page.total,2);
  await f.call('GET','/api/workspace/resources?sort=unexpected',undefined,400);
  await f.call('GET','/api/workspace/resources?starredFirst=unexpected',undefined,400);
 }finally{await f.close();}
});

test('legacy single-row catalog migrates seamlessly to normalized SQLite tables',async()=>{
  const directory=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'workspace-migrate-'));
  const root=path.join(directory,'app');
  await fs.mkdir(path.join(root,'workspace'),{recursive:true});
  const {DatabaseSync}=await import('node:sqlite');
  const dbPath=path.join(root,'workspace','catalog.sqlite');
  const legacyDb=new DatabaseSync(dbPath);
  legacyDb.exec('CREATE TABLE catalog(id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL, updated_at TEXT NOT NULL)');
  const legacyState={version:1,revision:4,roots:[],topics:[{id:'t-legacy',title:'Legacy Topic',description:'Migrated',resourceIds:['r-legacy'],revision:2,createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z'}],resources:[{id:'r-legacy',rootId:'root-1',path:'paper.txt',name:'paper.txt',kind:'file',size:18,modifiedAt:'2026-01-01T00:00:00Z',hash:'abc123',tags:['legacy'],missing:false,revision:1,text:'distinctive migrated evidence phrase'}],operations:[]};
  legacyDb.prepare('INSERT INTO catalog(id,payload,updated_at) VALUES(1,?,?)').run(JSON.stringify(legacyState),'2026-01-01T00:00:00Z');
  legacyDb.close();
  const app=Fastify();
  const service=await registerWorkspaceRoutes(app,root,{watch:false});
  try{
    const overview=await service.overview();
    assert.equal(overview.topics.length,1);
    assert.equal(overview.topics[0].title,'Legacy Topic');
    const searched=(await app.inject('/api/workspace/resources?q=distinctive%20migrated')).json();
    assert.equal(searched.total,1);
    assert.equal(searched.resources[0].id,'r-legacy');
    assert.equal('text' in searched.resources[0],false);
    await service.close();
    const checkDb=new DatabaseSync(dbPath);
    try{
      const tables=checkDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r:any)=>r.name);
      assert.equal(tables.includes('catalog'),false);
      assert.equal(tables.includes('resources'),true);
      assert.equal(tables.includes('resource_text'),true);
    }finally{checkDb.close();}
  }finally{await service.close();await app.close();await fs.rm(directory,{recursive:true,force:true});}
});

test('raw resource streaming supports HTTP Range 206 and 416 responses',async()=>{
  const f=await fixture();try{
    await fs.writeFile(path.join(f.source,'bytes.pdf'),'0123456789ABCDEF');
    await f.connect();
    const item=(await f.call('GET','/api/workspace/resources')).resources[0];
    const partial=await f.app.inject({method:'GET',url:`/api/workspace/resources/${item.id}/raw`,headers:{range:'bytes=2-5'}});
    assert.equal(partial.statusCode,206,partial.body);
    assert.equal(partial.headers['accept-ranges'],'bytes');
    assert.equal(partial.headers['content-range'],'bytes 2-5/16');
    assert.equal(partial.body,'2345');
    const invalid=await f.app.inject({method:'GET',url:`/api/workspace/resources/${item.id}/raw`,headers:{range:'bytes=999-'}});
    assert.equal(invalid.statusCode,416);
    assert.equal(invalid.headers['content-range'],'bytes */16');
  }finally{await f.close();}
});

test('overview enriches topics with cached notebook summary counts and latestIdea',async()=>{
  const f=await fixture();try{
    await fs.writeFile(path.join(f.source,'paper.pdf'),'%PDF-1.4');
    await f.connect();
    const item=(await f.call('GET','/api/workspace/resources')).resources[0];
    const topic=await f.call('POST','/api/workspace/topics',{title:'Enriched Topic',resourceIds:[item.id]},201);
    await fs.mkdir(path.join(f.root,'workspace/topic-notebooks'),{recursive:true});
    await fs.writeFile(path.join(f.root,'workspace/topic-notebooks',topic.id+'.json'),JSON.stringify({
      version:1,topicId:topic.id,
      ideas:[
        {id:'i1',kind:'question',text:'Latest open question',done:false,createdAt:'2026-02-01T00:00:00Z',updatedAt:'2026-02-05T00:00:00Z'},
        {id:'i2',kind:'todo',text:'Open task',done:false,createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z'},
        {id:'i3',kind:'todo',text:'Completed task',done:true,createdAt:'2026-02-02T00:00:00Z',updatedAt:'2026-02-03T00:00:00Z'},
      ],
      keyRefs:[{resourceId:item.id,note:'core',addedAt:'2026-02-01T00:00:00Z'}],
    }));
    const enriched=(await f.call('GET','/api/workspace/overview')).topics.find((t:any)=>t.id===topic.id);
    assert.equal(enriched.openCount,2);
    assert.equal(enriched.openIdeaCount,2);
    assert.equal(enriched.keyRefCount,1);
    assert.equal(enriched.latestIdea?.text,'Latest open question');
  }finally{await f.close();}
});


test('library favorites work without a topic, pin before pagination, and survive reopening',async()=>{
 const f=await fixture();try{
  for(const name of ['Alpha.pdf','Beta.pdf','copy.pdf','note.md'])await fs.writeFile(path.join(f.source,name),name==='copy.pdf'?'Beta.pdf':name);
  await f.connect();
  const url='/api/workspace/resources?group=paper&deduplicate=true&favorites=show';
  const before=await f.call('GET',url);
  const beta=before.resources[1];
  const patch='/api/workspace/resources/'+beta.id+'/library-star';
  const input={starred:true,expectedStar:null,expectedRevision:beta.revision};
  await f.call('PATCH',patch,input);
  const after=await f.call('GET',url+'&limit=1');
  assert.equal(after.resources[0].id,beta.id);
  assert.deepEqual(after.readingList[beta.id],{number:2,starred:true,libraryStar:true});
  const copies=await f.call('GET','/api/workspace/resources?favorites=only&group=paper');
  assert.equal(copies.total,2);
  await f.call('PATCH',patch,{...input,starred:false},409);
  await f.call('PATCH',patch,{...input,expectedStar:true,expectedRevision:beta.revision+1},409);
  const note=(await f.call('GET','/api/workspace/resources?group=note')).resources[0];
  await f.call('PATCH','/api/workspace/resources/'+note.id+'/library-star',{...input,expectedRevision:note.revision},400);
  await f.service.checkpoint();
  const app=Fastify();const reopened=await registerWorkspaceRoutes(app,f.root,{watch:false});
  try{
   const page=(await app.inject(url)).json();
   assert.equal(page.readingList[beta.id].libraryStar,true);
  }finally{await reopened.close();await app.close();}
  await f.call('PATCH',patch,{...input,expectedStar:true,starred:false});
  const restored=await f.call('GET',url);
  assert.deepEqual(restored.resources.map((r:{id:string})=>r.id),before.resources.map((r:{id:string})=>r.id));
  assert.equal(restored.readingList[beta.id].starred,false);
 }finally{await f.close();}
});

test('removing an inherited library favorite preserves the topic notebook',async()=>{
 const f=await fixture();try{
  await fs.writeFile(path.join(f.source,'paper.pdf'),'paper');await f.connect();
  const r=(await f.call('GET','/api/workspace/resources')).resources[0];
  const topic=await f.call('POST','/api/workspace/topics',{title:'Topic',resourceIds:[r.id]},201);
  const file=path.join(f.root,'workspace/topic-notebooks',topic.id+'.json');
  const text=JSON.stringify({version:1,topicId:topic.id,ideas:[],keyRefs:[{resourceId:r.id,note:'keep this',addedAt:'2026-11-13T00:00:00Z'}]});
  await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,text);
  const url='/api/workspace/resources?favorites=only&group=paper';
  assert.equal((await f.call('GET',url)).total,1);
  await f.call('PATCH','/api/workspace/resources/'+r.id+'/library-star',{expectedRevision:r.revision,expectedStar:null,starred:false});
  assert.equal((await f.call('GET',url)).total,0);
  assert.equal((await f.call('GET',url+'&topicId='+topic.id)).total,1);
  assert.equal(await fs.readFile(file,'utf8'),text);
 }finally{await f.close();}
});
