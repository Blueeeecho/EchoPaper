import test from'node:test';import assert from'node:assert/strict';import fs from'node:fs/promises';import os from'node:os';import path from'node:path';import Fastify from'fastify';
import{registerAiRoutes}from'../server/ai';import{normalizeRegistry}from'../server/model-providers';
import{baiduSignature,shieldTex,translationChunks,translateWithService}from'../server/translation-services';
import{createModelScheduler}from'../server/model-scheduler';
import {volcengineRequest} from '../server/volcengine-translation';
import {moveTranslationSource} from '../src/modelSettings';
import{TRANSLATION_SERVICES}from'../shared/translation-services';import type{ModelProvider,ProviderModel,PublicRegistry}from'../shared/model-providers';
import{configuredTranslationAdapters}from'../src/translationAdapters';
const secret='private-native-key-never-persist',provider=(kind:string):ModelProvider=>{const p=TRANSLATION_SERVICES.find(p=>p.kind===kind)!;return{id:'p-'+kind,label:p.label,kind:p.kind,baseUrl:p.baseUrl||'https://workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',plan:p.quota,auth:p.credentials==='public'?'none':'bearer',enabled:true,includeUsage:false,passReasoning:false,...(kind==='baidu-translate'?{appId:'2015063000000001'}:{}),...(kind==='microsoft-translator'?{region:'eastasia'}:{})};};
const model=(p:ModelProvider):ProviderModel=>({id:'m-'+p.id,providerId:p.id,model:TRANSLATION_SERVICES.find(s=>s.kind===p.kind)!.models[0],label:'翻译引擎',contextWindow:0,reasoning:'none',enabled:true});
async function fixture(externalHarness=false){const root=await fs.mkdtemp(path.join(os.tmpdir(),'echopaper-native-')),app=Fastify(),keys=new Map<string,string>(),calls:{url:string;init:RequestInit;body:any}[]=[];let response:unknown,code=200,mode='normal';await fs.mkdir(path.join(root,'papers/Paper'),{recursive:true});await fs.writeFile(path.join(root,'papers/Paper/project.json'),'{}');app.setErrorHandler((error:any,_req,reply)=>reply.code(error.statusCode||500).send({error:error.message,...error.extra}));await registerAiRoutes(app,root,{externalHarness,getKey:async()=>'',credentials:{read:async p=>keys.get(p.id+'@'+p.baseUrl)||'',write:async(p,key)=>{keys.set(p.id+'@'+p.baseUrl,key);}},fetch:(async(url,init={})=>{let body:any;try{body=JSON.parse(String(init.body));}catch{body=Object.fromEntries(new URLSearchParams(String(init.body)));}calls.push({url:String(url),init,body});if(mode==='wait')return new Promise((_resolve,reject)=>{init.signal?.addEventListener('abort',()=>reject(Error('aborted')),{once:true});});return new Response(JSON.stringify(response),{status:code});})as typeof fetch});return{app,root,keys,calls,setResponse(value:unknown,status=200){response=value;code=status;},async read():Promise<PublicRegistry>{return(await app.inject('/api/ai/providers')).json();},async add(kind:string){const p=provider(kind),m=model(p),r=await app.inject({method:'POST',url:'/api/ai/providers/'+p.id,payload:{expectedRevision:(await this.read()).revision,provider:p,models:[m],...(p.auth==='none'?{}:{key:kind==='volcengine-translate'?'mock-access-id:'+secret:secret})}});assert.equal(r.statusCode,200,r.body);const reg=r.json();const saved=await app.inject({method:'PUT',url:'/api/ai/translations',payload:{expectedRevision:reg.revision,sources:[...reg.translations,{id:'t-'+kind,label:p.label,modelId:m.id,enabled:true,color:'#526c87'}],layout:'stack'}});assert.equal(saved.statusCode,200,saved.body);return{p,m};},translate(kind:string,patch={}){return app.inject({method:'POST',url:'/api/translation-services/translate',payload:{projectId:'Paper',sourceId:'t-'+kind,text:'Evidence supports this conclusion.',target:'zh-CN',source:'pdf',sourceLanguage:'en',...patch}});},async close(){await app.close();await fs.rm(root,{recursive:true,force:true});}};}
for(const kind of TRANSLATION_SERVICES.map(s=>s.kind))test(`${kind}: native payload, language/auth mapping, model test and chat separation`,async()=>{const f=await fixture();try{const{p,m}=await f.add(kind);f.setResponse(kind==='volcengine-translate'?{ResponseMetadata:{},TranslationList:[{Translation:'证据支持结论。'}]}:kind==='deepl'?{translations:[{text:'证据支持结论。'}]}:kind==='microsoft-translator'?[{translations:[{text:'证据支持结论。'}]}]:kind==='baidu-translate'?{trans_result:[{dst:'证据支持结论。'}]}:kind==='niutrans'?{tgt_text:'证据支持结论。'}:{choices:[{message:{content:'证据支持结论。',reasoning_content:'not part of the translation'},finish_reason:'stop'}]});const result=await f.translate(kind);assert.equal(result.statusCode,200,result.body);assert.equal(result.json().text,'证据支持结论。');const call=f.calls.at(-1)!,headers=new Headers(call.init.headers);assert.equal(call.init.redirect,'error');assert.equal(call.url.includes(secret),false);assert.ok(call.url.startsWith(p.baseUrl));
 if(kind==='bilibili-translate'){
  assert.equal(call.url,'https://index-translate.bilibili.com/v1/chat/completions');
  assert.equal(headers.has('authorization'),false);assert.equal(f.keys.size,0);
  assert.equal(call.body.model,'Index-Translate-35B-A3B');assert.equal(call.body.stream,false);
  assert.match(call.body.messages[0].content,/简体中文[\s\S]+Evidence supports this conclusion\./);
 }
 if(kind==='volcengine-translate'){
  assert.equal(call.url,'https://translate.volcengineapi.com/?Action=TranslateText&Version=2020-06-01');
  assert.match(headers.get('authorization')!,/^HMAC-SHA256 Credential=mock-access-id\/\d{8}\/cn-north-1\/translate\/request, SignedHeaders=host;x-date, Signature=[0-9a-f]{64}$/);
  assert.match(headers.get('x-date')!,/^\d{8}T\d{6}Z$/);
  assert.deepEqual(call.body,{SourceLanguage:'en',TargetLanguage:'zh',TextList:['Evidence supports this conclusion.']});
  assert.ok(!JSON.stringify(call).includes(secret));
  assert.ok(!JSON.stringify(await f.read()).includes('mock-access-id'));
  assert.ok(!(await fs.readFile(path.join(f.root,'_system/runtime/model-providers.json'),'utf8')).includes('mock-access-id'));
 }
 if(kind==='deepl'){assert.equal(headers.get('authorization'),'DeepL-Auth-Key '+secret);assert.equal(call.body.target_lang,'ZH');assert.equal(call.body.source_lang,'EN');}
 if(kind==='microsoft-translator'){assert.equal(headers.get('Ocp-Apim-Subscription-Key'),secret);assert.equal(headers.get('Ocp-Apim-Subscription-Region'),'eastasia');assert.equal(new URL(call.url).searchParams.get('to'),'zh-Hans');assert.equal(call.body[0].Text,'Evidence supports this conclusion.');}
 if(kind==='niutrans'){assert.equal(call.body.apikey,secret);assert.equal(call.body.src_text,'Evidence supports this conclusion.');assert.equal(call.body.to,'zh');}
 if(kind==='baidu-translate'){assert.equal(call.body.appid,p.appId);assert.equal(call.body.sign,baiduSignature(p.appId!,call.body.q,call.body.salt,secret));assert.ok(!String(call.init.body).includes(secret));}
 if(['qwen-mt','zhipu-translate','siliconflow-translate'].includes(kind)){assert.equal(headers.get('authorization'),'Bearer '+secret);assert.equal(call.body.messages.length,1);assert.equal(call.body.messages[0].role,'user');assert.equal(call.body.stream,false);assert.ok(!('max_tokens'in call.body));assert.ok(!('reasoning_effort'in call.body));if(kind==='qwen-mt')assert.deepEqual(call.body.translation_options,{source_lang:'English',target_lang:'Chinese'});}
 if(kind==='minimax-translate'){assert.equal(headers.get('authorization'),'Bearer '+secret);assert.equal(call.body.model,'MiniMax-M3.1-Flash');assert.equal(call.body.stream,false);assert.equal(call.body.reasoning_split,true);assert.equal(call.body.reasoning_effort,'low');assert.equal(call.body.messages.length,1);assert.match(call.body.messages[0].content,/Simplified Chinese[\s\S]*Evidence supports this conclusion\.$/);for(const field of ['thinking','tools','context'])assert.ok(!(field in call.body));}
 const config=(await f.app.inject('/api/ai/config')).json();assert.equal(config.models.some((x:any)=>x.id===m.id),false);assert.equal((await f.app.inject({method:'POST',url:'/api/ai/chat',payload:{projectId:'Paper',model:m.id,messages:[{role:'user',content:'hi'}]}})).statusCode,400);
 const reg=await f.read();assert.equal(reg.providers.find(x=>x.id===p.id)?.configured,true);assert.equal(JSON.stringify(reg).includes(secret),false);assert.equal((await fs.readFile(path.join(f.root,'_system/runtime/model-providers.json'),'utf8')).includes(secret),false);assert.deepEqual(normalizeRegistry(reg).providers.find(x=>x.id===p.id)?.appId,p.appId);assert.equal(configuredTranslationAdapters(reg).at(-1)?.queueKey,p.id);
 const tested=await f.app.inject({method:'POST',url:`/api/ai/providers/${p.id}/test`,payload:{modelId:m.id}});assert.equal(tested.statusCode,200,tested.body);assert.equal(tested.json().translation,'证据支持结论。');assert.equal((await f.app.inject({method:'POST',url:`/api/ai/providers/${p.id}/models`,payload:{}})).statusCode,400);const unified=await f.app.inject({method:'POST',url:'/api/ai/translate',payload:{projectId:'Paper',sourceId:'t-'+kind,text:'Evidence supports this conclusion.',target:'zh-CN',source:'pdf',sourceLanguage:'en'}});assert.equal(unified.statusCode,200,unified.body);assert.match(unified.headers['content-type']||'',/ndjson/);const packets=unified.body.trim().split('\n').map(line=>JSON.parse(line));assert.deepEqual(packets.map(packet=>packet.type),['delta','done']);assert.equal(packets[0].text,'证据支持结论。');assert.equal(packets[1].finishReason,'stop');
 }finally{await f.close();}});
