import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, {type TestContext} from 'node:test';
import {createApp} from '../server/index.ts';
import {createFixtureApp} from './fixture-app.ts';
import {history} from '../server/history.ts';
import {listProjects} from '../server/projects.ts';
import {openCatalog} from '../server/workspace/catalog.ts';
import type {ReadingIndexItem} from '../shared/reading.ts';

async function workspace(t:TestContext){
 const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ep-loading-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 return root;
}

test('project discovery creates one initial version, preserves ties and sees subsequent source edits without committing them',async t=>{
 const root=await workspace(t);
 const papers=path.join(root,'papers');
 const ids=['Alpha','Beta','Gamma','Delta','Epsilon'];
 const updatedAt='2026-01-01T00:00:00.000Z';
 for(const id of ids){
  const directory=path.join(papers,id);
  await fs.mkdir(path.join(directory,'manuscript/tex'),{recursive:true});
  await fs.writeFile(path.join(directory,'project.json'),JSON.stringify({id,updatedAt,title:id,stage:'writing',targets:[{id:'main',main:'manuscript/main.tex'}]}));
  await fs.writeFile(path.join(directory,'manuscript/main.tex'),'\\title{Initial '+id+'}');
 }
 const order=await fs.readdir(papers);
 const [first,second]=await Promise.all([listProjects(root),listProjects(root)]);
 assert.deepEqual(first.map(p=>p.id),order);
 assert.deepEqual(second,first);
 const paper=path.join(papers,'Alpha');
 const before=await history(paper);
 assert.equal(before.length,1);
 assert.equal(before[0].message,'接入工作台：原始版本');
 await fs.writeFile(path.join(paper,'manuscript/main.tex'),'\\title{Revised}');
 const source=path.join(paper,'manuscript/tex/new.tex');
 await fs.writeFile(source,'body');
 const timestamp=new Date('2100-03-01T00:00:00Z');
 await fs.utimes(source,timestamp,timestamp);
 const skipped=path.join(paper,'manuscript/tex/.temporary');
 await fs.writeFile(skipped,'hidden');
 await fs.utimes(skipped,new Date('2101-01-01'),new Date('2101-01-01'));
 const edited=(await listProjects(root)).find(p=>p.id==='Alpha');
 assert.equal(edited?.manuscriptTitle,'Revised');
 assert.equal(edited?.lastEditedAt,timestamp.toISOString());
 assert.deepEqual(await history(paper),before);
});

test('the lightweight overview keeps topic summaries and skips PDF probes, while the default response stays complete',async t=>{
 const root=await workspace(t);
 const catalog=await openCatalog(root);
 const now=new Date().toISOString();
 catalog.state.topics.push({id:'a',title:'Active',description:'',archived:false,paperIds:[],presentationIds:[],resourceIds:['doc'],createdAt:now,updatedAt:now,revision:1});
 catalog.state.resources.push({id:'doc',name:'Study.pdf',rootId:'root',path:'Study.pdf',kind:'file',size:12,revision:1,tags:[],modifiedAt:now,missing:false});
 await catalog.save();
 catalog.close();
 const app=await createApp({workspaceRoot:root,watch:false,externalHarness:true});
 try{
  const lstat=fs.lstat;
  let probes=0;
  t.mock.method(fs,'lstat',async(...args:Parameters<typeof lstat>)=>{
   if(String(args[0]).includes('reading-layout'))probes++;
   return lstat(...args);
  });
  const light=(await app.inject('/api/workspace/overview?resources=0')).json();
  assert.deepEqual(light.resources,[]);
  assert.equal(light.topics[0].keyRefCount,0);
  assert.equal(probes,0);
  const full=(await app.inject('/api/workspace/overview')).json();
  assert.equal(full.resources[0].id,'doc');
  assert.ok(probes>0);
  assert.deepEqual(light,{...full,resources:[]});
 }finally{await app.close();}
});

