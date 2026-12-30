import {internalRoot} from '../layout.ts';
import fs from 'node:fs/promises';
import {DOMParser} from '@xmldom/xmldom';
import {buildBilingualDocument,type DocumentLayout} from '../../shared/bilingual';
import {textFingerprint} from '../../shared/bilingual-cache';
import {CJK_CHAR,cjkTolerantPattern,normalizeSearchText as normalize,parseSearchTerms as searchTerms} from '../../shared/search-text';
import type {Resource,ResourceSearchMatch} from '../../shared/workspace-types';
import {assertNoSymlinks} from '../security';
import {atomicWrite,withLock} from '../storage';
import path from 'node:path';
import {readingFolders,readingFileStamp as stamp,validReadingId as safeId} from './reading-files';
import type {IndexedResource} from './catalog';

export {searchTerms};
export interface ReadingTextBlock {text:string;page:number;translations?:string[]}
export interface InDocumentSearchHit {index:number;page:number;source:'ocr'|'translation'|'text';snippet:string;terms:string[]}
export interface InDocumentSearchResult {matches:InDocumentSearchHit[];total:number;hasOcr:boolean;hasTranslation:boolean}
interface SearchDocument {version:2;resourceId:string;sourceHash:string;layoutStamp:string;translationStamp:string;blocks:ReadingTextBlock[]}
interface SearchPassage {blockIndex:number;text:string;normalized:string;source:'ocr'|'translation';page:number}
interface CachedDocument {stamp:string;document:SearchDocument;passages:SearchPassage[]}
function validDocument(value:SearchDocument|null):value is SearchDocument{
 return !!value&&value.version===2&&typeof value.resourceId==='string'&&typeof value.sourceHash==='string'
  &&typeof value.layoutStamp==='string'&&typeof value.translationStamp==='string'&&Array.isArray(value.blocks)
  &&value.blocks.every(block=>typeof block.text==='string'&&Number.isSafeInteger(block.page)&&block.page>0
   &&(block.translations===undefined||Array.isArray(block.translations)&&block.translations.every(text=>typeof text==='string')));
}
const file=async(root:string,id:string,kind:'layout'|'translation'|'search')=>{
 if(!safeId.test(id))throw Error('资料ID无效。');
 const relative=kind==='search'?`workspace/reading-search/${id}.json`:`workspace/reading-layout/${id}${kind==='translation'?'.translations':''}.json`;
 return assertNoSymlinks(internalRoot(root),relative,true);
};
async function readJson<T>(filename:string):Promise<T|null>{try{return JSON.parse(await fs.readFile(filename,'utf8'));}catch(error:any){if(error.code==='ENOENT')return null;throw error;}}
function tableText(html:string):string{
 if(!html)return '';
 const separated=html.replace(/<\/?(?:td|th|tr)\b[^>]*>/gi,' ');
 try{return new DOMParser({onError:()=>{}}).parseFromString(separated,'text/html').documentElement?.textContent??'';}
 catch{return separated.replace(/<[^>]*>/g,' ');}
}

/** Store text and page anchors separately from the large OCR image payloads. */
export async function refreshReadingSearch(root:string,id:string,input:{layout?:DocumentLayout;translations?:Record<string,string>}={}):Promise<SearchDocument|null>{
 return withLock(`reading-search:${root}:${id}`,async()=>{
  const layoutFile=await file(root,id,'layout'),translationFile=await file(root,id,'translation'),searchFile=await file(root,id,'search');
  const [layoutStamp,translationStamp]=await Promise.all([stamp(layoutFile),stamp(translationFile)]);
  if(!layoutStamp){await fs.rm(searchFile,{force:true});return null;}
  const candidate=await readJson<SearchDocument>(searchFile).catch(()=>null),previous=validDocument(candidate)&&candidate.resourceId===id?candidate:null;
  if(!input.layout&&!input.translations&&previous&&previous.layoutStamp===layoutStamp&&previous.translationStamp===translationStamp)return previous;
  let blocks:ReadingTextBlock[],sourceHash:string;
  if(!input.layout&&previous&&previous.layoutStamp===layoutStamp){blocks=previous.blocks.map(({text,page})=>({text,page}));sourceHash=previous.sourceHash;}
  else{
   const layout=input.layout??await readJson<DocumentLayout>(layoutFile);
   if(!layout||layout.version!==1||layout.resourceId!==id||!Array.isArray(layout.pages))return null;
   sourceHash=layout.sourceHash;
   blocks=buildBilingualDocument(layout,{translateAppendix:true}).blocks
    .map(block=>({text:block.text||tableText(block.tableHtml??''),page:block.page+1}))
    .filter(block=>block.text.trim());
  }
  const translations=input.translations??await readJson<Record<string,string>>(translationFile).catch(()=>null)??{};
  const index=new Map<string,Set<string>>();
  for(const [key,value] of Object.entries(translations)){
   if(typeof value!=='string'||!value.trim())continue;
   const separator=key.indexOf('|',key.indexOf('|')+1),fingerprint=key.slice(separator+1);
   if(separator<0||!fingerprint.startsWith('zh-CN|'))continue;
   const values=index.get(fingerprint)??new Set<string>();values.add(value);index.set(fingerprint,values);
  }
  for(const block of blocks){const translated=index.get(textFingerprint('zh-CN',block.text));if(translated)block.translations=[...translated];}
  const [latestLayout,latestTranslation]=await Promise.all([stamp(layoutFile),stamp(translationFile)]);
  if(latestLayout!==layoutStamp||latestTranslation!==translationStamp)return null;
  const document:SearchDocument={version:2,resourceId:id,sourceHash,layoutStamp,translationStamp,blocks};
  await atomicWrite(searchFile,JSON.stringify(document));
  return document;
 });
}
export async function removeReadingSearch(root:string,id:string){await withLock(`reading-search:${root}:${id}`,async()=>fs.rm(await file(root,id,'search'),{force:true}));}