test('MiniMax translation uses a separate credential even when the assistant has the same model and URL',async()=>{
 const f=await fixture();try{
  const translation=provider('minimax-translate'),translationModel=model(translation),assistantKey='fake-minimax-assistant-key';
  const assistant:ModelProvider={...translation,id:'minimax-assistant-fixture',kind:'minimax',label:'MiniMax 助手'};
  const assistantModel:ProviderModel={...translationModel,id:'minimax-assistant-model',providerId:assistant.id,contextWindow:1_000_000};
  const save=(provider:ModelProvider,model:ProviderModel,expectedRevision:string,key?:string)=>f.app.inject({method:'POST',url:'/api/ai/providers/'+provider.id,payload:{provider,models:[model],expectedRevision,key}});
  const assistantSaved=await save(assistant,assistantModel,(await f.read()).revision,assistantKey);assert.equal(assistantSaved.statusCode,200,assistantSaved.body);
  const translationSaved=await save(translation,translationModel,assistantSaved.json().revision);assert.equal(translationSaved.statusCode,200,translationSaved.body);
  assert.equal(translationSaved.json().providers.find((entry:ModelProvider)=>entry.id===translation.id).configured,false);
  assert.equal((await f.app.inject({method:'POST',url:`/api/ai/providers/${translation.id}/test`,payload:{modelId:translationModel.id}})).statusCode,503);assert.equal(f.calls.length,0);
  const {p}=await f.add('minimax-translate');
  f.setResponse({base_resp:{status_code:1004,status_msg:assistantKey}});
  const failure=await f.translate('minimax-translate');assert.equal(failure.statusCode,502);assert.ok(!failure.body.includes(assistantKey));assert.ok(!failure.body.includes(secret));
  assert.equal(new Headers(f.calls[0].init.headers).get('authorization'),'Bearer '+secret);
  assert.equal(f.keys.get(assistant.id+'@'+assistant.baseUrl),assistantKey);assert.equal(f.keys.get(p.id+'@'+p.baseUrl),secret);
  const registry=await f.read();
  for(const reserved of ['minimax','baidu-doc-parse','aistudio-paddleocr'])assert.throws(()=>normalizeRegistry({...registry,providers:[{...p,id:reserved}],models:[],translations:[]}),/保留给其他用途/);
 }finally{await f.close();}
});
test('translation failures never echo upstream secrets and incomplete replies are not successful',async()=>{const f=await fixture();try{await f.add('qwen-mt');for(const[data,status]of[[{error:{message:secret}},401],[{choices:[{message:{content:'partial'},finish_reason:'length'}]},200],[{unexpected:secret},200],[{error:secret},429]]as const){f.setResponse(data,status);const response=await f.translate('qwen-mt');assert.equal(response.statusCode,status===429?429:502,response.body);assert.equal(response.body.includes(secret),false);assert.ok(!response.json().text);}f.setResponse({choices:[{message:{content:'完成'},finish_reason:'stop'}]});assert.equal((await f.translate('qwen-mt')).statusCode,200);}finally{await f.close();}});
test('source and project validation occurs before sending text; stale edits cannot write credentials',async()=>{const f=await fixture();try{const{p,m}=await f.add('deepl');for(const patch of[{projectId:'Missing'},{sourceId:'missing'},{text:' '},{text:'x'.repeat(6001)},{target:'fr'},{source:'wrong'},{sourceLanguage:'fr'}])assert.ok((await f.translate('deepl',patch)).statusCode>=400);assert.equal(f.calls.length,0);const reg=await f.read();assert.equal((await f.app.inject({method:'POST',url:'/api/ai/providers/'+p.id,payload:{expectedRevision:'stale',provider:p,models:[m],key:'do-not-write'}})).statusCode,409);assert.ok(!Array.from(f.keys.values()).includes('do-not-write'));const response=await f.app.inject({method:'PUT',url:'/api/ai/translations',payload:{expectedRevision:reg.revision,sources:reg.translations.map(s=>({...s,enabled:false})),layout:'columns'}});assert.equal(response.statusCode,200);assert.equal((await f.translate('deepl')).statusCode,400);assert.equal(f.calls.length,0);}finally{await f.close();}});
test('TeX commands, citation keys and formulas restore exactly; damaged placeholders reject',()=>{const text=String.raw`\section{Evidence} Text \citep{some-key} and \ref{fig:x}: $E=mc^2$ \textbf{useful help}.`,shield=shieldTex(text);assert.ok(!shield.text.includes('some-key'));assert.ok(!shield.text.includes('E=mc^2'));assert.equal(shield.restore(shield.text.replace('Evidence','证据').replace('useful help','有效帮助')),text.replace('Evidence','证据').replace('useful help','有效帮助'));assert.throws(()=>shield.restore('missing tokens'),/LaTeX/);assert.throws(()=>shield.restore(shield.text+shield.text),/LaTeX/);const long=shield.text+'测试🖋'.repeat(1000),chunks=translationChunks(long,900);assert.equal(chunks.join(''),long);assert.ok(chunks.every(c=>Buffer.byteLength(c)<=900));assert.ok(chunks.every(c=>!c.includes('\ufffd')));assert.equal(shield.restore(chunks.join('')).includes(String.raw`\citep{some-key}`),true);});
test('Baidu MD5 signature and quota errors, auto-language mapping and account fields',async()=>{assert.equal(baiduSignature('2015063000000001','apple','1435660288','12345678'),'f89f9594663708c1605f3d736d01d2d4');const f=await fixture();try{await f.add('baidu-translate');f.setResponse({error_code:'54004',error_msg:secret});const r=await f.translate('baidu-translate',{sourceLanguage:'auto',target:'en'});assert.equal(r.statusCode,502);assert.match(r.body,/额度/);assert.ok(!r.body.includes(secret));assert.equal(f.calls[0].body.from,'auto');const reg=await f.read();const p=provider('baidu-translate');assert.throws(()=>normalizeRegistry({...reg,providers:reg.providers.map(x=>x.id===p.id?{...x,appId:''}:x)}),/APP ID/);assert.throws(()=>normalizeRegistry({...reg,models:reg.models.map(x=>x.providerId===p.id?{...x,contextWindow:1000}:x)}),/上下文/);}finally{await f.close();}});
test('cancellation prevents an upstream request, and public catalog does not imply configured services',async()=>{const f=await fixture();try{const catalog=(await f.app.inject('/api/translation-services')).json();assert.ok(catalog.services.some((s:any)=>s.kind==='siliconflow-translate'));assert.equal((await f.read()).providers.length,1);const controller=new AbortController();controller.abort();const p=provider('deepl');await assert.rejects(translateWithService(p,model(p),secret,{text:'Evidence',target:'en',source:'pdf'},controller.signal,async()=>{throw Error('must not call');}));assert.equal(f.calls.length,0);}finally{await f.close();}});

