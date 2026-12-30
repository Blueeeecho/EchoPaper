import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import JSZip from 'jszip';
import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { DOMParser } from '@xmldom/xmldom';
import { createProviderRegistry } from '../server/model-providers';
import { hash } from '../server/storage';
import type { ResourceFile } from '../server/presentations/sources';
import { registerPresentationRoutes } from '../server/presentations/routes';
import type { PresentationFile, PresentationJob, PresentationSlide } from '../shared/presentation-types';
import { ensureFonts, layoutSlide, layoutSvg, LayoutOverflowError, MissingPresentationFontsError, wrapText, type SlideLayout } from '../server/presentations/layout';
import { presentationStore } from '../server/presentations/store';
import { readPreviewFrame, resolveStyle } from '../server/presentations/styles';
import { inlinePreviewImages, selectedAssets } from '../server/presentations/sources';

const styleRoot=fileURLToPath(new URL('../../shared/presentation-styles',import.meta.url));
const slide=(id='s1'):PresentationSlide=>({id,section:'研究内容',layout:'explanation',title:'证据约束的研究方法',titleEn:'Evidence-constrained method',keyMessage:'当前材料支持方法设计，实验结果留空。',blocks:[{id:'b1',type:'text',text:'分析原始材料，记录尚缺的实验。',textEn:'Analyze supplied materials and record missing experiments.',sourceIds:[]}],notes:{purpose:'解释设计。',speech:'本页只介绍方法，不推断实验效果。',transition:'接下来介绍验证计划。',questions:'实验是否完成？尚无结果材料。'},sourceIds:[]});
async function fixture(ai?:any,resourceFile?:ResourceFile){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'echopaper-ppt-'));await fs.mkdir(path.join(root,'shared'),{recursive:true});await fs.cp(styleRoot,path.join(root,'shared/presentation-styles'),{recursive:true});await fs.mkdir(path.join(root,'_system/runtime'),{recursive:true});
 const app=Fastify();app.setErrorHandler((e:any,_q,r)=>r.code(e.statusCode||500).send({error:e.message,...e.extra}));await app.register(multipart,{limits:{fileSize:50*1024*1024,files:1}});
 const registry=createProviderRegistry(root,{getKey:async()=>'',credentials:{read:async()=>'',write:async()=>{}}});const service=await registerPresentationRoutes(app,root,{registry,ai,resourceFile});
 const request=async(method:string,url:string,payload?:Record<string,unknown>)=>{const r=await app.inject({method:method as any,url,...(payload===undefined?{}:{payload})});assert.ok(r.statusCode<300,`${r.statusCode} ${r.body}`);return r.json();};
 const create=():Promise<PresentationFile>=>request('POST','/api/presentations',{title:'可追溯方法汇报',language:'zh-en',notesLanguage:'zh',preserveExamples:true,styleId:'hzau-clean',styleVersion:'1.0.0'});
 const wait=async(id:string,job:PresentationJob)=>{for(let n=0;n<300;n++){const j:PresentationJob=await request('GET',`/api/presentations/${id}/jobs/${job.id}`);if(!['queued','running'].includes(j.status))return j;await new Promise(r=>setTimeout(r,10));}throw Error('job timed out');};
 return{root,app,service,registry,request,create,wait,async close(){await service.close();await app.close();await fs.rm(root,{recursive:true,force:true});}};
}
async function modelConfig(f:Awaited<ReturnType<typeof fixture>>){const before=await f.registry.read();await f.registry.save(before.revision,data=>({...data,providers:[{id:'mock',label:'Mock local',kind:'openai-compatible',baseUrl:'http://localhost:12222/v1',plan:'',auth:'none',enabled:true,includeUsage:true,passReasoning:false}],models:[{id:'mock-model',providerId:'mock',model:'test-model',label:'Test model',contextWindow:100000,reasoning:'none',enabled:true}],assistant:{...data.assistant,modelIds:['mock-model'],defaultModelId:'mock-model'},translations:[]}));}
const completion=(slides:unknown[])=>new Response(`data: ${JSON.stringify({choices:[{delta:{content:JSON.stringify({slides})},finish_reason:'stop'}],usage:{prompt_tokens:20,completion_tokens:80,total_tokens:100}})}\n\ndata: [DONE]\n\n`,{headers:{'content-type':'text/event-stream'}});
const wire=(s:PresentationSlide)=>{const{sourceIds,blocks,...rest}=s;return{...rest,source_ids:sourceIds,blocks:blocks.map(({sourceIds,...b})=>({...b,source_ids:sourceIds??[]}))};};

test('presentation document and frozen sources require hashes; stale writers preserve the newer master',async()=>{const f=await fixture();try{const first=await f.create(),id=first.document.id;const changed:PresentationFile=await f.request('PUT',`/api/presentations/${id}`,{document:{...first.document,title:'作者的新标题'},expectedHash:first.hash});const stale=await f.app.inject({method:'PUT',url:`/api/presentations/${id}`,payload:{document:first.document,expectedHash:first.hash}});assert.equal(stale.statusCode,409);assert.equal((await f.request('GET',`/api/presentations/${id}`)).document.title,'作者的新标题');const source:PresentationFile=await f.request('POST',`/api/presentations/${id}/sources`,{text:'原始案例原文。',name:'案例',expectedHash:changed.hash});assert.equal(source.document.sources[0].hash,hash('原始案例原文。'));const altered=structuredClone(source.document);altered.sources[0].text='篡改原文';assert.equal((await f.app.inject({method:'PUT',url:`/api/presentations/${id}`,payload:{document:altered,expectedHash:source.hash}})).statusCode,400);assert.equal((await f.app.inject({method:'POST',url:`/api/presentations/${id}/sources`,payload:{text:'missing hash'}})).statusCode,400);assert.ok((await fs.readFile(path.join(f.root,'workspace/presentations',id,'presentation.json'),'utf8')).includes('作者的新标题'));}finally{await f.close();}});

test('manual outline has honest placeholders and does not invoke any model',async()=>{let calls=0;const f=await fixture({fetch:async()=>{calls++;throw Error('must not call');}});try{const p=await f.create(),job=await f.request('POST',`/api/presentations/${p.document.id}/outline`,{expectedHash:p.hash,manual:true}),done=await f.wait(p.document.id,job);assert.equal(done.status,'succeeded',done.error);assert.equal(calls,0);assert.ok(done.checks.some((c:any)=>c.code==='manual_outline'&&c.status==='warning'));const current:PresentationFile=await f.request('GET',`/api/presentations/${p.document.id}`);assert.ok(current.document.slides.length>=6);assert.ok(current.document.slides.some(s=>s.keyMessage.includes('待补')));assert.equal(current.document.approvedOutlineHash,undefined);}finally{await f.close();}});