function findExcerptPosition(plain:string,terms:string[]):number{
 let best=-1;
 const lowerPlain=plain.toLowerCase();
 for(const term of terms){
  if(!term)continue;
  let idx=lowerPlain.indexOf(term);
  if(idx<0&&CJK_CHAR.test(term)){
   try{const match=new RegExp(cjkTolerantPattern(term),'iu').exec(plain);if(match)idx=match.index;}catch{}
  }
  if(idx>=0&&(best<0||idx<best))best=idx;
 }
 return best>=0?best:0;
}
function excerpt(text:string,terms:string[]):string{
 const plain=text.replace(/\s+/g,' ').trim();
 const position=findExcerptPosition(plain,terms),start=Math.max(0,position-55),end=Math.min(plain.length,start+220);
 return `${start?'…':''}${plain.slice(start,end)}${end<plain.length?'…':''}`;
}
const allTerms=(text:string,terms:string[])=>terms.every(term=>text.includes(term));

// shortcut: in-memory LRU capped at 200 papers; switch to SQLite FTS if libraries exceed ~500 PDFs
const MAX_CACHE=200;
const MAX_DOCUMENT_HITS=200;
export function createReadingSearch(root:string,options:{getText?:(id:string)=>string|undefined;getMeta?:(resource:Resource)=>Promise<{titleZh?:string;venue?:string;year?:string;keywords?:string[]}|undefined>}={}){
 const cache=new Map<string,CachedDocument>();
 let closed=false;
 function putCache(id:string,value:CachedDocument,pending?:ReadonlySet<string>){
  if(closed)return;
  cache.delete(id);
  if(cache.size>=MAX_CACHE){
   for(const key of cache.keys()){
    if(pending?.has(key))continue;
    cache.delete(key);break;
   }
   if(cache.size>=MAX_CACHE)return;
  }
  cache.set(id,value);
 }
 async function document(resource:Resource,pending?:ReadonlySet<string>):Promise<CachedDocument|undefined>{
  if(resource.missing||resource.kind!=='file'||!/\.pdf$/i.test(resource.name)||!safeId.test(resource.id))return;
  const [layoutFolder,searchFolder]=await readingFolders(internalRoot(root),'reading-layout','reading-search');
  const layoutFile=path.join(layoutFolder,`${resource.id}.json`),translationFile=path.join(layoutFolder,`${resource.id}.translations.json`),searchFile=path.join(searchFolder,`${resource.id}.json`);
  const [layoutStamp,translationStamp,searchStamp]=await Promise.all([stamp(layoutFile),stamp(translationFile),stamp(searchFile)]);
  if(closed)return;
  let signature=`${layoutStamp}|${translationStamp}|${searchStamp}`;
  const existing=cache.get(resource.id);
  if(existing?.stamp===signature){
   cache.delete(resource.id);cache.set(resource.id,existing);
   return existing.document.sourceHash===resource.hash?existing:undefined;
  }
  let value=searchStamp?await readJson<SearchDocument>(searchFile).catch(()=>null):null;
  // An ordinary read belongs to the observed version, even if the file changes mid-read.
  if(!validDocument(value)||value.resourceId!==resource.id||value.layoutStamp!==layoutStamp||value.translationStamp!==translationStamp){
   value=await refreshReadingSearch(root,resource.id);
   if(value)signature=`${value.layoutStamp}|${value.translationStamp}|${await stamp(searchFile)}`;
  }
  if(!value||value.sourceHash!==resource.hash){cache.delete(resource.id);return;}
  const passages:SearchPassage[]=value.blocks.flatMap((block,blockIndex)=>[
   {blockIndex,text:block.text,normalized:normalize(block.text),source:'ocr' as const,page:block.page},
   ...(block.translations??[]).map(text=>({blockIndex,text,normalized:normalize(text),source:'translation' as const,page:block.page})),
  ]);
  const result:CachedDocument={stamp:signature,document:value,passages};
  putCache(resource.id,result,pending);return result;
 }
 async function match(resource:IndexedResource,terms:string[],pending?:ReadonlySet<string>):Promise<ResourceSearchMatch|undefined>{
  const extra=options.getMeta?await options.getMeta(resource).catch(()=>undefined):undefined;
  if(closed)return;
  const venueLabel=[extra?.venue,extra?.year].filter(Boolean).join(' ');
  const metadata=[resource.title,extra?.titleZh,venueLabel,resource.bib?.citekey,resource.bib?.doi,resource.bib?.arxivId,...(resource.bib?.authors??[]),...(extra?.keywords??[]),resource.name,resource.path,...resource.tags].filter(Boolean).join(' ');
  const normalizedMetadata=normalize(metadata);
  if(allTerms(normalizedMetadata,terms))return {source:'metadata',snippet:excerpt(metadata,terms),terms};
  const text=resource.text??options.getText?.(resource.id)??'';
  let indexed:CachedDocument|undefined;
  try{indexed=await document(resource,pending);}catch{/* A damaged OCR cache does not prevent searching other documents. */}
  const normalizedText=normalize(text);
  // Terms contain no spaces, so none can straddle the separator between fields or passages.
  if(!terms.every(term=>normalizedMetadata.includes(term)||normalizedText.includes(term)||indexed?.passages.some(p=>p.normalized.includes(term))))return;
  let best:SearchPassage|undefined,bestHits=0;
  for(const passage of indexed?.passages??[]){
   let hits=0;
   for(const term of terms)if(passage.normalized.includes(term))hits++;
   if(hits>bestHits){best=passage;bestHits=hits;}
   if(hits===terms.length)break;
  }
  if(best)return {source:best.source,snippet:excerpt(best.text,terms),page:best.page,terms};
  return {source:'text',snippet:excerpt(text,terms),terms};
 }
 async function find(resources:IndexedResource[],query:string,signal?:AbortSignal){
  const terms=searchTerms(query),matches=new Map<string,ResourceSearchMatch>();
  // A sequential scan must not evict its own upcoming hits. Protect only their IDs,
  // and still search a miss even if there is no room to cache it.
  const pending=new Set<string>();
  if(resources.length>MAX_CACHE&&cache.size)for(const {id} of resources)if(cache.has(id))pending.add(id);
  for(let offset=0;offset<resources.length;offset+=4){
   if(closed||signal?.aborted)break;
   const results=await Promise.all(resources.slice(offset,offset+4).map(async resource=>({id:resource.id,match:await match(resource,terms,pending)})));
   if(signal?.aborted){matches.clear();break;}
   for(const result of results){
    pending.delete(result.id);
    if(result.match)matches.set(result.id,result.match);
   }
  }
  return matches;
 }
 function warm(_resources:IndexedResource[]){
  // Lazy LRU loading on demand; avoid eager boot-time RAM inflation.
 }
 async function readText(resource:Resource){
  const indexed=await document(resource);
  if(indexed?.document.blocks.length)return indexed.document.blocks;
 }
 async function searchDocument(resource:IndexedResource,query:string):Promise<InDocumentSearchResult>{
  const terms=searchTerms(query);
  let indexed:CachedDocument|undefined;
  try{indexed=await document(resource);}catch{/* Damaged cache must not crash search. */}
  const hasOcr=!!indexed&&indexed.document.blocks.length>0;
  const hasTranslation=!!indexed&&indexed.document.blocks.some(block=>(block.translations?.length??0)>0);
  if(!terms.length)return {matches:[],total:0,hasOcr,hasTranslation};
  const matches:InDocumentSearchHit[]=[];
  let total=0;
  const push=(page:number,source:InDocumentSearchHit['source'],raw:string)=>{
   if(matches.length<MAX_DOCUMENT_HITS)matches.push({index:total,page,source,snippet:excerpt(raw,terms),terms});
   total++;
  };
  if(indexed){
   let curBlock=-1,curOcr:SearchPassage|undefined,curTrans:SearchPassage[]=[],curMatched=false;
   const flushCross=()=>{
    if(!curMatched&&terms.length>1&&curOcr&&curTrans.length){
     for(const tr of curTrans){
      if(allTerms(`${curOcr.normalized} ${tr.normalized}`,terms)){
       push(tr.page,'translation',`${tr.text}（${curOcr.text}）`);
       break;
      }
     }
    }
   };
   for(const passage of indexed.passages){
    if(passage.blockIndex!==curBlock){flushCross();curBlock=passage.blockIndex;curOcr=undefined;curTrans=[];curMatched=false;}
    if(passage.source==='ocr')curOcr=passage;else curTrans.push(passage);
    if(allTerms(passage.normalized,terms)){curMatched=true;push(passage.page,passage.source,passage.text);}
   }
   flushCross();
   return {matches,total,hasOcr,hasTranslation};
  }
  const plainText=resource.text??options.getText?.(resource.id)??'';
  if(plainText){
   const paragraphs=plainText.split(/\n{2,}/).map(part=>part.trim()).filter(Boolean);
   for(const para of paragraphs){
    if(allTerms(normalize(para),terms))push(1,'text',para);
   }
  }
  return {matches,total,hasOcr,hasTranslation};
 }
 return {find,warm,readText,searchDocument,async close(){closed=true;cache.clear();}};
}