test('model scheduler dispatches interactive requests ahead of queued background work',async()=>{
 const scheduler=createModelScheduler(),p=provider('qwen-mt'),signal=new AbortController().signal,order:string[]=[];
 const hold1=await scheduler.acquire(p,'translation',signal,'background');
 const hold2=await scheduler.acquire(p,'translation',signal,'background');
 const bg=scheduler.acquire(p,'translation',signal,'background').then(release=>{order.push('background');release();});
 const interactive=scheduler.acquire(p,'translation',signal,'interactive').then(release=>{order.push('interactive');release();});
 hold1();hold2();
 await Promise.all([bg,interactive]);
 assert.deepEqual(order,['interactive','background']);
});
test('Volcengine signs exact bytes, handles auto-detection and splits long text at the service limit',async()=>{
 const request=volcengineRequest('fixture-id:fixture-secret','Hello.','auto','zh-CN',new Date('2026-12-29T08:59:01.123Z'));
 assert.deepEqual(JSON.parse(request.body),{TargetLanguage:'zh',TextList:['Hello.']});
 // Independently calculated with Python hmac + hashlib, using only synthetic values.
 assert.ok(request.headers.Authorization.endsWith('Signature=89a53ca26813d4225498ec14b1a778514eb2c6153bd08bd248d60c23dc4d8a0b'));
 const f=await fixture();try{
  await f.add('volcengine-translate');
  f.setResponse({TranslationList:[{Translation:'ok'}]});
  const text='测'.repeat(4999)+'😀'+'B'.repeat(200);
  const result=await f.translate('volcengine-translate',{text,sourceLanguage:'auto',target:'en'});
  assert.equal(result.statusCode,200,result.body);
  assert.equal(f.calls.length,2);
  assert.ok(f.calls.every(c=>!('SourceLanguage' in c.body)&&c.body.TargetLanguage==='en'&&Array.from(c.body.TextList[0]).length<=5000));
  assert.equal(f.calls.map(c=>c.body.TextList[0]).join(''),text);
 }finally{await f.close();}
});
test('both new services reject bad credentials, wrong hosts, invalid models and upstream errors without leaking secrets',async()=>{
 const f=await fixture();try{
  const revision=(await f.read()).revision;
  for(const kind of ['volcengine-translate','bilibili-translate']){
   const p=provider(kind),m=model(p);
   const submit=(patch:Partial<ModelProvider>,key?:string,engine=m.model)=>f.app.inject({
    method:'POST',url:'/api/ai/providers/'+p.id,payload:{expectedRevision:revision,provider:{...p,...patch},models:[{...m,model:engine}],key}
   });
   const valid=p.auth==='none'?undefined:'mock-id:'+secret;
   for(const response of [
    await submit({baseUrl:'https://other.example.test/v1'},valid),
    await submit({auth:p.auth==='none'?'bearer':'none'},valid),
    await submit({},valid,'fake-model'),await submit({},secret)
   ]){
    assert.equal(response.statusCode,400,response.body);assert.ok(!response.body.includes(secret));
   }
  }
  assert.equal(f.keys.size,0);assert.equal(f.calls.length,0);assert.equal((await f.read()).revision,revision);
  for(const kind of ['volcengine-translate','bilibili-translate']){
   await f.add(kind);
   f.setResponse({ResponseMetadata:{Error:{Code:'-400',Message:secret}},error:{message:secret}});
   const failure=await f.translate(kind);assert.equal(failure.statusCode,502);assert.ok(!failure.body.includes(secret));
   f.setResponse(kind==='bilibili-translate'?{choices:[{finish_reason:'length',message:{content:'partial'}}]}:{TranslationList:[]});
   assert.equal((await f.translate(kind)).statusCode,502);
   f.setResponse({message:secret},429);assert.equal((await f.translate(kind)).statusCode,429);
  }
 }finally{await f.close();}
});
test('plugin mode adds and reorders translations without changing prior credentials or disabled sources',async()=>{
 const f=await fixture(true);try{
  await f.add('zhipu-translate');await f.add('niutrans');
  const initial=await f.read(),keys=new Map(f.keys);
  const save=(expectedRevision:string,sources:PublicRegistry['translations'])=>f.app.inject({
   method:'PUT',url:'/api/ai/translations',payload:{expectedRevision,sources,layout:initial.translationLayout}
  });
  const before=initial.translations.map((s,i)=>i?{...s,enabled:false}:s);
  assert.equal((await save(initial.revision,before)).statusCode,200);
  await f.add('bilibili-translate');await f.add('volcengine-translate');
  const after=await f.read();assert.deepEqual(after.translations.slice(0,before.length),before);
  for(const [id,value] of keys)assert.equal(f.keys.get(id),value);
  assert.equal(f.calls.length,0);
  const moved=moveTranslationSource(after.translations,after.translations.length-1,0);
  const disabled=moved.map((s,i)=>i? s : {...s,enabled:false});
  assert.equal((await save(after.revision,disabled)).statusCode,200);
  assert.equal((await save(after.revision,moved)).statusCode,409);
  assert.deepEqual((await f.read()).translations,disabled);
  assert.equal((await f.translate('volcengine-translate')).statusCode,400);
  assert.equal((await f.translate('niutrans')).statusCode,400);assert.equal(f.calls.length,0);
  assert.equal((await save((await f.read()).revision,moved)).statusCode,200);
  assert.deepEqual(configuredTranslationAdapters(await f.read()).map(a=>a.id),moved.filter(s=>s.enabled).map(s=>s.id));
  f.setResponse({TranslationList:[{Translation:'证据。'}]});
  assert.equal((await f.translate('volcengine-translate')).statusCode,200);
  f.setResponse({choices:[{message:{content:'证据。'},finish_reason:'stop'}]});
  const response=await f.app.inject({method:'POST',url:'/api/ai/translate',payload:{
   sourceId:'t-bilibili-translate',projectId:'Paper',text:'Evidence.',target:'zh-CN',source:'pdf'
  }});
  assert.equal(response.statusCode,200,response.body);assert.match(response.body,/证据/);
  assert.equal(new Headers(f.calls.at(-1)?.init.headers).has('authorization'),false);
 }finally{await f.close();}
});