test('export retains original HZAU donors, editable bilingual text/tables/charts and four-part notes',async()=>{const f=await fixture();try{let p=await f.create();const s=slide();s.blocks.push({id:'tb',type:'table',headers:['方法','Evidence'],rows:[['来源分析','Supplied material']],sourceIds:[]},{id:'chart',type:'chart',labels:['A','B'],series:[{name:'Illustration',values:[1,2]}],sourceIds:[]});p=await f.request('PUT',`/api/presentations/${p.document.id}`,{document:{...p.document,slides:[{...slide('cover'),section:'封面',layout:'cover',title:'方法汇报'},s]},expectedHash:p.hash});const job=await f.request('POST',`/api/presentations/${p.document.id}/export`,{expectedHash:p.hash,approvedOutlineHash:p.hash}),done=await f.wait(p.document.id,job);assert.equal(done.status,'succeeded',done.error);assert.ok(done.downloadUrl);assert.ok(done.checks.some((c:any)=>c.code==='native_office'&&c.status==='not_run'));const download=await f.app.inject(done.downloadUrl!);assert.equal(download.statusCode,200);const zip=await JSZip.loadAsync(download.rawPayload),entries=Object.keys(zip.files);const all=(await Promise.all(entries.filter(n=>n.endsWith('.xml')).map(n=>zip.file(n)!.async('string')))).join('\n');assert.match(all,/Evidence-constrained method/);assert.match(all,/Times New Roman/);assert.match(all,/隶书/);assert.ok(!all.includes('{{'));const bodies=entries.filter(n=>/^ppt\/slides\/slide\d+\.xml$/.test(n));assert.equal(bodies.length,2);const body=(await Promise.all(bodies.map(n=>zip.file(n)!.async('string')))).find(s=>s.includes('<a:tbl>'))!;for(const name of ['研究背景','研究内容','研究结果','未来计划'])assert.ok(body.replace(/<[^>]*>/g,'').includes(name));assert.match(body,/<a:tbl>/);assert.ok(entries.some(n=>/^ppt\/charts\/chart.*\.xml$/.test(n)));assert.ok(entries.some(n=>/^ppt\/media\//.test(n)));for(let i=1;i<=2;i++){const notes=await zip.file(`ppt/notesSlides/notesSlide${i}.xml`)!.async('string');for(const heading of ['本页目的','讲稿建议','过渡句','可能追问'])assert.ok(notes.includes(heading));}const manifest=JSON.parse(await fs.readFile(path.join(f.root,'workspace/presentations',p.document.id,'build',job.id,'manifest.json'),'utf8'));assert.equal(manifest.documentHash,p.hash);assert.equal(manifest.style.templateHash.length,64);assert.ok(done.previewUrls!.length===2);const preview=await f.app.inject(done.previewUrls![1]);assert.equal(preview.statusCode,200);assert.match(preview.body,/<svg/);}finally{await f.close();}});

test('overflow fails visibly and preserves earlier successful artifacts',async()=>{const f=await fixture();try{let p=await f.create();p=await f.request('PUT',`/api/presentations/${p.document.id}`,{document:{...p.document,slides:[slide()]},expectedHash:p.hash});const success=await f.wait(p.document.id,await f.request('POST',`/api/presentations/${p.document.id}/export`,{expectedHash:p.hash}));assert.equal(success.status,'succeeded',success.error);p=await f.request('GET',`/api/presentations/${p.document.id}`);p.document.slides[0].title='非常长的标题'.repeat(150);p=await f.request('PUT',`/api/presentations/${p.document.id}`,{document:p.document,expectedHash:p.hash});const failed=await f.wait(p.document.id,await f.request('POST',`/api/presentations/${p.document.id}/export`,{expectedHash:p.hash}));assert.equal(failed.status,'failed');assert.ok(failed.checks.some((c:any)=>c.code==='overflow'&&c.status==='failed'));assert.equal((await f.app.inject(success.downloadUrl!)).statusCode,200);assert.equal(failed.downloadUrl,undefined);}finally{await f.close();}});

test('invalid IDs, symlink traversal, source references and stale export are rejected',async()=>{const f=await fixture();try{const p=await f.create();const s=slide();s.sourceIds=['invented-source'];assert.equal((await f.app.inject({method:'PUT',url:`/api/presentations/${p.document.id}`,payload:{document:{...p.document,slides:[s]},expectedHash:p.hash}})).statusCode,400);assert.equal((await f.app.inject({method:'POST',url:`/api/presentations/${p.document.id}/export`,payload:{expectedHash:'0'.repeat(64)}})).statusCode,409);assert.equal((await f.app.inject(`/api/presentations/${p.document.id}/assets/..%2Fpresentation.json`)).statusCode,400);const external=path.join(f.root,'external');await fs.mkdir(external);await fs.symlink(external,path.join(f.root,'workspace/presentations','unsafe'));assert.equal((await f.app.inject('/api/presentations/unsafe')).statusCode,403);}finally{await f.close();}});

test('mocked assistant sees only selected sources; conflicts never overwrite external author edits',async()=>{let release!:()=>void,started!:()=>void,captured:any;const gate=new Promise<void>(r=>release=r),called=new Promise<void>(r=>started=r);let answer:PresentationSlide;const f=await fixture({fetch:async(_url:any,init:any)=>{captured=JSON.parse(init.body);started();await gate;return completion([wire(answer)]);}});try{await modelConfig(f);let p=await f.create();await fs.writeFile(path.join(f.root,'unselected-secret.txt'),'UNSELECTED_SENTINEL');p=await f.request('POST',`/api/presentations/${p.document.id}/sources`,{text:'Selected evidence only.',name:'选定来源',expectedHash:p.hash});answer=slide();answer.sourceIds=[p.document.sources[0].id];answer.blocks[0].sourceIds=answer.sourceIds;const job=await f.request('POST',`/api/presentations/${p.document.id}/outline`,{expectedHash:p.hash});await called;assert.ok(!JSON.stringify(captured).includes('UNSELECTED_SENTINEL'));assert.ok(JSON.stringify(captured).includes('Selected evidence only.'));const edited=await f.request('PUT',`/api/presentations/${p.document.id}`,{document:{...p.document,title:'作者正在编辑的新标题'},expectedHash:p.hash});release();const done=await f.wait(p.document.id,job);assert.equal(done.status,'failed');assert.ok(done.checks.some((c:any)=>c.code==='conflict'));const current:PresentationFile=await f.request('GET',`/api/presentations/${p.document.id}`);assert.equal(current.hash,edited.hash);assert.equal(current.document.slides.length,0);assert.equal(done.usage!.tokens,100);assert.equal(done.usage!.estimated,false);const frozen=JSON.parse(await fs.readFile(path.join(f.root,'workspace/presentations',p.document.id,'build',job.id,'document.json'),'utf8'));assert.equal(frozen.title,'可追溯方法汇报');}finally{release?.();await f.close();}});

test('invalid evidence IDs and altered verbatim cases fail without adopting model output',async()=>{let answer:PresentationSlide;const f=await fixture({fetch:async()=>completion([wire(answer)])});try{await modelConfig(f);let p=await f.create();p=await f.request('POST',`/api/presentations/${p.document.id}/sources`,{text:'The original case is preserved.',expectedHash:p.hash});answer=slide();answer.sourceIds=['not-selected'];const invalid=await f.wait(p.document.id,await f.request('POST',`/api/presentations/${p.document.id}/outline`,{expectedHash:p.hash}));assert.equal(invalid.status,'failed');assert.equal((await f.request('GET',`/api/presentations/${p.document.id}`)).hash,p.hash);answer=slide();answer.sourceIds=[p.document.sources[0].id];answer.blocks=[{id:'case',type:'case',text:'A fabricated altered case.',sourceIds:answer.sourceIds,verbatim:true}];const changed=await f.wait(p.document.id,await f.request('POST',`/api/presentations/${p.document.id}/outline`,{expectedHash:p.hash}));assert.equal(changed.status,'failed');assert.match(changed.error!,/逐字/);assert.equal((await f.request('GET',`/api/presentations/${p.document.id}`)).hash,p.hash);}finally{await f.close();}});

test('regeneration updates one selected slide and cancellation stops a mocked in-flight model',async()=>{let answer:PresentationSlide,slow=false,called!:()=>void;const started=new Promise<void>(r=>called=r);const f=await fixture({fetch:async(_url:any,init:any)=>{if(!slow)return completion([wire(answer)]);called();return new Promise((_resolve,reject)=>{init.signal.addEventListener('abort',()=>reject(new DOMException('cancelled','AbortError')),{once:true});});}});try{await modelConfig(f);let p=await f.create();p=await f.request('POST',`/api/presentations/${p.document.id}/sources`,{text:'Selected material.',expectedHash:p.hash});const s1=slide('s1'),s2=slide('s2');s1.sourceIds=s2.sourceIds=[p.document.sources[0].id];p=await f.request('PUT',`/api/presentations/${p.document.id}`,{document:{...p.document,slides:[s1,s2]},expectedHash:p.hash});answer={...s2,title:'只修改选中的第二页'};const done=await f.wait(p.document.id,await f.request('POST',`/api/presentations/${p.document.id}/slides/s2/regenerate`,{expectedHash:p.hash,instruction:'澄清本页结论'}));assert.equal(done.status,'succeeded',done.error);p=await f.request('GET',`/api/presentations/${p.document.id}`);assert.deepEqual(p.document.slides[0],s1);assert.equal(p.document.slides[1].title,'只修改选中的第二页');slow=true;const pending=await f.request('POST',`/api/presentations/${p.document.id}/outline`,{expectedHash:p.hash});await started;const stopped=await f.request('POST',`/api/presentations/${p.document.id}/jobs/${pending.id}/cancel`,{});assert.equal(stopped.status,'cancelled');assert.equal((await f.request('GET',`/api/presentations/${p.document.id}`)).hash,p.hash);assert.equal(f.service.busy(),false);}finally{await f.close();}});

test('image and PDF uploads freeze bytes and text; material removal and preview respect CAS',async()=>{const f=await fixture();try{let p=await f.create();const canvas=createCanvas(100,50),context=canvas.getContext('2d');context.fillStyle='#006D39';context.fillRect(0,0,100,50);const image=canvas.toBuffer('image/png');const upload=async(name:string,bytes:Buffer)=>{const boundary='presentation-test-boundary',payload=Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),bytes,Buffer.from(`\r\n--${boundary}--\r\n`)]),result=await f.app.inject({method:'POST',url:`/api/presentations/${p.document.id}/sources/upload?expectedHash=${p.hash}`,headers:{'content-type':`multipart/form-data; boundary=${boundary}`},payload});assert.equal(result.statusCode,200,result.body);p=result.json();};await upload('figure.png',image);const source=p.document.sources[0];assert.equal(source.hash,hash(image));assert.equal((await f.app.inject(`/api/presentations/${p.document.id}/assets/${source.assetId}`)).rawPayload.compare(image),0);const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.TimesRoman);pdf.addPage().drawText('Supplied evidence text.',{x:30,y:700,font,size:14});await upload('evidence.pdf',Buffer.from(await pdf.save()));assert.match(p.document.sources[1].text,/Supplied evidence text/);const s=slide();s.blocks=[{id:'figure',type:'image',assetId:source.assetId,sourceIds:[source.id]}];s.sourceIds=[source.id];p=await f.request('PUT',`/api/presentations/${p.document.id}`,{document:{...p.document,slides:[s]},expectedHash:p.hash});assert.equal((await f.app.inject({method:'DELETE',url:`/api/presentations/${p.document.id}/sources/${source.id}`,payload:{expectedHash:p.hash}})).statusCode,409);const other=p.document.sources[1];p=await f.request('DELETE',`/api/presentations/${p.document.id}/sources/${other.id}`,{expectedHash:p.hash});assert.equal(p.document.sources.length,1);assert.equal((await f.app.inject(`/api/presentations/${p.document.id}/slides/s1/preview.svg?expectedHash=${'0'.repeat(64)}`)).statusCode,409);assert.equal((await f.app.inject(`/api/presentations/${p.document.id}/slides/s1/preview.svg?expectedHash=${p.hash}`)).statusCode,200);const done=await f.wait(p.document.id,await f.request('POST',`/api/presentations/${p.document.id}/export`,{expectedHash:p.hash}));assert.equal(done.status,'succeeded',done.error);const asset=path.join(f.root,'workspace/presentations',p.document.id,'assets',source.assetId!);await fs.writeFile(asset,'tampered');p=await f.request('GET',`/api/presentations/${p.document.id}`);const failed=await f.wait(p.document.id,await f.request('POST',`/api/presentations/${p.document.id}/export`,{expectedHash:p.hash}));assert.equal(failed.status,'failed');assert.match(failed.error!,/外部修改/);}finally{await f.close();}});

test('restart marks durable running jobs interrupted without reissuing a model call',async()=>{let calls=0;const f=await fixture({fetch:async()=>{calls++;throw Error('not permitted');}});let next:ReturnType<typeof Fastify>|undefined;try{const p=await f.create(),job:PresentationJob={id:'job-interrupted',presentationId:p.document.id,kind:'outline',status:'running',phase:'模型处理中',createdAt:new Date().toISOString(),sourceHash:hash('sources'),styleHash:hash('style'),checks:[]};await fs.mkdir(path.join(f.root,'workspace/presentations',p.document.id,'jobs'),{recursive:true});await fs.writeFile(path.join(f.root,'workspace/presentations',p.document.id,'jobs',job.id+'.json'),JSON.stringify(job));await f.service.close();next=Fastify();const resumed=await registerPresentationRoutes(next,f.root,{registry:f.registry,ai:{fetch:async()=>{calls++;throw Error('not permitted');}}});const recovered=(await next.inject(`/api/presentations/${p.document.id}/jobs/${job.id}`)).json();assert.equal(recovered.status,'interrupted');assert.equal(calls,0);const filename=path.join(f.root,'workspace/presentations',p.document.id,'jobs',job.id+'.json'),before=await fs.readFile(filename);await resumed.checkpoint();await resumed.checkpoint();assert.deepEqual(await fs.readFile(filename),before);await resumed.close();}finally{await next?.close();await f.close();}});

test('comparison headings fit and bilingual pipeline titles do not overlap their explanations',async()=>{const f=await fixture();try{const p=await f.create(),comparison={...slide(),layout:'comparison' as const,blocks:[{id:'left',type:'text' as const,title:'方法设计',titleEn:'Method specification',text:'材料支持设计。',textEn:'Materials support the design.'},{id:'right',type:'text' as const,title:'实验证据',titleEn:'Empirical evidence',text:'结果尚缺。',textEn:'Results are still missing.'}]};assert.doesNotThrow(()=>layoutSlide(p.document,comparison,0));const pipeline={...slide(),layout:'pipeline' as const,blocks:[{id:'steps',type:'steps' as const,steps:[{title:'材料\nMaterials',text:'明确来源\nSelect sources'},{title:'大纲\nOutline',text:'逐页审阅\nReview claims'}]}]},model=layoutSlide(p.document,pipeline,0);const label=model.items.filter((i:any)=>i.kind==='text'&&['材料','Materials'].includes(i.text)) as any[],body=model.items.filter((i:any)=>i.kind==='text'&&['明确来源','Select sources'].includes(i.text)) as any[];assert.equal(label.length,2);assert.equal(body.length,2);assert.ok(Math.max(...label.map(i=>i.y+i.h))<=Math.min(...body.map(i=>i.y)));}finally{await f.close();}});

test('Chinese, English and bilingual exports retain fixed Chinese navigation and Times New Roman in all OOXML text contexts',async()=>{const f=await fixture();try{for(const language of['zh','en','zh-en']as const){let p=await f.create();const s=slide();s.blocks=[{id:'case',type:'case',text:'Retain this English case, including every detail.',textEn:'DO NOT REPLACE THE ORIGINAL CASE',verbatim:true}];p=await f.request('PUT',`/api/presentations/${p.document.id}`,{document:{...p.document,language,notesLanguage:language,slides:[s]},expectedHash:p.hash});const done=await f.wait(p.document.id,await f.request('POST',`/api/presentations/${p.document.id}/export`,{expectedHash:p.hash}));assert.equal(done.status,'succeeded',done.error);const zip=await JSZip.loadAsync((await f.app.inject(done.downloadUrl!)).rawPayload);const xmls=await Promise.all(Object.keys(zip.files).filter(n=>n.startsWith('ppt/')&&n.endsWith('.xml')).map(n=>zip.file(n)!.async('string'))),all=xmls.join('\n'),content=all.replace(/<[^>]*>/g,'');for(const label of['研究背景','研究内容','研究结果','未来计划'])assert.ok(content.includes(label),language+' '+label);assert.ok(content.includes('Retain this English case, including every detail.'));assert.ok(!content.includes('DO NOT REPLACE THE ORIGINAL CASE'));for(const latin of all.matchAll(/<a:latin[^>]+typeface="([^"]+)"/g))assert.equal(latin[1],'Times New Roman');for(const eastAsian of all.matchAll(/<a:ea[^>]+typeface="([^"]+)"/g))assert.equal(eastAsian[1],'隶书');}}finally{await f.close();}});

test('HZAU font and navigation restrictions do not reject a differently named versioned style',async()=>{const f=await fixture();try{const original=path.join(f.root,'shared/presentation-styles/hzau-clean/1.0.0'),alternate=path.join(f.root,'shared/presentation-styles/alternate/1.0.0');await fs.cp(original,alternate,{recursive:true});const manifest=JSON.parse(await fs.readFile(path.join(alternate,'manifest.json'),'utf8'));Object.assign(manifest,{id:'alternate',name:'Alternate',englishFont:'Arial',chineseFont:'SimSun',navigation:['Custom navigation']});await fs.writeFile(path.join(alternate,'manifest.json'),JSON.stringify(manifest));const result=await f.request('GET','/api/presentation-styles');assert.deepEqual(result.styles.find((s:any)=>s.id==='alternate').navigation,['Custom navigation']);const hzau=JSON.parse(await fs.readFile(path.join(original,'manifest.json'),'utf8'));hzau.englishFont='Arial';await fs.writeFile(path.join(original,'manifest.json'),JSON.stringify(hzau));assert.equal((await f.app.inject('/api/presentation-styles')).statusCode,409);}finally{await f.close();}});

test('new export and author rename preserve an externally edited old PPTX and flag its changed integrity',async()=>{const f=await fixture();try{let p=await f.create();p=await f.request('PUT',`/api/presentations/${p.document.id}`,{document:{...p.document,slides:[slide()]},expectedHash:p.hash});const old=await f.wait(p.document.id,await f.request('POST',`/api/presentations/${p.document.id}/export`,{expectedHash:p.hash}));assert.equal(old.status,'succeeded',old.error);const file=path.join(f.root,'workspace/presentations',p.document.id,'build',old.id,'presentation.pptx'),zip=await JSZip.loadAsync(await fs.readFile(file));zip.file('docProps/author-edit.txt','An external Office editor saved this version.');const external=await zip.generateAsync({type:'nodebuffer'});await fs.writeFile(file,external);p=await f.request('GET',`/api/presentations/${p.document.id}`);p=await f.request('PUT',`/api/presentations/${p.document.id}`,{document:{...p.document,title:'作者重命名后的报告'},expectedHash:p.hash});const next=await f.wait(p.document.id,await f.request('POST',`/api/presentations/${p.document.id}/export`,{expectedHash:p.hash}));assert.equal(next.status,'succeeded',next.error);assert.deepEqual(await fs.readFile(file),external);const changed=await f.app.inject(old.downloadUrl!);assert.equal(changed.statusCode,409);assert.match(changed.body,/外部修改/);assert.equal((await f.app.inject(next.downloadUrl!)).statusCode,200);}finally{await f.close();}});

test('bold table headers reserve enough measured lines and reject empty-column tables before export',async()=>{const f=await fixture();try{let p=await f.create();const heading='m'.repeat(14),s={...slide(),layout:'table' as const,blocks:[{id:'table',type:'table' as const,headers:[heading,'B','C','D'],rows:[['One','Two','Three','Four']]}]},table=layoutSlide(p.document,s,0).items.find((i:any)=>i.kind==='table')as any;const required=wrapText(heading,1200/4-24,25,true).length*31+14;assert.ok(table.rowHeights[0]>=required,`header ${table.rowHeights[0]} < ${required}`);const invalid={...s,blocks:[{id:'empty',type:'table',headers:[],rows:[[]]}]};assert.equal((await f.app.inject({method:'PUT',url:`/api/presentations/${p.document.id}`,payload:{document:{...p.document,slides:[invalid]},expectedHash:p.hash}})).statusCode,400);}finally{await f.close();}});

test('closing during job preparation leaves no running job and never starts a model request',async()=>{let calls=0;const f=await fixture({fetch:async()=>{calls++;throw Error('must not call');}});try{let p=await f.create();p=await f.request('POST',`/api/presentations/${p.document.id}/sources`,{text:'Selected evidence.',expectedHash:p.hash});await modelConfig(f);const pending=f.app.inject({method:'POST',url:`/api/presentations/${p.document.id}/outline`,payload:{expectedHash:p.hash}});await new Promise(r=>setTimeout(r,1));await f.service.close();await pending;const jobs=(await f.request('GET',`/api/presentations/${p.document.id}/jobs`)).jobs;assert.equal(calls,0);assert.ok(jobs.every((j:any)=>!['queued','running'].includes(j.status)));assert.equal(f.service.busy(),false);}finally{await f.close();}});

test('oversize frozen material collection is rejected before making the only master unreadable',async()=>{const f=await fixture();try{const p=await f.create(),store=presentationStore(f.root),text='Evidence '.repeat(200000),sources=Array.from({length:8},(_,i)=>({id:'src-'+i,name:'Selected text '+i,kind:'text' as const,text,hash:hash(text)}));await assert.rejects(store.save(p.document.id,{...p.document,sources},p.hash,{allowSources:true}),e=>(e as any).statusCode===413);assert.equal((await store.read(p.document.id)).hash,p.hash);}finally{await f.close();}});

test('SVG charts preserve signed values on a common zero axis, including scientific finite values',()=>{for(const values of[[-.25],[-2,-.25],[-2,0,3],[0,0],[-1e-300,1e-300],[-Number.MAX_VALUE,Number.MAX_VALUE],[Number.MIN_VALUE]]){const model:SlideLayout={slideId:'signed-chart',kind:'body',section:'研究结果',checks:[],items:[{kind:'chart',x:40,y:230,w:1200,h:400,labels:values.map((_,i)=>String.fromCharCode(65+i)),series:[{name:'Mean',values}]}]},svg=layoutSvg(model);assert.ok(!/\b(?:NaN|Infinity)\b/.test(svg));const doc=new DOMParser().parseFromString(svg,'image/svg+xml'),axis=Array.from(doc.getElementsByTagName('line')).find(n=>n.getAttribute('data-chart-zero-axis')==='true');assert.ok(axis,'common zero axis must be visible');const zeroY=Number(axis.getAttribute('y1'));for(const value of values){const bar=Array.from(doc.getElementsByTagName('rect')).find(n=>n.getAttribute('data-chart-value')===String(value));assert.ok(bar,'a native SVG bar exists for '+value);const y=Number(bar.getAttribute('y')),h=Number(bar.getAttribute('height'));assert.ok(Number.isFinite(y)&&Number.isFinite(h)&&h>=0);assert.ok(svg.includes(`>${String(value)}</tspan>`),'the actual finite value is labelled: '+value);if(value<0){assert.ok(h>0);assert.ok(Math.abs(y-zeroY)<1e-7);}else if(value>0){assert.ok(h>0);assert.ok(y<zeroY);assert.ok(Math.abs(y+h-zeroY)<1e-7);}else assert.equal(h,0);}}});

test('SVG multi-series legends preserve long bilingual identities with script fonts and explicit overflow',()=>{ensureFonts();const names=['Baseline 基线方法 with complete evidence assumptions and author-supplied comparison details. '.repeat(4),'改进方法 Improved method retains full uncertainty statements and experiment provenance. '.repeat(4)],model:SlideLayout={slideId:'legend-chart',kind:'body',section:'研究结果',checks:[],items:[{kind:'chart',x:40,y:180,w:1200,h:480,labels:['A','B'],series:names.map((name,i)=>({name,values:i?[.3,-.2]:[-.25,.5]}))}]},svg=layoutSvg(model),doc=new DOMParser().parseFromString(svg,'image/svg+xml'),legends=Array.from(doc.getElementsByTagName('g')).filter(n=>n.hasAttribute('data-chart-legend-series'));assert.equal(legends.length,2);for(const[i,legend]of legends.entries()){assert.equal(legend.textContent!.replace(/\s+/g,''),names[i].replace(/\s+/g,''));assert.ok(legend.getElementsByTagName('text').length>1,'long names wrap into multiple visible lines');for(const span of Array.from(legend.getElementsByTagName('tspan')))assert.equal(span.getAttribute('font-family'),/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(span.textContent!)?'隶书':'Times New Roman');}const legendTop=Math.min(...legends.map(n=>Number(n.getElementsByTagName('rect')[0].getAttribute('y'))));for(const bar of Array.from(doc.getElementsByTagName('rect')).filter(n=>n.hasAttribute('data-chart-value')))assert.ok(Number(bar.getAttribute('y'))+Number(bar.getAttribute('height'))<legendTop);const tiny:SlideLayout={...model,items:model.items.map(i=>({...i,h:130}))};assert.throws(()=>layoutSvg(tiny),e=>e instanceof LayoutOverflowError&&/图例/.test(e.message)&&(e as any).statusCode===422);});

test('outline SSE parsing and private diagnostics through the presentation routes',async()=>{
 let output='',finish='stop',calls=0;
 const f=await fixture({fetch:async()=>{calls++;return new Response(`data: ${JSON.stringify({choices:[{delta:{content:output},finish_reason:finish}],usage:{prompt_tokens:20,completion_tokens:80,total_tokens:100}})}\n\ndata: [DONE]\n\n`,{headers:{'content-type':'text/event-stream'}});}});
 try{
 await modelConfig(f);
 let p=await f.create();p=await f.request('POST',`/api/presentations/${p.document.id}/sources`,{text:'Selected evidence.',expectedHash:p.hash});
 const s=slide();s.sourceIds=[p.document.sources[0].id];s.blocks[0].sourceIds=s.sourceIds;
 const valid=JSON.stringify({slides:[wire(s)]});
 for(const variant of ['explanation','fenced','truncated','multiple','schema','length']){
 const before:PresentationFile=await f.request('GET',`/api/presentations/${p.document.id}`);
 output=variant==='explanation'?'Here is the outline:\n'+valid+'\nEnd.':variant==='fenced'?'```json\n'+valid+'\n```':variant==='truncated'?valid.slice(0,-2):variant==='multiple'?valid+'\nsk-TESTSECRET1234567890\n{}':variant==='schema'?'{}':valid;
 finish=variant==='length'?'length':'stop';const count=calls;
 const job=await f.request('POST',`/api/presentations/${p.document.id}/outline`,{expectedHash:before.hash});
 const done=await f.wait(p.document.id,job);
 assert.equal(calls,count+1);const current:PresentationFile=await f.request('GET',`/api/presentations/${p.document.id}`);
 if(['explanation','fenced'].includes(variant)){assert.equal(done.status,'succeeded',done.error);assert.equal(current.document.slides.length,1);assert.equal(done.usage?.tokens,100);}
 else {assert.equal(done.status,'failed');assert.equal(current.hash,before.hash);const filename=path.join(f.root,'workspace/presentations',p.document.id,'build',job.id,'outline-diagnostic.json');const diag=JSON.parse(await fs.readFile(filename,'utf8'));assert.equal(diag.text,output.replace(/sk-[A-Za-z0-9_-]{15,}/g,'[REDACTED]'));assert.ok(!JSON.stringify(done).includes('TESTSECRET'));assert.equal(diag.finishReason,finish);assert.equal((await fs.stat(filename)).mode&0o777,0o600);assert.equal((await f.app.inject(`/api/presentations/${p.document.id}/jobs/${job.id}/outline-diagnostic.json`)).statusCode,404);}
 }
 }finally{await f.close();}
});

test('recovers a complete failed outline without a model call and exports all rows across continuation pages', async()=>{
 let calls=0;
 const f=await fixture({fetch:async()=>{calls++;throw Error('must not call');}});
 try {
  const originalCase='This complete case appears in the selected material.';
  let file=await f.create();
  const id=file.document.id,endpoint=`/api/presentations/${id}`;
  file=await f.request('POST',endpoint+'/sources',{text:originalCase,expectedHash:file.hash});
  const sourceIds=[file.document.sources[0].id];
  const validCase={...slide('valid'),layout:'case' as const,sourceIds,
   blocks:[{id:'original',type:'case' as const,text:originalCase,verbatim:true,sourceIds,caption:'材料原文'}]};
  const invalidCase={...validCase,id:'unsupported',blocks:[{...validCase.blocks[0],text:'A quote absent from the source.'}]};
  const rows=Array.from({length:7},(_,index)=>[String(index+1),`Row ${index+1} offers explicit traceable evidence from the selected source and keeps all supplied text visible.`]);
  const table=slide('results');
  table.layout='table';table.sourceIds=sourceIds;
  table.blocks=[{id:'table',type:'table',headers:['Item','Evidence'],rows,sourceIds}];
  const exactCaseWire=wire(validCase);
  const captionEn='Original source passage';
  const {style,manifestHash}=await resolveStyle(f.root,file.document.styleId,file.document.styleVersion);
  const prior:PresentationJob={id:'job-previous',presentationId:id,kind:'outline',status:'failed',phase:'处理失败',
   createdAt:new Date().toISOString(),sourceHash:hash(JSON.stringify(file.document.sources)),styleHash:hash(manifestHash+style.templateHash),
   documentHash:file.hash,error:'模型大纲未通过结构校验',checks:[]};
  await presentationStore(f.root).writeJob(prior);
  const priorDir=path.join(f.root,'workspace/presentations',id,'build',prior.id);
  await fs.mkdir(priorDir,{recursive:true});
  const diagnostic=JSON.stringify({schemaVersion:1,finishReason:'stop',stage:'schema',text:JSON.stringify({slides:[
   {...exactCaseWire,blocks:[{...exactCaseWire.blocks[0],captionEn}]},wire(invalidCase),wire(table)
  ]})});
  await fs.writeFile(path.join(priorDir,'outline-diagnostic.json'),diagnostic,{mode:0o600});
  assert.equal((await f.request('GET',endpoint)).document.slides.length,0);
  const recovery=await f.wait(id,await f.request('POST',endpoint+'/outline',{expectedHash:file.hash,recoverJobId:prior.id}));
  assert.equal(recovery.status,'succeeded',recovery.error);
  assert.equal(calls,0);
  assert.ok(recovery.checks.some(check=>check.code==='case_source_missing'&&check.slide===2));
  assert.ok(recovery.checks.some(check=>check.code==='layout_continuation'&&check.slide===3));
  const recovered:PresentationFile=await f.request('GET',endpoint);
  assert.ok(recovered.document.slides.length>3);
  assert.equal(recovered.document.slides[0].blocks[0].caption,`材料原文\n${captionEn}`);
  assert.equal(recovered.document.slides[0].blocks[0].text,originalCase);
  assert.equal(recovered.document.slides[1].title,'待补原文案例');
  assert.deepEqual(recovered.document.slides[1].blocks,[]);
  assert.deepEqual(recovered.document.slides.flatMap(slide=>slide.blocks.flatMap(block=>block.rows??[])),rows);
  assert.equal(await fs.readFile(path.join(priorDir,'outline-diagnostic.json'),'utf8'),diagnostic);
  const stale=await f.app.inject({method:'POST',url:endpoint+'/outline',payload:{expectedHash:recovered.hash,recoverJobId:prior.id}});
  assert.equal(stale.statusCode,409);

  const exported=await f.wait(id,await f.request('POST',endpoint+'/export',{expectedHash:recovered.hash}));
  assert.equal(exported.status,'succeeded',exported.error);
  const response=await f.app.inject(exported.downloadUrl!);
  assert.equal(response.statusCode,200);
  const manifest=await JSZip.loadAsync(response.rawPayload);
  const notesRelations=await manifest.file('ppt/notesSlides/_rels/notesSlide1.xml.rels')!.async('string');
  assert.match(notesRelations,/relationships\/notesMaster"/);
  assert.ok(manifest.file('ppt/notesMasters/notesMaster1.xml'));
  const sheets=await Promise.all(Object.keys(manifest.files).filter(name=>/^ppt\/slides\/slide\d+\.xml$/.test(name))
   .map(name=>manifest.file(name)!.async('string')));
  const text=sheets.join('').replace(/<[^>]*>|\s/g,'');
  for(const content of [originalCase,captionEn,...rows.map(row=>row[1])]){
   assert.ok(text.includes(content.replace(/\s/g,'')),content);
  }
  assert.equal(calls,0);
 } finally{await f.close();}
});

test('paper selection expands explicit chapter evidence, rejects cycles and protected paths',async()=>{
 const {paperSourceText}=await import('../server/presentations/sources');const root=await fs.mkdtemp(path.join(os.tmpdir(),'paper-source-'));
 try{await fs.mkdir(path.join(root,'manuscript/tex'),{recursive:true});await fs.writeFile(path.join(root,'manuscript/main.tex'),'Intro\n\\input{tex/method}\n% \\input{missing}\n\\input{tex/results}');await fs.writeFile(path.join(root,'manuscript/tex/method.tex'),'Mechanism evidence.');await fs.writeFile(path.join(root,'manuscript/tex/results.tex'),'Bounded result evidence.');const text=await paperSourceText(root,'manuscript/main.tex');assert.match(text,/Mechanism evidence/);assert.match(text,/Bounded result evidence/);assert.doesNotMatch(text,/\\input/);await fs.writeFile(path.join(root,'manuscript/tex/method.tex'),'\\input{main}');await assert.rejects(()=>paperSourceText(root,'manuscript/main.tex'),/循环/);await fs.writeFile(path.join(root,'manuscript/tex/method.tex'),'\\input{../build/private}');await assert.rejects(()=>paperSourceText(root,'manuscript/main.tex'));
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('legacy paper entry-only snapshots fail before any paid request and preserve the outline',async()=>{let calls=0;const f=await fixture({fetch:async()=>{calls++;throw Error('must not call');}});try{let p=await f.create();p=await f.request('POST',`/api/presentations/${p.document.id}/sources`,{text:'\\input{tex/results}',expectedHash:p.hash});await modelConfig(f);const doc={...p.document,sources:p.document.sources.map(s=>({...s,kind:'paper'}))};p=await presentationStore(f.root).save(p.document.id,doc as any,p.hash,{allowSources:true});const done=await f.wait(p.document.id,await f.request('POST',`/api/presentations/${p.document.id}/outline`,{expectedHash:p.hash}));assert.equal(done.status,'failed');assert.match(done.error!,/章节尚未展开/);assert.equal(calls,0);assert.equal((await f.request('GET',`/api/presentations/${p.document.id}`)).hash,p.hash);}finally{await f.close();}});

test('presentation jobs use the chosen provider and model for this request only',async()=>{
 const calls:{url:string;model:string}[]=[];
 let answer=slide();
 const f=await fixture({fetch:async(url:string,init:RequestInit)=>{
  calls.push({url:String(url),model:JSON.parse(String(init.body)).model});
  return completion([wire(answer)]);
 }});
 try{
  await modelConfig(f);
  const config=await f.registry.read();
  const savedConfig=await f.registry.save(config.revision,data=>({
   ...data,
   providers:[...data.providers,{...data.providers[0],id:'other',label:'Other',baseUrl:'http://localhost:12223/v1'}],
   models:[...data.models,{...data.models[0],providerId:'other',id:'alternate',label:'Alternate',model:'provider-model-b'},
    {...data.models[0],id:'unlisted'},{...data.models[0],id:'small',contextWindow:1000}],
   assistant:{...data.assistant,defaultModelId:null,modelIds:['mock-model','alternate','small'],
    roles:data.assistant.roles.map(role=>role.id==='coordinator'?{...role,modelId:'mock-model'}:role)}
  }));
  let file=await f.create();
  const id=file.document.id,endpoint='/api/presentations/'+id;
  file=await f.request('POST',endpoint+'/sources',{text:'Synthetic source.',expectedHash:file.hash});
  answer.sourceIds=[file.document.sources[0].id];
  const outline=await f.wait(id,await f.request('POST',endpoint+'/outline',{expectedHash:file.hash,modelId:'alternate'}));
  assert.equal(outline.status,'succeeded',outline.error);
  assert.deepEqual(outline.model,{id:'alternate',providerId:'other',label:'Alternate',name:'provider-model-b'});
  file=await f.request('GET',endpoint);
  const rewrite=await f.wait(id,await f.request('POST',endpoint+'/slides/'+answer.id+'/regenerate',{expectedHash:file.hash,instruction:'Clarify the claim.'}));
  assert.equal(rewrite.status,'succeeded',rewrite.error);
  assert.equal(rewrite.model?.id,'mock-model');
  file=await f.request('GET',endpoint);
  const alternateRewrite=await f.wait(id,await f.request('POST',endpoint+'/slides/'+answer.id+'/regenerate',{expectedHash:file.hash,instruction:'Shorten the title.',modelId:'alternate'}));
  assert.equal(alternateRewrite.status,'succeeded',alternateRewrite.error);
  file=await f.request('GET',endpoint);
  const rejected=await f.app.inject({method:'POST',url:endpoint+'/outline',payload:{expectedHash:file.hash,modelId:'unlisted'}});
  assert.equal(rejected.statusCode,400);
  file=await f.request('POST',endpoint+'/sources',{text:'Evidence. '.repeat(3000),expectedHash:file.hash});
  const oversize=await f.wait(id,await f.request('POST',endpoint+'/outline',{expectedHash:file.hash,modelId:'small'}));
  assert.equal(oversize.status,'failed');assert.match(oversize.error!,/更大窗口/);
  assert.equal((await f.request('GET',endpoint)).hash,file.hash);
  assert.deepEqual(calls,[
   {url:'http://localhost:12223/v1/chat/completions',model:'provider-model-b'},
   {url:'http://localhost:12222/v1/chat/completions',model:'test-model'},
   {url:'http://localhost:12223/v1/chat/completions',model:'provider-model-b'}
  ]);
  assert.equal((await f.registry.read()).revision,savedConfig.revision);
 }finally{await f.close();}
});

test('creating a presentation freezes only selected library resources, in order, or publishes nothing',async t=>{
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'presentation-library-'));
 t.after(()=>fs.rm(base,{recursive:true,force:true}));
 const lookup:ResourceFile=async id=>{
  if(!['ref-a','ref-b'].includes(id))throw new Error('missing resource');
  const filename=path.join(base,id,'same.pdf');
  return {filename,hash:hash(await fs.readFile(filename)),resource:{id,rootId:id,path:'same.pdf',name:'same.pdf',kind:'file',size:0,modifiedAt:'',tags:[],missing:false,revision:1}};
 };
 for(const id of ['ref-a','ref-b']){
  const pdf=await PDFDocument.create();
  pdf.addPage().drawText('Evidence for '+id+'.');
  await fs.mkdir(path.join(base,id));
  await fs.writeFile(path.join(base,id,'same.pdf'),await pdf.save());
 }
 const f=await fixture(undefined,lookup);
 t.after(()=>f.close());
 const request=(ids:string[])=>f.app.inject({method:'POST',url:'/api/presentations',payload:{title:'Literature review',sourceResourceIds:ids}});
 const first=await request(['ref-b','ref-a','ref-b']);
 assert.equal(first.statusCode,201,first.body);
 const doc=(first.json() as PresentationFile).document;
 assert.deepEqual(doc.sources.map(source=>source.resourceId),['ref-b','ref-a']);
 assert.match(doc.sources[0].text,/Evidence for ref-b/);
 assert.match(doc.sources[1].text,/Evidence for ref-a/);
 const failed=await request(['ref-a','missing']);
 assert.ok(failed.statusCode>=400);
 const before=await f.request('GET','/api/presentations');
 assert.deepEqual(before.presentations.map((item:{id:string})=>item.id),[doc.id]);
 assert.deepEqual(await fs.readdir(path.join(f.root,'workspace/presentations')),[doc.id]);
 assert.equal((await request(['ref-a'])).statusCode,201);
 assert.equal((await request(['ref-a','../outside'])).statusCode,400);
});


test('interactive slide SVG reads referenced image once and ignores unrelated sources without relaxing export verification',async()=>{
 const f=await fixture();
 try{
  const p=await f.create();
  const directory=await presentationStore(f.root).root(p.document.id);
  const image=Buffer.from(createCanvas(2,2).toBuffer('image/png'));
  await fs.mkdir(path.join(directory,'assets'));
  const used=path.join(directory,'assets','used.png'),unused=path.join(directory,'assets','unused.pdf');
  await fs.writeFile(used,image);
  await fs.writeFile(unused,'unrelated material changed outside EchoPaper');
  const usedSource={id:'used', assetId:'used.png', name:'used image', kind:'image' as const, text:'', hash:hash(image)};
  const unusedSource={id:'unused', assetId:'unused.pdf', name:'unused PDF', kind:'pdf' as const, text:'', hash:hash('original unrelated material')};
  const document={...p.document,sources:[usedSource,unusedSource]};
  const originalRead=fs.readFile;
  const reads:string[]=[];
  let captured:Awaited<ReturnType<typeof inlinePreviewImages>>;
  try {
   fs.readFile=(async(file,...options)=>{
    reads.push(String(file));
    const snapshot=await (Reflect.apply(originalRead,fs,[file,...options]) as Promise<Buffer>);
    if(file===used)await fs.writeFile(used,'changed just after this read');
    return snapshot;
   }) as typeof fs.readFile;
   captured=await inlinePreviewImages(directory,document,['used.png','used.png']);
  } finally { fs.readFile=originalRead; }
  assert.deepEqual(reads,[used]);
  assert.equal(captured['used.png'],'data:image/png;base64,'+image.toString('base64'));
  await assert.rejects(()=>inlinePreviewImages(directory,document,['used.png']),{statusCode:409});
  await fs.writeFile(used,image);
  await assert.rejects(()=>selectedAssets(directory,document),{statusCode:409});
 }finally{await f.close();}
});

test('slide frame uses the original style validation and encodes the required original bytes without a second read',async()=>{
 const f=await fixture();
 try{
  const dir=path.join(f.root,'shared/presentation-styles/hzau-clean/1.0.0');
  const logo=path.join(dir,'logo.svg');
  const original=await fs.readFile(logo);
  const originalRead=fs.readFile;
  let logoReads=0;
  try {
   fs.readFile=(async(file,...options)=>{
    const snapshot=await (Reflect.apply(originalRead,fs,[file,...options]) as Promise<Buffer>);
    if(file===logo){logoReads++;await fs.writeFile(logo,'changed after validation read');}
    return snapshot;
   }) as typeof fs.readFile;
   assert.deepEqual(await readPreviewFrame(f.root,'hzau-clean','1.0.0','body'),{
    logo:'data:image/svg+xml;base64,'+original.toString('base64'),
   });
  } finally { fs.readFile=originalRead; }
  assert.equal(logoReads,1);
  await assert.rejects(()=>readPreviewFrame(f.root,'hzau-clean','1.0.0','body'),{statusCode:409});
  await fs.writeFile(logo,original);
  assert.deepEqual(await readPreviewFrame(f.root,'hzau-clean','1.0.0','contents'),{});
  await fs.writeFile(path.join(dir,'cover.jpeg'),'changed unused style asset');
  await assert.rejects(()=>readPreviewFrame(f.root,'hzau-clean','1.0.0','body'),{statusCode:409});
  await fs.writeFile(path.join(dir,'template.pptx'),'changed template');
  await assert.rejects(()=>readPreviewFrame(f.root,'hzau-clean','1.0.0','contents'),{statusCode:409,message:/样式模板/});
 }finally{await f.close();}
});

test('saved SVG keeps hash checks before layout and reports exact missing fonts if the host lacks them',async()=>{
 const f=await fixture();
 try{
  let p=await f.create();
  const s=slide();
  p=await f.request('PUT',`/api/presentations/${p.document.id}`,{document:{...p.document,slides:[s]},expectedHash:p.hash});
  const url=`/api/presentations/${p.document.id}/slides/${s.id}/preview.svg?expectedHash=`;
  assert.equal((await f.app.inject(url+'0'.repeat(64))).statusCode,409);
  const response=await f.app.inject(url+p.hash);
  try { ensureFonts(); } catch(error) {
   assert.ok(error instanceof MissingPresentationFontsError);
   assert.equal(response.statusCode,422,response.body);
   assert.deepEqual(response.json(),{error:error.message,code:'presentation_fonts_missing',missingFonts:error.missingFonts});
   assert.ok(error.missingFonts.length>0);
   return;
  }
  assert.equal(response.statusCode,200,response.body);
  assert.match(response.headers['content-type'] as string,/^image\/svg\+xml/);
  assert.match(response.body,/<svg/);
 }finally{await f.close();}
});
