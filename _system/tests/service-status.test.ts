import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import Fastify from 'fastify';
import {registerAiRoutes} from '../server/ai';
import {emptyAssistant,registryPath} from '../server/model-providers';
import {registerBilingualRoutes} from '../server/workspace/bilingual';
import {parseDocument} from '../server/workspace/document-layout';
import {hasKeychainEntry,invalidateKeychain} from '../server/keychain';
import {spawnSync} from 'node:child_process';
import {pythonExecutable} from '../server/platform';

test('macOS helper disallows UI before a passive query', {skip:process.platform!=='darwin'},()=>{
 const result=spawnSync(pythonExecutable(),['tests/keychain-bridge.py'],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
});

// Run the real registry and OCR routes against a disposable substitute for the
// credential helper. Nothing in the test contacts the system keychain.
test('status checks never request secret data, and a denied read can be retried', {skip:process.platform==='win32'},async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'ep-status-'));
 const stub=path.join(root,'bridge.cjs'),log=path.join(root,'calls'),registry=path.join(root,registryPath);
 const oldPython=process.env.ECHOPAPER_PYTHON_PATH,oldRoot=process.env.WORKBENCH_ROOT;
 const app=Fastify();
 t.after(async()=>{
  await app.close();
  if(oldPython===undefined)delete process.env.ECHOPAPER_PYTHON_PATH;else process.env.ECHOPAPER_PYTHON_PATH=oldPython;
  if(oldRoot===undefined)delete process.env.WORKBENCH_ROOT;else process.env.WORKBENCH_ROOT=oldRoot;
  await rm(root,{recursive:true,force:true});
 });
 await writeFile(stub,`#!/usr/bin/env node
const fs=require('node:fs'), [,mode,provider]=process.argv.slice(2);
fs.appendFileSync(__dirname+'/calls',mode+' '+provider+'\\n');
if(mode==='exists')process.exit(provider==='baidu-doc-parse'?3:0);
if(mode==='read'||mode==='authorize'){
 if(!fs.existsSync(__dirname+'/allow'))process.exit(4);
 process.stdout.write('test-only-'+provider);
}else process.exit(9);
`,{mode:0o700});
 process.env.ECHOPAPER_PYTHON_PATH=stub;
 process.env.WORKBENCH_ROOT=root;
 const data=JSON.stringify({
  version:2,assistant:emptyAssistant(),translationLayout:'stack',
  providers:[{id:'text',kind:'niutrans',baseUrl:'https://example.invalid',label:'Test',plan:'',auth:'bearer',enabled:true,includeUsage:false,passReasoning:false}],
  models:[{id:'m1',providerId:'text',model:'text-translation',label:'Text',contextWindow:0,reasoning:'none',enabled:true}],
  translations:[{id:'s1',modelId:'m1',label:'Test',color:'#123456',enabled:true}],
 });
 await mkdir(path.dirname(registry),{recursive:true});await writeFile(registry,data);
 const upstream=async()=>{throw Error('unexpected network request');};
 const providers=await registerAiRoutes(app,root,{externalHarness:true,fetch:upstream});
 let probes=0;
 const ocr=registerBilingualRoutes(app,root,{resourceFile:async()=>{throw Error('unexpected file request');}},{
  fetch:async()=>{probes++;return Response.json({code:11001},{status:404});},
 });
 const [status,translation]=await Promise.all([app.inject('/api/workspace/bilingual/credential'),app.inject('/api/ai/providers')]);
 assert.deepEqual(status.json().engines,{'unlimited-ocr':false,'aistudio-vl':true});
 assert.equal(translation.json().models[0].configured,true);
 const provider=translation.json().providers[0];
 await Promise.all([ocr.engineOptions(),providers.publicConfig(),ocr.engineOptions()]);
 const calls=async()=>(await readFile(log,'utf8')).trim().split('\n');
 assert.deepEqual((await calls()).sort(),['exists aistudio-paddleocr','exists baidu-doc-parse','exists text']);
 const probe=()=>app.inject({method:'POST',url:'/api/workspace/bilingual/credential/test',payload:{engine:'aistudio-vl'}});
 await assert.rejects(parseDocument(Buffer.alloc(0),'example.pdf',{fetch:upstream},new AbortController().signal,'aistudio-vl'),
  process.platform==='darwin'?{statusCode:403,extra:{code:'credential_locked'}}:/尚未配置/);
 const refused=await probe();
 if(process.platform==='darwin')assert.match(refused.body,/已保留原凭据/);
 else assert.equal(refused.json().ok,false);
 assert.equal(probes,0);
 assert.equal((await app.inject('/api/workspace/bilingual/credential?engine=aistudio-vl')).json().configured,true);
 if(process.platform==='darwin')await assert.rejects(providers.getKey(provider),/已保留原凭据/);
 else assert.equal(await providers.getKey(provider),'');
 assert.equal((await providers.publicConfig()).models[0].configured,true);
 await writeFile(path.join(root,'allow'),'');
 assert.equal((await probe()).json().ok,true);
 assert.equal(probes,1);
 assert.equal(await providers.getKey(provider),'test-only-text');
 assert.equal(await providers.getKey(provider),'test-only-text');
 assert.deepEqual((await calls()).slice(3),['read aistudio-paddleocr','authorize aistudio-paddleocr','read text','authorize aistudio-paddleocr','read text']);
 assert.equal(await readFile(registry,'utf8'),data);
 invalidateKeychain(provider.id,provider.baseUrl);
 assert.equal(await hasKeychainEntry(provider.id,provider.baseUrl),true);
 assert.equal((await calls()).at(-1),'exists text');
});