test('notebook existence checks include archived topics without probing other notebooks, and keep CAS checks',async t=>{
 const root=await workspace(t);
 const app=await createApp({workspaceRoot:root,watch:false,externalHarness:true});
 try{
  const create=async(title:string)=>(await app.inject({method:'POST',url:'/api/workspace/topics',payload:{title}})).json();
  const target=await create('Archived'),other=await create('Unrelated');
  assert.equal((await app.inject({method:'PATCH',url:'/api/workspace/topics/'+target.id,payload:{expectedRevision:target.revision,archived:true}})).statusCode,200);
  const lstat=fs.lstat;
  let unrelated=0;
  t.mock.method(fs,'lstat',async(...args:Parameters<typeof lstat>)=>{
   if(String(args[0]).endsWith(other.id+'.json'))unrelated++;
   return lstat(...args);
  });
  const url='/api/workspace/topics/'+target.id+'/notebook';
  const read=await app.inject(url);
  assert.equal(read.statusCode,200);
  const payload={notebook:read.json().notebook,expectedHash:null};
  assert.equal((await app.inject({method:'PUT',url,payload})).statusCode,200);
  assert.equal((await app.inject({method:'PUT',url,payload})).statusCode,409);
  assert.equal((await app.inject('/api/workspace/topics/unknown/notebook')).statusCode,404);
  assert.equal(unrelated,0);
 }finally{await app.close();}
});

test('recent reading skips empty, damaged and linked files and returns badge counts for open tabs without sending the text',async t=>{
 const root=await workspace(t);
 const app=await createApp({workspaceRoot:root,watch:false,externalHarness:true});
 try{
  const url='/api/workspace/reading',folder=path.join(root,'workspace/reading');
  assert.deepEqual((await app.inject(url+'?recent=1')).json(),{documents:[]});
  await fs.mkdir(folder,{recursive:true});
  for(let i=1;i<=9;i++){
   const name=path.join(folder,'r'+i+'.json');
   const body={version:1,resourceId:'r'+i,content:i===8||i===6?'  ':'private reading text',notes:i===1||i===6?[{quote:'private excerpt'}]:[]};
   await fs.writeFile(name,i===9?'{':JSON.stringify(body));
   const time=new Date(Date.UTC(2026,9,i));
   await fs.utimes(name,time,time);
  }
  await fs.symlink(path.join(folder,'r2.json'),path.join(folder,'link.json'));
  const readFile=fs.readFile;
  const reads:string[]=[];
  t.mock.method(fs,'readFile',async(...args:Parameters<typeof readFile>)=>{
   if(String(args[0]).startsWith(folder))reads.push(path.basename(String(args[0])));
   return readFile(...args);
  });
  const recent=await app.inject(url+'?recent=1&include=r1,r6,unknown');
  assert.equal(recent.statusCode,200);
  const items=recent.json().documents;
  assert.deepEqual(items.map((item:{resourceId:string})=>item.resourceId),['r7','r6','r5','r4','r1']);
  assert.deepEqual(items[1],{resourceId:'r6',updatedAt:'2026-10-06T00:00:00.000Z',noteCount:1,hasContent:false});
  assert.equal(items[4].hasContent,true);
  assert.equal(items[4].noteCount,1);
  assert.doesNotMatch(recent.body,/private|"document":/);
  assert.ok(!reads.includes('r2.json')&&!reads.includes('r3.json')&&!reads.includes('link.json'));
  const full:ReadingIndexItem[]=(await app.inject(url)).json().documents;
  assert.deepEqual(full.map(item=>item.resourceId),['r7','r6','r5','r4','r3','r2','r1']);
  assert.equal(full[0].document.content,'private reading text');
  assert.equal(full[1].document.notes[0].quote,'private excerpt');
 }finally{await app.close();}
});

test('an entirely unreadable recent list reports a failure, while the complete list keeps its tolerant contract',async t=>{
 const root=await workspace(t);
 const app=await createApp({workspaceRoot:root,watch:false,externalHarness:true});
 try{
  const url='/api/workspace/reading',folder=path.join(root,'workspace/reading');
  await fs.mkdir(folder,{recursive:true});
  const file=path.join(folder,'doc.json');
  await fs.writeFile(file,'{');
  assert.equal((await app.inject(url+'?recent=1')).statusCode,503);
  assert.equal((await app.inject(url+'?sources=1')).statusCode,503);
  assert.deepEqual((await app.inject(url)).json(),{documents:[]});
  await fs.writeFile(file,JSON.stringify({version:1,resourceId:'doc',content:'',notes:[]}));
  assert.deepEqual((await app.inject(url+'?recent=1')).json(),{documents:[]});
 }finally{await app.close();}
});

