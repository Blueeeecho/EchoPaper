import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {BilingualBlock} from '../shared/bilingual';
import {buildTermHighlightRegex,findBilingualMatches,normalizeSearchText} from '../src/academic/inPaperSearch';
import {createReadingSearch} from '../server/workspace/reading-search';
import type {IndexedResource} from '../server/workspace/catalog';

test('normalizeSearchText and buildTermHighlightRegex match spaced CJK OCR glyphs',()=>{
 assert.equal(normalizeSearchText('基于知识图谱的对虾 养殖智能问答模型'), '基于知识图谱的对虾养殖智能问答模型');
 assert.equal(normalizeSearchText('Chain  of   Thought'), 'chain of thought');

 const regex=buildTermHighlightRegex(['对虾养殖']);
 assert.ok(regex);
 const parts='我国对虾 养殖业发展迅速。'.split(regex);
 assert.equal(parts.length,3);
 assert.equal(parts[1],'对虾 养殖');
});

test('findBilingualMatches matches across OCR originals and Chinese translations',()=>{
 const blocks:BilingualBlock[]=[
  {id:'b1',page:0,type:'text',role:'paragraph',subType:'text',section:'body',translate:true,skipReason:'',mergedIds:[],text:'We evaluate sentence language using GlotLID across seven languages.'},
  {id:'b2',page:3,type:'title',role:'heading',subType:'doc_title_2',section:'body',translate:true,skipReason:'',mergedIds:[],text:'4.1 Evaluation Metrics'},
  {id:'b3',page:3,type:'text',role:'paragraph',subType:'text',section:'body',translate:true,skipReason:'',mergedIds:[],text:'We define compliance rate for reasoning tokens.'},
 ];
 const translations=new Map<string,string>([
  ['b1','我们使用 GlotLID 在七种语言上识别句子语种。'],
  ['b2','4.1 评估指标'],
  ['b3','我们定义思维链推理令牌的语言合规率。'],
 ]);
 const ocrHits=findBilingualMatches(blocks,b=>translations.get(b.id),'GlotLID');
 assert.equal(ocrHits.length,1);
 assert.equal(ocrHits[0].blockId,'b1');
 assert.equal(ocrHits[0].page,1);
 assert.equal(ocrHits[0].source,'ocr');

 const zhHits=findBilingualMatches(blocks,b=>translations.get(b.id),'评估指标');
 assert.equal(zhHits.length,1);
 assert.equal(zhHits[0].blockId,'b2');
 assert.equal(zhHits[0].page,4);
 assert.equal(zhHits[0].source,'translation');

 const crossHits=findBilingualMatches(blocks,b=>translations.get(b.id),'token 合规率');
 assert.equal(crossHits.length,1);
 assert.equal(crossHits[0].blockId,'b3');
});

test('server reading-search searches spaced CJK OCR text and returns page-anchored in-document matches',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'echopaper-search-'));
 try{
  const id='paper-test-1';
  const sourceHash='hash-abc-123';
  const layoutDir=path.join(root,'workspace','reading-layout');
  const searchDir=path.join(root,'workspace','reading-search');
  await fs.mkdir(layoutDir,{recursive:true});
  await fs.mkdir(searchDir,{recursive:true});

  const layoutFile=path.join(layoutDir,`${id}.json`);
  const transFile=path.join(layoutDir,`${id}.translations.json`);
  await fs.writeFile(layoutFile,'{}');
  await fs.writeFile(transFile,'{}');
  const [lStat,tStat]=await Promise.all([fs.stat(layoutFile),fs.stat(transFile)]);
  const stamp=(s:typeof lStat)=>`${s.mtimeMs}:${s.ctimeMs}:${s.size}`;

  await fs.writeFile(path.join(searchDir,`${id}.json`),JSON.stringify({
   version:2,
   resourceId:id,
   sourceHash,
   layoutStamp:stamp(lStat),
   translationStamp:stamp(tStat),
   blocks:[
    {text:'我国对虾 养殖业面临病害诊断难题。',page:2},
    {text:'We measure language compliance with GlotLID.',page:4,translations:['我们使用 GlotLID 测量语言合规率与评估指标。']},
   ],
  }));

  const resource:IndexedResource={
   id,
   rootId:'lib',
   path:'paper.pdf',
   name:'paper.pdf',
   kind:'file',
   size:100,
   modifiedAt:'2026-12-08T00:00:00Z',
   tags:[],
   missing:false,
   revision:1,
   hash:sourceHash,
  };
  const searcher=createReadingSearch(root);
  try{
   const listMatches=await searcher.find([resource],'对虾养殖');
   assert.equal(listMatches.size,1);
   assert.equal(listMatches.get(id)?.page,2);
   assert.equal(listMatches.get(id)?.source,'ocr');

   const docEmpty=await searcher.searchDocument(resource,'   ');
   assert.equal(docEmpty.total,0);
   assert.equal(docEmpty.hasOcr,true);
   assert.equal(docEmpty.hasTranslation,true);

   const docZh=await searcher.searchDocument(resource,'评估指标');
   assert.equal(docZh.total,1);
   assert.equal(docZh.matches[0].page,4);
   assert.equal(docZh.matches[0].source,'translation');
   assert.match(docZh.matches[0].snippet,/评估指标/);

   const docEn=await searcher.searchDocument(resource,'GlotLID');
   assert.equal(docEn.total,2);
   assert.equal(docEn.matches[0].source,'ocr');
   assert.equal(docEn.matches[1].source,'translation');
  }finally{
   await searcher.close();
  }
 }finally{
  await fs.rm(root,{recursive:true,force:true});
 }
});
