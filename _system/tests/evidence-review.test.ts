import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import {registerWorkspaceRoutes} from '../server/workspace/index';
import {sourceReviewer} from '../server/workspace/source-chain';
import type {ResearchEntry} from '../shared/research-entries';
import type {ResearchTopic} from '../shared/workspace-types';

test('evidence checks are paged, read-only and tied to the active topic revision',async()=>{
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'evidence-check-'));
  const app=Fastify();
  const service=await registerWorkspaceRoutes(app,root,{watch:false});
  try {
    let t=(await app.inject({method:'POST',url:'/api/workspace/topics',payload:{
      title:'Test',experimentPlan:'A plan for comparison',
    }})).json();
    const prefix='/api/workspace/topics/'+t.id;
    const check=(offset=0,revision=t.revision)=>app.inject(prefix+'/evidence-review?revision='+revision+'&offset='+offset);
    const add=async(payload:object)=>{
      const saved=await app.inject({method:'POST',url:prefix+'/entries',payload:{
        kind:'evidence',title:'A test observation',expectedRevision:t.revision,...payload,
      }});
      assert.equal(saved.statusCode,201,saved.body);
      t=saved.json().topic;
      return saved.json().entry as ResearchEntry;
    };
    assert.deepEqual((await check()).json().items,[]);
    const experiment=await add({kind:'experiment'});
    await add({archived:true});
    const linked=await add({sources:[{kind:'research-entry',entryKind:'experiment',entryId:experiment.id}]});
    for(let i=0;i<8;i++)await add({});
    const revision=t.revision;
    const first=(await check()).json();
    assert.equal(first.total,9);
    assert.equal(first.items.length,8);
    assert.deepEqual(first.items[0],{id:linked.id,revision:1,state:'current'});
    assert.equal(first.items[1].state,'unlinked');
    const last=(await check(first.items.length)).json();
    assert.equal(last.items.length,1);
    assert.equal(last.revision,revision);
    assert.equal(new Set([...first.items,...last.items].map(i=>i.id)).size,9);
    for(const offset of [-1,10,0.5])assert.equal((await check(offset)).statusCode,400);
    const update=async(payload:object,expectedEntryRevision:number)=>{
      const response=await app.inject({method:'PATCH',url:prefix+'/entries/'+experiment.id,payload:{
        expectedEntryRevision,expectedRevision:t.revision,...payload,
      }});
      assert.equal(response.statusCode,200,response.body);
      t=response.json().topic;
    };
    await update({observation:'new trial'},1);
    assert.equal((await check(8,revision)).statusCode,409);
    assert.equal((await check()).json().items[0].state,'changed');
    await update({archived:true},2);
    assert.equal((await check()).json().items[0].state,'unavailable');
    assert.equal((await app.inject(prefix+'/entries/'+linked.id+'/source-status?revision=1')).json().statuses[0].state,'unavailable');
  } finally {
    await service.close();await app.close();await fs.rm(root,{recursive:true,force:true});
  }
});

test('one review reads each common source once and compares each recorded version separately',async()=>{
  const ctx={root:'',topic:{id:'one'} as ResearchTopic,resources:[],roots:[]};
  let reads=0;
  const source={label:'Example',fingerprint:'a',capturedAt:'',target:{kind:'resource' as const,resourceId:'r'}};
  const read=async()=>{reads++;return source;};
  const review=sourceReviewer(ctx,read);
  const entry={id:'e',revision:1,sources:[source]} as ResearchEntry;
  assert.equal((await review(entry)).state,'current');
  assert.equal((await review({...entry,id:'f',sources:[{...source,fingerprint:'b'}]})).state,'changed');
  assert.equal(reads,1);
  await sourceReviewer(ctx,read)(entry);
  assert.equal(reads,2);
});