test('reading sources come from the catalog, scope before file IO, and retain missing or damaged originals',async t=>{
 const root=await workspace(t),folder=path.join(root,'workspace/reading');
 const catalog=await openCatalog(root);
 const ids=['a','b','missing'];
 for(const id of ids)catalog.state.resources.push({
  id,rootId:'unknown',path:'private-path/'+id+'.pdf',name:id+'.pdf',kind:'file',
  title:'Title '+id,hash:'hash-'+id,revision:1,size:33,modifiedAt:'2026-01-01',
  tags:['private-tag'],snippet:'private-snippet',missing:id==='missing'
 });
 await catalog.save();
 catalog.close();
 const app=await createApp({workspaceRoot:root,watch:false,externalHarness:true});
 try{
  const url='/api/workspace/reading?sources=1';
  assert.deepEqual((await app.inject(url)).json(),{documents:[],sources:[]});
  await fs.mkdir(folder,{recursive:true});
  for(const id of [...ids,'unlinked','damaged','mismatch']){
   const document={version:1,resourceId:id==='mismatch'?'b':id,content:'Content '+id,notes:[]};
   await fs.writeFile(path.join(folder,id+'.json'),id==='damaged'?'{':JSON.stringify(document));
  }
  const read=fs.readFile,files:string[]=[];
  t.mock.method(fs,'readFile',async(...args:Parameters<typeof read>)=>{
   if(String(args[0]).startsWith(folder))files.push(path.basename(String(args[0])));
   return read(...args);
  });
  const response=await app.inject(url+'&ids=a,missing,unlinked');
  assert.equal(response.statusCode,200);
  assert.deepEqual(files.sort(),['a.json','missing.json','unlinked.json']);
  assert.doesNotMatch(response.body,/private-|Content b|incomplete/);
  const {documents,sources}=response.json();
  assert.deepEqual(documents.map((d:ReadingIndexItem)=>d.resourceId).sort(),['a','missing','unlinked']);
  assert.deepEqual(sources.find((s:{id:string})=>s.id==='a'),{id:'a',name:'a.pdf',title:'Title a',hash:'hash-a',missing:false});
  assert.equal(sources.find((s:{id:string})=>s.id==='missing').missing,true);
  assert.equal(sources.length,2);
  const partial=(await app.inject(url+'&ids=a,damaged,mismatch')).json();
  assert.equal(partial.incomplete,true);
  assert.deepEqual(partial.documents.map((d:ReadingIndexItem)=>d.resourceId),['a']);
  for(const invalid of ['','a,,b','../outside','a&ids=b'])assert.equal((await app.inject(url+'&ids='+invalid)).statusCode,400);
  assert.equal((await app.inject('/api/workspace/reading')).json().sources,undefined);
  assert.equal((await app.inject(url+'&recent=1')).json().sources,undefined);
 }finally{await app.close();}
});

test('only versioned Vite assets use immutable caching, never HTML, an API response or a missing chunk',async t=>{
 const root=await workspace(t);
 const dist=path.join(root,'_system/dist');
 const cached=['assets/index-QROqYM_C.js','assets/pdf.worker-aB3_4c-D.mjs','assets/styles-0yZ_-wX8.css','assets/font-I1vFZnQ8.woff2'];
 const plain=['assets/current.js','assets/index-123.css','pdfjs/current-xyB00Xk_.js','presentation-covers/test-A1B2C3D4.png'];
 for(const file of [...cached,...plain,'index.html']){
  await fs.mkdir(path.dirname(path.join(dist,file)),{recursive:true});
  await fs.writeFile(path.join(dist,file),'example');
 }
 const app=await createFixtureApp(dist,{workspaceRoot:root,watch:false,externalHarness:true});
 try{
  for(const file of cached){
   const response=await app.inject('/'+file);
   assert.equal(response.statusCode,200);
   assert.equal(response.headers['cache-control'],'public, max-age=31536000, immutable');
  }
  for(const file of plain)assert.equal((await app.inject('/'+file)).headers['cache-control'],'public, max-age=0');
  for(const file of ['/','/index.html','/api/health'])assert.equal((await app.inject(file)).headers['cache-control'],'no-store');
  const missing=await app.inject('/assets/gone-AABBCCDD.js');
  assert.equal(missing.statusCode,404);
  assert.doesNotMatch(String(missing.headers['cache-control']),/immutable/);
 }finally{await app.close();}
});
