import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import {registerWorkspaceRoutes} from '../server/workspace/index';

test('extracted evidence checks the source bytes even if the topic revision is unchanged',async t=>{
 const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'evidence-extract-'));
 await fs.mkdir(path.join(root,'papers'));
 const app=Fastify();
 const service=await registerWorkspaceRoutes(app,root,{watch:false});
 t.after(async()=>{await service.close();await app.close();await fs.rm(root,{recursive:true,force:true});});
 const topic=(await app.inject({method:'POST',url:'/api/workspace/topics',payload:{title:'Synthetic notes',resultSummary:'旧记录样本'}})).json();
 const base='/api/workspace/topics/'+topic.id;
 const note=(await app.inject({method:'POST',url:base+'/notes/experiments',payload:{expectedHash:null,requestId:'fixture'}})).json();
 const original='\uFEFF# 测试记录\r\n选区甲\r\n';
 const saved=(await app.inject({method:'PUT',url:base+'/notes/experiments/'+note.id,payload:{expectedHash:note.hash,content:original}})).json();
 assert.equal(saved.content,original);
 const target={kind:'resource',resourceId:note.id},legacy={kind:'topic-note',field:'resultSummary'};
 const expectedSource={target,hash:saved.hash};
 const {revision}=(await app.inject(base+'/work-targets')).json();
 const create=(changes:object={})=>app.inject({method:'POST',url:base+'/entries',payload:{
  expectedRevision:revision,kind:'evidence',title:'Synthetic evidence',observation:'选区甲',
  sources:[legacy,target],expectedSource,...changes,
 }});
 const file=path.join(root,note.path);
 // Same visible text with different bytes, then a different observation.
 for(const content of [original.replaceAll('\r\n','\n'),original.replace('甲','乙')]){
  await fs.writeFile(file,content);
  const stale=await create();
  assert.equal(stale.statusCode,409,stale.body);
  assert.match(stale.body,/实验记录在提取后已变化/);
  assert.equal(await fs.readFile(file,'utf8'),content);
 }
 assert.equal((await create({expectedSource:{target,hash:'broken'}})).statusCode,400);
 assert.equal((await create({sources:[legacy]})).statusCode,400);
 await fs.writeFile(file,original);
 const result=await create();
 assert.equal(result.statusCode,201,result.body);
 const {topic:updated,entry}=result.json();
 assert.equal(updated.revision,revision+1);
 assert.equal(updated.workEntries.length,1);
 assert.equal(entry.sources[1].fingerprint,saved.hash);
 assert.equal(entry.observation,'选区甲');
 assert.equal(Object.hasOwn(entry,'expectedSource'),false);
 // A legacy note is also tied to its content, even after fetching a fresh topic revision.
 const overview=(await app.inject(base+'/notes/results/overview')).json();
 const legacyDraft={expectedRevision:updated.revision,sources:[legacy],observation:overview.content};
 assert.equal((await create({...legacyDraft,expectedSource:{target:legacy,hash:saved.hash}})).statusCode,409);
 const linked=await create({...legacyDraft,expectedSource:{target:legacy,hash:overview.hash}});
 assert.equal(linked.statusCode,201,linked.body);
 assert.equal(linked.json().entry.sources[0].fingerprint,overview.hash);
});
