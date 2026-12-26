import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { prepareWorkspace,workspaceManifest } from '../scripts/workspace-layout.mjs';
import { createApp } from '../server/index.ts';
import { paperDirectory,paperIds,topicDirectory,ensureTopicDirectory,internalRoot } from '../server/layout.ts';
import { targetSource } from '../server/compile-utils.ts';
import { scopedStorage } from '../src/workspaceScope.ts';

async function fixture(t:TestContext) {
  const parent=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'echopaper-layout-'));
  t.after(()=>fs.rm(parent,{recursive:true,force:true}));
  const root=path.join(parent,'我的 科研');
  await fs.mkdir(root);
  const seedDirectory=path.join(parent,'trusted');
  await fs.mkdir(path.join(seedDirectory,'templates/english'),{recursive:true});
  await fs.writeFile(path.join(seedDirectory,'templates/english/main.tex'),'Original manuscript\n');
  await prepareWorkspace(root,{create:true,seedDirectory});
  return {parent,root,seedDirectory};
}
test('only selected empty directories initialize, and opening a folder never re-seeds changed templates',async t=>{
  const {parent,root,seedDirectory}=await fixture(t);
  const id=workspaceManifest(root)?.workspaceId;
  assert.ok(id);
  assert.deepEqual(await fs.readdir(root),['.echopaper']);
  const edited=path.join(internalRoot(root),'shared/templates/english/main.tex');
  await fs.writeFile(edited,'my template');
  await prepareWorkspace(root,{create:true,seedDirectory});
  assert.equal(await fs.readFile(edited,'utf8'),'my template');
  assert.equal(workspaceManifest(root)?.workspaceId,id);
  const folder=path.join(parent,'普通文件');
  await fs.mkdir(folder);await fs.writeFile(path.join(folder,'name'),'untouched');
  await assert.rejects(prepareWorkspace(folder,{create:true}),/其他内容/);
  assert.deepEqual(await fs.readdir(folder),['name']);
  const nested=path.join(root,'nested');
  await fs.mkdir(nested);await assert.rejects(prepareWorkspace(nested,{create:true}),/另一个工作区/);
  const link=path.join(parent,'alias');
  await fs.symlink(root,link,'junction');
  await assert.rejects(prepareWorkspace(link,{create:true}),/符号链接/);
});
test('stable project markers resolve after rename and duplicate IDs fail closed',async t=>{
  const {root}=await fixture(t);
  const path1=await ensureTopicDirectory(root,'first','图研究');
  const path2=await ensureTopicDirectory(root,'second','图研究');
  assert.notEqual(path1,path2);
  await fs.rename(path2,path.join(root,'改名'));
  assert.equal(topicDirectory(root,'second'),path.join(root,'改名'));
  await fs.cp(path1,path.join(root,'副本'),{recursive:true});
  assert.throws(()=>topicDirectory(root,'first'),/副本/);
});
test('V2 one topic with multiple manuscripts, unassigned paper, moving root, compiler, restoring project and library',async t=>{
  const {root,parent}=await fixture(t);
  let app=await createApp({workspaceRoot:root, watch:false});
  t.after(()=>app.close());
  const post=async(url:string,payload:Record<string,unknown>={})=>{
    const response=await app.inject({url,method:'POST',payload});
    assert.ok(response.statusCode<300,url+' '+response.statusCode+' '+response.body.slice(0,220));
    return response.json();
  };
  assert.equal((await app.inject('/api/health')).json().capabilities.externalHarness,true);
  assert.equal((await app.inject({url:'/api/projects',method:'POST',headers:{'x-echopaper-workspace':'old-tab'},payload:{id:'stale',title:'test'}})).statusCode,409);
  const topic=await post('/api/workspace/topics',{title:'图推理'});
  for(const id of ['A','B'])await post('/api/projects',{id,title:'Paper '+id,topicId:topic.id});
  await post('/api/projects',{id:'C',title:'另一篇'});
  const list=(await app.inject('/api/workspace/topics')).json().topics;
  assert.equal(list.length,2);
  assert.deepEqual(list.find((x:any)=>x.id===topic.id).paperIds,['A','B']);
  assert.deepEqual((await paperIds(root)).sort(),['A','B','C']);
  const paths=await fs.readdir(root);
  assert.equal(paths.includes('papers'),false);
  assert.equal(paths.includes('workspace'),false);
  assert.ok(paths.includes('图推理'));
  await app.close();
  const moved=path.join(parent,'移动过的目录');
  await fs.rename(root,moved);
  await fs.rename(path.join(moved,'图推理'),path.join(moved,'重新命名'));
  app=await createApp({workspaceRoot:moved,watch:false});
  const current=await paperDirectory(moved,'A');
  assert.equal(current,path.join(moved,'重新命名','写作','A'));
  assert.equal((await targetSource(moved,'A','main')).sourceDirectory,path.join(current,'manuscript'));
  const main=path.join(current,'manuscript/main.tex');
  const unrelated=path.join(moved,'普通目录');
  await fs.mkdir(unrelated);
  await fs.mkdir(path.join(moved,'共享文献'));
  const pdf=path.join(moved,'共享文献/example.pdf');
  await fs.writeFile(pdf,'fixture');
  const backup=await post('/api/backups');
  await fs.writeFile(main,'external edit');await fs.writeFile(pdf,'changed');
  await post('/api/projects',{id:'D',title:'后来添加的项目'});
  const {expectedFingerprint}=await post('/api/backups/'+backup.id+'/preview');
  await post('/api/backups/'+backup.id+'/restore',{confirmed:true,expectedFingerprint});
  assert.equal(await fs.readFile(main,'utf8'),'Original manuscript\n');
  assert.equal(await fs.readFile(pdf,'utf8'),'fixture');
  assert.ok((await fs.stat(unrelated)).isDirectory());
  assert.deepEqual((await paperIds(moved)).sort(),['A','B','C']);
  await app.close();
  app=await createApp({workspaceRoot:moved,watch:false});
  assert.equal((await app.inject('/api/projects')).json().projects.length,3);
  assert.deepEqual((await app.inject('/api/workspace/topics')).json().topics.map((x:any)=>x.id).sort(),list.map((x:any)=>x.id).sort());
});
test('same file key on the same browser origin cannot restore another workspace draft',()=>{
  const data=new Map<string,string>();
  const store={getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>data.set(k,v),removeItem:(k:string)=>data.delete(k)} as unknown as Storage;
  const a=scopedStorage(()=>store,'A'),b=scopedStorage(()=>store,'B');
  const key='motai:draft:Alpha:main.tex';
  a.setItem(key,'mine');assert.equal(b.getItem(key),null);
  b.setItem(key,'other');a.removeItem(key);assert.equal(b.getItem(key),'other');
});

test('paper picker requests a minimal active topic index without the research overview',async t=>{
 const {root}=await fixture(t);
 const app=await createApp({workspaceRoot:root,watch:false});
 try{
 const create=async(title:string)=>{
  const result=await app.inject({method:'POST',url:'/api/workspace/topics',payload:{title,description:'private detail'}});
  assert.equal(result.statusCode,201);
  return result.json();
 };
 const a=await create('Active');
 const b=await create('Archived');
 const archived=await app.inject({method:'PATCH',url:'/api/workspace/topics/'+b.id,payload:{expectedRevision:b.revision,archived:true}});
 assert.equal(archived.statusCode,200);
 const plain=(await app.inject('/api/projects')).json();
 assert.equal(plain.paperTopics,undefined);
 const scoped=(await app.inject('/api/projects?withTopics=1')).json();
 assert.deepEqual(scoped.paperTopics,[{id:a.id,title:'Active',paperIds:[],archived:false}]);
 assert.deepEqual(plain.projects,scoped.projects);
 }finally{await app.close();}
});
