import { internalRoot } from './layout.ts';
import fs from'node:fs/promises';
import path from'node:path';
import type{FastifyInstance}from'fastify';
import{hasKeychainEntry,readKeychain,writeKeychain}from'./keychain';
import{DEFAULT_MODELS,DEFAULT_PROVIDER,isDedicatedTranslationSource,isTranslationService,modelEfforts,type ModelProvider,type ProviderModel,type ModelRegistry,type PublicRegistry,type TranslationSource,type ModelConfigPurpose}from'../shared/model-providers';
import{HttpError,assertNoSymlinks}from'./security';
import{atomicWrite,hash,withLock}from'./storage';
import{readCompletion}from'./ai-completion';
import{TRANSLATION_SERVICES,translationServicePreset}from'../shared/translation-services';
import{volcengineCredential}from'./volcengine-translation';
import{translateWithService}from'./translation-services';
import{AGENT_TOOL_IDS,DEFAULT_AGENT_LIMITS,defaultAgentDefinitions,type AssistantSettings,type AgentLimits}from'../shared/agent-types';
import{createModelScheduler,type ModelScheduler}from'./model-scheduler';
export const registryPath='_system/runtime/model-providers.json';
const ocrCredentialIds=new Set(['baidu-doc-parse','aistudio-paddleocr']);
const id=(v:unknown)=>{if(typeof v!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(v))throw new HttpError(400,'配置编号无效。');return v;};
const text=(v:unknown,label:string,max=200)=>{if(typeof v!=='string'||v.length>max||/[\x00-\x1f]/.test(v))throw new HttpError(400,`${label}无效。`);return v.trim();};
export function normalizeBaseUrl(value:unknown):string{let url:URL;try{url=new URL(text(value,'API 地址',2000));}catch{throw new HttpError(400,'请填写完整的 API Base URL。');}if(/sk-[A-Za-z0-9_-]{15,}/.test(url.href)||url.username||url.password||url.search||url.hash||!['https:','http:'].includes(url.protocol)||url.protocol==='http:'&&!['127.0.0.1','localhost','[::1]'].includes(url.hostname))throw new HttpError(400,'远程 API 请使用 HTTPS；本机 localhost / 127.0.0.1 可使用 HTTP。地址中不能包含密钥、查询参数或片段。');url.pathname=url.pathname.replace(/\/(?:chat\/completions|models)\/?$/,'').replace(/\/+$/,'');return url.href.replace(/\/$/,'');}
export function emptyAssistant():AssistantSettings{return{modelIds:[],defaultModelId:null,roles:defaultAgentDefinitions(),limits:{...DEFAULT_AGENT_LIMITS}};}
export function normalizeAssistant(raw:any,models:ProviderModel[],providers:ModelProvider[],options:{allowMissingCoordinator?:boolean}={}):AssistantSettings{
 if(!raw||!Array.isArray(raw.modelIds)||raw.modelIds.length>200||new Set(raw.modelIds).size!==raw.modelIds.length||!Array.isArray(raw.roles)||raw.roles.length<1||raw.roles.length>32)throw new HttpError(400,'助手用途或角色配置无效。');
 const modelIds=raw.modelIds.map((value:unknown)=>{const valueId=id(value),model=models.find(m=>m.id===valueId),provider=providers.find(p=>p.id===model?.providerId);if(!model||!provider||isTranslationService(provider))throw new HttpError(400,'助手只能选择目录中的聊天模型；请先解除助手用途引用后再移除模型。');return valueId;});
 if(raw.defaultModelId!==null&&(typeof raw.defaultModelId!=='string'||!modelIds.includes(raw.defaultModelId)))throw new HttpError(400,'助手默认模型必须来自助手白名单；未选择时请留空。');
 const roles=raw.roles.map((role:any)=>{if(!role||typeof role.enabled!=='boolean'||!Array.isArray(role.tools)||role.tools.some((tool:unknown)=>!AGENT_TOOL_IDS.includes(tool as any))||new Set(role.tools).size!==role.tools.length)throw new HttpError(400,'角色工具配置无效。');
  if(role.modelId!==null&&(typeof role.modelId!=='string'||!modelIds.includes(role.modelId)))throw new HttpError(400,'角色模型必须来自助手白名单，或继承助手默认模型。');
  const name=text(role.name,'角色名称',80),description=text(role.description,'角色说明',500);if(!name||typeof role.instructions!=='string'||role.instructions.length>20000||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(role.instructions))throw new HttpError(400,'角色名称或提示词无效。');
  return{id:id(role.id),name,description,instructions:role.instructions,modelId:role.modelId,tools:[...role.tools],enabled:role.enabled,maxSteps:0};
 });
 if(new Set(roles.map((role:any)=>role.id)).size!==roles.length)throw new HttpError(400,'角色编号重复。');
 if(!options.allowMissingCoordinator&&!roles.some((role:any)=>role.id==='coordinator'&&role.enabled))throw new HttpError(400,'主助手必须保留并保持启用；专业角色均为可选，可以全部停用或删除。');
 const bounds:Record<Exclude<keyof AgentLimits,'modelCalls'|'tokens'|'repairRounds'>,[number,number]>={minutes:[1,1440],parallelAgents:[1,8]};const limits:AgentLimits={modelCalls:0,tokens:0,minutes:60,parallelAgents:3,repairRounds:0};
 for(const[name,[min,max]]of Object.entries(bounds)){const value=raw.limits?.[name];if(!Number.isSafeInteger(value)||value<min||value>max)throw new HttpError(400,`运行设置 ${name} 无效（${min}–${max}）。`);limits[name as keyof AgentLimits]=value;}
 return{modelIds,defaultModelId:raw.defaultModelId,roles,limits};
}
/** v1 is migrated in memory; the legacy default is used only during migration. */
export function normalizeRegistry(raw:any,legacyDefault?:unknown,options:{allowMissingCoordinator?:boolean}={}):ModelRegistry{
 if(!raw||![1,2].includes(raw.version)||!Array.isArray(raw.providers)||!Array.isArray(raw.models)||!Array.isArray(raw.translations)||raw.providers.length>32||raw.models.length>200||raw.translations.length>50)throw new HttpError(400,'模型服务配置无效或条目过多。');
 const unique=(items:{id:string}[])=>{if(new Set(items.map(x=>x.id)).size!==items.length)throw new HttpError(400,'配置编号重复。');};
 const providers:ModelProvider[]=raw.providers.map((p:any)=>{
  if(!p||!['minimax','openai-compatible',...TRANSLATION_SERVICES.map(s=>s.kind)].includes(p.kind)||!['bearer','none'].includes(p.auth)||[p.enabled,p.includeUsage,p.passReasoning].some(v=>typeof v!=='boolean'))throw new HttpError(400,'模型服务字段无效。');
  const providerId=id(p.id),translation=isTranslationService(p);
  if(ocrCredentialIds.has(providerId)||translation&&providerId===DEFAULT_PROVIDER.id)throw new HttpError(400,'此连接编号已保留给其他用途，请使用新连接编号。');
  const preset=translationServicePreset(p.kind),baseUrl=normalizeBaseUrl(p.baseUrl);
  if(translation&&p.auth!==(preset?.credentials==='public'?'none':'bearer'))throw new HttpError(400,'翻译服务认证方式与接口不匹配。');
  if(preset?.credentials&&baseUrl!==preset.baseUrl)throw new HttpError(400,'此翻译服务仅支持官方 API 地址。');
  const appId=p.kind==='baidu-translate'?text(p.appId,'APP ID',64):undefined,region=p.kind==='microsoft-translator'?text(p.region??'','区域',64):undefined;
  if(appId!==undefined&&!/^[0-9]{1,64}$/.test(appId))throw new HttpError(400,'请填写百度 APP ID（数字）。');
  if(region!==undefined&&!/^[a-zA-Z0-9-]*$/.test(region))throw new HttpError(400,'Region 只允许字母、数字和连字符。');
  const label=text(p.label,'服务名称',80);if(!label)throw new HttpError(400,'请填写服务名称。');
  return{id:providerId,label,kind:p.kind,baseUrl,plan:text(p.plan,'套餐说明',120),auth:p.auth,enabled:p.enabled,includeUsage:p.includeUsage,passReasoning:p.passReasoning,...(appId!==undefined?{appId}:{}),...(region!==undefined?{region}:{}),...(p.rateLimitGroup!==undefined&&p.rateLimitGroup!==''?{rateLimitGroup:id(p.rateLimitGroup)}:{}),...(typeof p.updatedAt==='string'&&Number.isFinite(Date.parse(p.updatedAt))?{updatedAt:p.updatedAt}:{})};
 });unique(providers);
 const models:ProviderModel[]=raw.models.map((m:any)=>{if(!m||!providers.some(p=>p.id===m.providerId)||!['none','standard','extended'].includes(m.reasoning)||typeof m.enabled!=='boolean'||!Number.isSafeInteger(m.contextWindow)||(isTranslationService(providers.find(p=>p.id===m.providerId)!)?m.contextWindow!==0||m.reasoning!=='none':m.contextWindow<1000||m.contextWindow>10_000_000)||m.toolCalling!==undefined&&!['unknown','supported','unsupported'].includes(m.toolCalling))throw new HttpError(400,'请设置有效的模型、所属服务及上下文窗口（1000–10000000 tokens）。');const model=text(m.model,'模型 ID',240),label=text(m.label,'模型名称',100);if(!model||!label)throw new HttpError(400,'请填写模型 ID 与显示名称。');const owner=providers.find(p=>p.id===m.providerId)!;if(isTranslationService(owner)&&!(owner.kind==='bilibili-translate'?model===translationServicePreset(owner.kind)!.models[0]:owner.kind==='qwen-mt'?/^qwen-mt-[A-Za-z0-9._-]+$/.test(model):['siliconflow-translate','zhipu-translate','minimax-translate'].includes(owner.kind)?true:model==='text-translation'))throw new HttpError(400,'请使用此服务的专用翻译引擎。');return{id:id(m.id),providerId:m.providerId,model,label,contextWindow:m.contextWindow,reasoning:m.reasoning,enabled:m.enabled,toolCalling:m.toolCalling??(isTranslationService(owner)?'unsupported':owner.kind==='minimax'&&model==='MiniMax-M3.1-Flash'?'supported':'unknown')};});unique(models);
 const translations:TranslationSource[]=raw.translations.map((s:any)=>{if(!s||!models.some(m=>m.id===s.modelId)||typeof s.enabled!=='boolean'||typeof s.color!=='string'||!/^#[a-fA-F0-9]{6}$/.test(s.color))throw new HttpError(400,'翻译来源配置无效；请先解除翻译用途引用后再移除模型。');const label=text(s.label,'翻译来源名称',80);if(!label)throw new HttpError(400,'请填写翻译来源名称。');return{id:id(s.id),label,modelId:s.modelId,enabled:s.enabled,color:s.color};});unique(translations);
 let assistant:AssistantSettings;
 if(raw.version===1){const modelIds=models.filter(m=>!isTranslationService(providers.find(p=>p.id===m.providerId)!)).map(m=>m.id),selected=models.find(m=>m.id===legacyDefault&&m.enabled&&modelIds.includes(m.id)&&providers.some(p=>p.id===m.providerId&&p.enabled));assistant={...emptyAssistant(),modelIds,defaultModelId:selected?.id??null};}
 else assistant=normalizeAssistant(raw.assistant,models,providers,options);
 if(!['stack','columns'].includes(raw.translationLayout))throw new HttpError(400,'翻译布局无效。');return{version:2,providers,models,assistant,translations,translationLayout:raw.translationLayout};
}
export function modelReferences(data:ModelRegistry,modelId:string):string[]{return[...(data.assistant.modelIds.includes(modelId)?['AI 助手']:[]),...data.assistant.roles.filter(role=>role.modelId===modelId).map(role=>'角色：'+role.name),...data.translations.filter(source=>source.modelId===modelId).map(source=>'翻译：'+source.label)];}
interface CredentialStore{has?:(provider:ModelProvider)=>Promise<boolean>;read:(provider:ModelProvider)=>Promise<string>;write:(provider:ModelProvider,key:string)=>Promise<void>}
export interface ProviderOptions{translationOnly?:boolean;onChanged?:(purpose?:ModelConfigPurpose)=>void;scheduler?:ModelScheduler;getKey?:()=>Promise<string>;credentials?:CredentialStore;fetch?:typeof fetch}
export function createProviderRegistry(workspaceRoot:string,options:ProviderOptions={}){
 const scheduler=options.scheduler??createModelScheduler();
 const legacy=(p:ModelProvider)=>!isTranslationService(p)&&p.id===DEFAULT_PROVIDER.id&&p.baseUrl===DEFAULT_PROVIDER.baseUrl;
 async function legacySettings(){const filename=await assertNoSymlinks(internalRoot(workspaceRoot),'_system/runtime/ai-settings.json',true);try{if((await fs.stat(filename)).size>65536)throw new HttpError(413,'旧 AI 设置超过迁移上限。');return JSON.parse(await fs.readFile(filename,'utf8'));}catch(error){if(error instanceof HttpError)throw error;return null;}}
 async function readAll(){
  const filename=await assertNoSymlinks(internalRoot(workspaceRoot),registryPath,true);let raw:string;
  try{if((await fs.stat(filename)).size>2*1024*1024)throw new HttpError(413,'模型服务配置过大。');raw=await fs.readFile(filename,'utf8');}
  catch(error:any){if(error.code!=='ENOENT')throw error;const settings=await legacySettings(),selected=DEFAULT_MODELS.find(m=>m.id===settings?.defaultModel);const data:ModelRegistry={version:2,providers:[{...DEFAULT_PROVIDER}],models:structuredClone(DEFAULT_MODELS),assistant:{...emptyAssistant(),modelIds:settings?DEFAULT_MODELS.map(m=>m.id):[],defaultModelId:selected?.id??null},translations:[],translationLayout:'stack'};return{data,revision:hash('initial:'+JSON.stringify(data)),exists:false};}
  try{const parsed=JSON.parse(raw),settings=parsed.version===1?await legacySettings():null,data=normalizeRegistry(parsed,settings?.defaultModel,{allowMissingCoordinator:true}),warnings=data.assistant.roles.some(role=>role.id==='coordinator'&&role.enabled)?[]:['主助手缺失或停用，请在助手设置中恢复或启用；模型选择不会自动更改。'];return{data,revision:hash(parsed.version===1?raw+'\0legacy-default:'+JSON.stringify(settings?.defaultModel??null):raw),exists:true,warnings};}
  catch{throw new HttpError(409,'本机模型服务配置损坏，原文件已保留，请检查或恢复备份。');}
 }
 // Keep the stored assistant settings available to standalone mode while exposing only translation in this mode.
 async function read(){
  const snapshot=await readAll();
  if(!options.translationOnly)return snapshot;
  const {data,revision,exists}=snapshot;
  const providers=data.providers.filter(isTranslationService);
  return {revision,exists,data:{
   ...data,
   providers,
   models:data.models.filter(model=>providers.some(provider=>provider.id===model.providerId)),
   translations:data.translations.filter(source=>isDedicatedTranslationSource(data,source)),
   assistant:{...emptyAssistant(),roles:[]},
  }};
 }
 async function getKey(provider:ModelProvider,mode:'read'|'authorize'='read'){
  if(options.translationOnly&&!isTranslationService(provider))throw new HttpError(403,'外部宿主模式仅管理专用翻译服务。');
  if(provider.auth==='none')return'';
  if(legacy(provider)&&options.getKey)return options.getKey().catch(()=>'');
  if(options.credentials)return options.credentials.read(provider).catch(()=>'');
  return readKeychain(provider.id,provider.baseUrl,mode);
 }
 async function isConfigured(provider:ModelProvider):Promise<boolean>{
  if(provider.auth==='none')return true;
  // Injected stores may supply only a read function. The OS bridge always uses a non-interactive existence check.
  if(legacy(provider)&&options.getKey)return !!await getKey(provider);
  if(options.credentials?.has)return options.credentials.has(provider).catch(()=>false);
  if(options.credentials)return !!await getKey(provider);
  return hasKeychainEntry(provider.id,provider.baseUrl);
 }
 async function publicConfig():Promise<PublicRegistry>{
  const snapshot=await read(),{data,revision}=snapshot;const providers=await Promise.all(data.providers.map(async p=>({...p,configured:await isConfigured(p)})));
  const models=data.models.map(m=>{const p=providers.find(p=>p.id===m.providerId)!;return{...m,configured:p.enabled&&m.enabled&&p.configured,providerLabel:p.label,plan:p.plan,efforts:modelEfforts(m),cacheVersion:hash(JSON.stringify(['translation-v2',m.model,m.providerId,m.enabled,m.reasoning,p.kind,p.baseUrl,p.appId,p.region,p.updatedAt,p.enabled,p.includeUsage])).slice(0,20)};});
  const translationFingerprint=hash(JSON.stringify(data.translations.filter(source=>source.enabled&&isDedicatedTranslationSource(data,source)).map(source=>[source.id,source.modelId,source.enabled,models.find(m=>m.id===source.modelId)?.cacheVersion,models.find(m=>m.id===source.modelId)?.configured]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])))));
  const assistantFingerprint=hash(JSON.stringify([data.assistant,models.filter(m=>data.assistant.modelIds.includes(m.id))]));
  return{...data,revision,translationFingerprint,assistantFingerprint,providers,models,...('warnings'in snapshot&&snapshot.warnings?.length?{warnings:snapshot.warnings}:{})};
 }
 async function save(expected:unknown,change:(data:ModelRegistry)=>Promise<ModelRegistry>|ModelRegistry,purpose:ModelConfigPurpose='connections'){return withLock(`providers:${workspaceRoot}`,async()=>{const{data,revision}=await readAll();if(expected!==revision)throw new HttpError(409,'模型配置已被其他窗口修改，请重新载入后比较；当前表单仍保留。');const next=normalizeRegistry(await change(data),undefined,{allowMissingCoordinator:options.translationOnly});
  for(const source of next.translations){
   if(isDedicatedTranslationSource(next,source))continue;
   const previous=data.translations.find(item=>item.id===source.id&&item.modelId===source.modelId);
   if(!previous||isDedicatedTranslationSource(data,previous)||source.enabled&&!previous.enabled)throw new HttpError(400,'翻译来源只能绑定翻译服务，不能添加或启用助手模型。');
  }
  await assertNoSymlinks(internalRoot(workspaceRoot),registryPath,true);await fs.mkdir(path.join(internalRoot(workspaceRoot),'_system/runtime'),{recursive:true});await atomicWrite(path.join(internalRoot(workspaceRoot),registryPath),JSON.stringify(next,null,2)+'\n');await fs.chmod(path.join(internalRoot(workspaceRoot),registryPath),0o600);options.onChanged?.(purpose);return publicConfig();});}
 async function saveProvider(expected:unknown,provider:any,models:any,key?:unknown){
  if(!Array.isArray(models)||models.some(m=>m?.providerId!==provider?.id)){
   throw new HttpError(400,'请提供此服务的有效模型列表。');
  }
  return save(expected,async data=>{
   const previous=data.providers.find(item=>item.id===provider?.id);
   if(options.translationOnly&&(!TRANSLATION_SERVICES.some(service=>service.kind===provider?.kind)||(previous&&!isTranslationService(previous)))){
    throw new HttpError(403,'外部宿主模式仅管理专用翻译服务。');
   }
   if(previous&&isTranslationService(previous)!==isTranslationService(provider)){
    throw new HttpError(400,'不能把已有连接改成另一种用途；请在对应设置中添加新连接。');
   }
   if(previous&&previous.kind!==provider.kind&&isTranslationService(previous)){
    throw new HttpError(400,'请通过新建连接更换翻译服务，原连接的凭据仅供该服务使用。');
   }
   const removedModels=data.models.filter(model=>model.providerId===provider?.id&&!models.some(next=>next?.id===model.id));
   for(const removed of removedModels){
    const references=modelReferences(data,removed.id);
    if(references.length)throw new HttpError(400,'模型仍被以下用途引用：'+references.join('、'));
   }
   const savedProvider={...provider,updatedAt:new Date().toISOString()};
   const next=normalizeRegistry({
    ...data,
    providers:previous?data.providers.map(item=>item.id===provider.id?savedProvider:item):[...data.providers,savedProvider],
    models:[...data.models.filter(model=>model.providerId!==provider?.id),...models],
   },undefined,{allowMissingCoordinator:options.translationOnly});
   if(provider.kind==='volcengine-translate'&&key===undefined&&!previous)throw new HttpError(400,'请先填写火山翻译的两项访问密钥。');
   if(key!==undefined){
    const providerToSave=next.providers.find(item=>item.id===provider.id)!;
    if(typeof key!=='string'||!key.trim()||key.length>8192||/[\x00-\x1f]/.test(key)){
     throw new HttpError(400,'API 密钥格式无效。');
    }
    if(providerToSave.auth!=='bearer')throw new HttpError(400,'此服务无需填写密钥。');
    if(providerToSave.kind==='volcengine-translate')volcengineCredential(key.trim());
    await (options.credentials?.write(providerToSave,key.trim())??writeKeychain(providerToSave.id,providerToSave.baseUrl,key.trim()));
   }
   return next;
  });
 }
 return{read,getKey,publicConfig,save,saveProvider,scheduler};
}
export type ProviderRegistry=ReturnType<typeof createProviderRegistry>;
export async function registerProviderRoutes(app:FastifyInstance,registry:ProviderRegistry,options:ProviderOptions={}){
 const upstream=options.fetch??fetch;
 app.get('/api/ai/providers',()=>registry.publicConfig());
 app.post<{Params:{id:string};Body:{expectedRevision:string;provider:ModelProvider;models:ProviderModel[];key?:string}}>('/api/ai/providers/:id',async request=>{if(request.body?.provider?.id!==request.params.id)throw new HttpError(400,'服务编号不一致。');return registry.saveProvider(request.body.expectedRevision,request.body.provider,request.body.models,request.body.key);});
 app.put<{Body:{expectedRevision:string;sources:TranslationSource[];layout:'stack'|'columns'}}>('/api/ai/translations',async request=>registry.save(request.body?.expectedRevision,data=>{
  const {sources,layout}=request.body??{};
  if(!options.translationOnly)return {...data,translations:sources,translationLayout:layout};
  if(!Array.isArray(sources)||sources.some(source=>!source||!isDedicatedTranslationSource(data,source)))throw new HttpError(400,'翻译来源只能绑定专用翻译服务。');
  const historicalSources=data.translations.filter(source=>!isDedicatedTranslationSource(data,source));
  return {...data,translations:[...historicalSources,...sources],translationLayout:layout};
 },'translation'));
 if(!options.translationOnly)app.put<{Body:{expectedRevision:string;assistant:AssistantSettings}}>('/api/ai/assistant',async request=>registry.save(request.body?.expectedRevision,data=>({...data,assistant:request.body?.assistant}),'assistant'));
 app.delete<{Params:{id:string};Body:{expectedRevision:string}}>('/api/ai/providers/:id',async request=>registry.save(request.body?.expectedRevision,data=>{const provider=data.providers.find(p=>p.id===request.params.id);if(!provider||(options.translationOnly&&!isTranslationService(provider)))throw new HttpError(404,'服务不存在。');const references=data.models.filter(m=>m.providerId===provider.id).flatMap(m=>modelReferences(data,m.id));if(references.length)throw new HttpError(400,'连接仍被以下用途引用：'+[...new Set(references)].join('、'));return{...data,providers:data.providers.filter(p=>p.id!==provider.id),models:data.models.filter(m=>m.providerId!==provider.id)};}));
 async function resolved(providerId:string,mode:'read'|'authorize'='read'){const{data}=await registry.read();const provider=data.providers.find(p=>p.id===providerId);if(!provider)throw new HttpError(404,'服务不存在。');const key=await registry.getKey(provider,mode);if(provider.auth==='bearer'&&!key)throw new HttpError(503,'此 API 地址还没有配置密钥。',{error:'此 API 地址还没有配置密钥，请先保存 API Key。'});return{data,provider,key};}
 async function checked(response:Response,key:string){if(!response.ok){const body=await response.json().catch(()=>({}));const message=String(body.error?.message??body.base_resp?.status_msg??`HTTP ${response.status}`).replaceAll(key||'\0','[REDACTED]').replace(/sk-[A-Za-z0-9_-]{15,}/g,'[REDACTED]');throw new HttpError(502,`服务返回 ${response.status}：${message.slice(0,300)}`,{error:`服务返回 ${response.status}：${message.slice(0,300)}`});}return response;}
 if(!options.translationOnly)app.post<{Params:{id:string}}>('/api/ai/providers/:id/models',async request=>{const{provider,key}=await resolved(request.params.id);if(isTranslationService(provider))throw new HttpError(400,'专用翻译服务无需读取聊天模型列表。');try{const response=await checked(await upstream(provider.baseUrl+'/models',{headers:key?{Authorization:`Bearer ${key}`}:{},redirect:'error',signal:AbortSignal.timeout(20000)}),key);const body=await response.json();if(!Array.isArray(body.data))throw new HttpError(502,'服务未提供标准模型列表，请手动添加模型 ID。',{error:'服务未提供标准模型列表，请手动添加模型 ID。'});return{models:body.data.slice(0,500).filter((m:any)=>typeof m.id==='string').map((m:any)=>({id:m.id,contextWindow:Number.isSafeInteger(m.context_length)?m.context_length:undefined}))};}catch(error){const message=String((error as Error).message).replaceAll(key||'\0','[REDACTED]').replace(/sk-[A-Za-z0-9_-]{15,}/g,'[REDACTED]');throw new HttpError(502,message.slice(0,400),{error:message.slice(0,400)});}});
 app.post<{Params:{id:string};Body:{modelId:string}}>('/api/ai/providers/:id/test',async request=>{const{data,provider,key}=await resolved(request.params.id,'authorize');const model=data.models.find(m=>m.id===request.body?.modelId&&m.providerId===provider.id);if(!model)throw new HttpError(400,'请先保存一个可测试的模型。');const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),60000);try{if(isTranslationService(provider)){const text=await translateWithService(provider,model,key,{text:'Evidence supports this conclusion.',target:'zh-CN',source:'pdf',sourceLanguage:'en'},controller.signal,upstream);return{ok:true,model:model.model,message:'翻译接口连接正常',translation:text};}const response=await checked(await upstream(provider.baseUrl+'/chat/completions',{method:'POST',headers:{'Content-Type':'application/json',...(key?{Authorization:`Bearer ${key}`}:{})},redirect:'error',signal:controller.signal,body:JSON.stringify({model:model.model,messages:[{role:'user',content:'Connection test. Reply only: OK'}],stream:true,...(provider.kind==='minimax'?{reasoning_split:true}:{}),...(model.reasoning!=='none'?{reasoning_effort:'low'}:{})})}),key);const result=await readCompletion(response,model.model,()=>{});if(result.finishReason!=='stop')throw new HttpError(502,'服务没有完整结束测试回复。');return{ok:true,model:result.model,message:'连接与模型调用正常'};}catch(error){const message=String((error as Error).message).replaceAll(key||'\0','[REDACTED]').replace(/sk-[A-Za-z0-9_-]{15,}/g,'[REDACTED]');throw new HttpError(502,message.slice(0,400),{error:message.slice(0,400)});}finally{clearTimeout(timeout);controller.abort();}});
}
