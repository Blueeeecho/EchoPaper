import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {PDFDocument} from 'pdf-lib';
import type {Resource} from '../shared/workspace-types';
import {sourceFromInput} from '../server/presentations/sources';
import {hash} from '../server/storage';
import {layoutStore} from '../server/workspace/document-layout';
import {createReadingSearch} from '../server/workspace/reading-search';
import {translationCacheKey} from '../shared/bilingual-cache';

async function fixture(t:test.TestContext,pageTexts:string[]){
 const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'presentation-pdf-'));
 const search=createReadingSearch(root),store=layoutStore(root);
 t.after(async()=>{await search.close();await fs.rm(root,{recursive:true,force:true});});
 const pdf=await PDFDocument.create();
 for(const line of pageTexts){const page=pdf.addPage();if(line)page.drawText(line);}
 const bytes=Buffer.from(await pdf.save()),name='test.pdf',filename=path.join(root,name),digest=hash(bytes);
 await fs.writeFile(filename,bytes);
 const resource:Resource={id:'article',name,rootId:'root',path:name,kind:'file',size:bytes.length,modifiedAt:'',tags:[],missing:false,revision:1,hash:digest};
 const read=()=>sourceFromInput(root,root,{resourceId:resource.id,name:'本次汇报'},async()=>({resource,filename,hash:digest}),search.readText);
 async function ocr(text:string,sourceHash=digest){
  await store.writeLayout({version:1,resourceId:resource.id,sourceHash,parsedAt:new Date().toISOString(),pageCount:1,costPages:1,
   pages:[{page_num:1,layouts:[{layout_id:'p1',type:'text',text}]}]});
 }
 async function cache(pages:string[]){
  const directory=path.join(root,'workspace/literature-text');await fs.mkdir(directory,{recursive:true});
  await fs.writeFile(path.join(directory,digest+'.json'),JSON.stringify({version:1,sourceHash:digest,pages:pages.map((text,i)=>({page:i+1,text}))}));
 }
 return {root,bytes,resource,read,ocr,cache,store};
}

test('library PDF freezes current OCR original, supplements missing pages from PDF and reports coverage',async t=>{
 const f=await fixture(t,['Native first page','Native second page','']);
 await f.ocr('OCR on first page');
 await f.store.mergeTranslations(f.resource.id,{[translationCacheKey({id:'test',model:'test'},'zh-CN','OCR on first page')]:'不应引用译文'},f.resource.hash);
 const source=await f.read();
 assert.equal(source.name,'本次汇报');assert.equal(source.textOrigin,'mixed');
 assert.equal(source.text,'[Page 1]\nOCR on first page\n\n[Page 2]\nNative second page\n\n[Page 3]\n');
 assert.equal(source.textPages,2);assert.equal(source.totalPages,3);
 assert.deepEqual(await fs.readFile(path.join(f.root,'assets',source.assetId!)),f.bytes);
});

test('library PDF discards stale OCR and prefers matching literature cache to native decoding',async t=>{
 const f=await fixture(t,['Current original']);await f.ocr('Stale OCR',hash('old version'));
 const native=await f.read();assert.equal(native.textOrigin,'pdf-text');assert.match(native.text,/Current original/);
 await f.cache(['Previously extracted current original']);
 const cached=await f.read();assert.equal(cached.textOrigin,'pdf-cache');assert.match(cached.text,/Previously extracted/);
});

test('scanned PDF gives an actionable error and can be added after OCR without running a remote service',async t=>{
 const f=await fixture(t,['']);
 await assert.rejects(f.read(),/test.pdf.*OCR/);
 await f.ocr('Scanned and recognized');
 const source=await f.read();assert.equal(source.textOrigin,'ocr');assert.equal(source.textPages,1);
 assert.equal(source.text,'[Page 1]\nScanned and recognized');
});

test('an empty page in a matching text cache falls back to that PDF page',async t=>{
 const f=await fixture(t,['Native first page','Native second page']);
 await f.cache(['Cached first page','   ']);
 const source=await f.read();
 assert.equal(source.text,'[Page 1]\nCached first page\n\n[Page 2]\nNative second page');
 assert.equal(source.textOrigin,'mixed');assert.equal(source.textPages,2);
});
