import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createApp} from '../server/index';
import {migrationPlan,migrateWorkspace} from '../server/migrate-workspace';
import {paperDirectory,topicDirectory,internalRoot} from '../server/layout';

test('legacy import is previewed, refuses modified sources and occupied destinations, preserves original and IDs',async t=>{
  const temp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'echopaper-copy-'));
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const source=path.join(temp,'旧目录'),to=path.join(temp,'科研工作区');
  const template=path.join(source,'shared/templates/english');
  await fs.mkdir(template,{recursive:true});
  await fs.mkdir(path.join(source,'archive'));
  await fs.writeFile(path.join(template,'main.tex'),'original');
  const app=await createApp({workspaceRoot:source,externalHarness:true,watch:false});
  let topicId:string;
  try{
    for(const id of ['Demo','Other']){
      const result=await app.inject({method:'POST',url:'/api/projects',payload:{id,title:id}});
      assert.equal(result.statusCode,201,result.body);
    }
    const t=await app.inject({method:'POST',url:'/api/workspace/topics',payload:{title:'课题一',paperIds:['Demo']}});
    topicId=t.json().id;
    assert.ok(topicId);
    const note=await app.inject({method:'POST',url:'/api/workspace/topics/'+topicId+'/notes/experiments',payload:{name:'实验记录',content:'record 1',expectedHash:null,requestId:'portable-fixture-migration'}});
    assert.ok(note.statusCode<300,note.body);
  } finally { await app.close(); }
  const plan=await migrationPlan(source);
  assert.deepEqual(plan.standalone,['Other']);
  const original=path.join(source,'papers/Demo/manuscript/main.tex');
  await fs.writeFile(original,'updated');
  await assert.rejects(migrateWorkspace(source,to,plan.fingerprint),/已变化/);
  await assert.rejects(migrateWorkspace(source,path.join(source,'nested'),plan.fingerprint),/嵌套/);
  await assert.rejects(migrateWorkspace(source,template,plan.fingerprint),/覆盖/);
  const next=await migrationPlan(source);
  const result=await migrateWorkspace(source,to,next.fingerprint);
  assert.equal(result.projectFolders,2);
  assert.equal(await fs.readFile(original,'utf8'),'updated');
  assert.equal(await fs.readFile(path.join(await paperDirectory(to,'Demo'),'manuscript/main.tex'),'utf8'),'updated');
  assert.equal(topicDirectory(to,topicId),path.join(to,'课题一'));
  assert.ok((await fs.stat(path.join(internalRoot(to),'workspace/catalog.sqlite'))).isFile());
  const moved=path.join(temp,'新位置');await fs.rename(to,moved);
  const reopened=await createApp({workspaceRoot:moved,watch:false});
  try {
    const overview=(await reopened.inject('/api/workspace/topics')).json();
    assert.equal(overview.topics.length,2);
    const list=await reopened.inject('/api/workspace/topics/'+topicId+'/notes/experiments');
    assert.equal(list.json().notes.length,1);
    assert.equal((await reopened.inject('/api/projects')).json().projects.length,2);
  } finally {await reopened.close();}
});
