import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {ReadingIndexItem} from '../shared/reading';
import type {Resource,WorkspaceOverview} from '../shared/workspace-types';
import type Library from '../src/academic/Library';
import {readingPapers} from '../src/academic/readingNotesData';

// Bundle real eager dependencies. The test must fail if a static path to a
// reader, a formula renderer, an editor or PDF.js slips back into these entries.
const compiled=await build({
 entryPoints:['Library','WorkbenchDock','ProgressCalendar'].map(name=>fileURLToPath(new URL('../src/academic/'+name+'.tsx',import.meta.url))),
 bundle:true,metafile:true,write:false,platform:'node',format:'cjs',packages:'external',
 outdir:'out',loader:{'.css':'empty'},jsx:'automatic',
 plugins:[{name:'lazy-boundaries',setup(builder){
  builder.onResolve({filter:/.*/},args=>args.kind==='dynamic-import'?{path:args.path,external:true}:undefined);
 }}],
});

test('the dock, calendar and library keep editors, formula renderers and reading panels lazy',()=>{
 const files=Object.keys(compiled.metafile.inputs).join('\n');
 assert.doesNotMatch(files,/\/(?:ResourceReader|PaperCardModal|ReadingNotes|LiteratureSearchPane|ResearchTextEditor|AiMarkdown|pdfDocument)\.tsx?\b/);
 assert.match(files,/\/ReadingPanels\.tsx/);
});

test('a pending, unknown or archived topic cannot expose the global collection or import actions',()=>{
 const code=compiled.outputFiles.find(file=>file.path.endsWith('Library.js'))!;
 const mod={exports:{} as {default:typeof Library}};
 new Function('require','module','exports',code.text)(createRequire(import.meta.url),mod,mod.exports);
 const overview:WorkspaceOverview={topics:[],roots:[],resources:[],operations:[],externalOriginalsIncludedInBackup:false};
 const render=(topicId?:string,overview?:WorkspaceOverview)=>renderToStaticMarkup(createElement(mod.exports.default,{
  topicId,overview,onRefresh:async()=>{},onError(){},registerGuard(){},onCreatePresentation(){},onOpenReader(){},
 }));
 for(const html of [render('a'),render('a',overview),render('a',{...overview,topics:[{id:'a',archived:true} as WorkspaceOverview['topics'][number]]})]){
  assert.match(html,/当前课题/);
  assert.doesNotMatch(html,/搜索资料|连接文件夹|制作 PPT|导入 PDF|在线检索与导入/);
 }
 const library=render(undefined,overview);
 assert.match(library,/搜索资料/);
 for(const view of ['files','notes','search']){
  assert.match(library,new RegExp(`id="library-tab-${view}"[^>]+aria-controls="library-panel-${view}"`));
  assert.match(library,new RegExp(`id="library-panel-${view}"[^>]+aria-labelledby="library-tab-${view}"`));
 }
 assert.match(library,/id="library-tab-files"[^>]+aria-selected="true" tabindex="0"/);
 assert.match(library,/id="library-tab-search"[^>]+aria-selected="false" tabindex="-1"/);
});

function note(resourceId:string):ReadingIndexItem {
 return {resourceId,updatedAt:'2026-01-01',document:{version:1,resourceId,content:'note',notes:[]}};
}
function resource(id:string):Resource {
 return {id,name:id+'.pdf',path:id+'.pdf',kind:'file',rootId:'test',size:1,revision:1,tags:[],missing:false,modifiedAt:'2026-01-01'};
}

test('reading notes request only topic members, retaining order and missing-file notes',async t=>{
 const calls:string[]=[];
 t.mock.method(globalThis,'fetch',async(url:string)=>{
  calls.push(url);
  return Response.json({documents:['a','b','c'].map(note),sources:[{...resource('a'),title:'Paper A'}]});
 });
 const signal=new AbortController().signal;
 assert.deepEqual(await readingPapers([],signal),{papers:[],incomplete:false});
 assert.deepEqual(await readingPapers(['../outside','a,b'],signal),{papers:[],incomplete:false});
 const {papers}=await readingPapers(['c','a','a'],signal);
 assert.deepEqual(calls,['/api/workspace/reading?sources=1&ids=c%2Ca']);
 assert.deepEqual(papers.map(p=>p.item.resourceId),['a','c']);
 assert.equal(papers[0].name,'Paper A');
 assert.equal(papers[1].name,'已失联的资料');
 assert.equal(papers[1].resource,undefined);
});

test('hundreds of notes use one batch, large topic requests stay bounded and stop on cancellation',async t=>{
 const ids=Array.from({length:300},(_,i)=>String(i));
 const controller=new AbortController();
 let calls=0,abort=false;
 t.mock.method(globalThis,'fetch',async(url:string)=>{
  const path=new URL(url,'http://localhost');
  assert.equal(path.pathname,'/api/workspace/reading');
  const group=path.searchParams.get('ids')?.split(',')??ids;
  calls++;
  if(abort)controller.abort();
  return Response.json({documents:group.map(id=>({...note(id),updatedAt:new Date(1e12+Number(id)).toISOString()})),sources:group.map(resource)});
 });
 const signal=controller.signal;
 assert.equal((await readingPapers(undefined,signal)).papers.length,ids.length);
 assert.equal(calls,1);
 const topic=await readingPapers(ids,signal);
 assert.equal(calls,4);
 assert.equal(topic.papers.length,ids.length);
 assert.equal(topic.papers[0].item.resourceId,'299');
 abort=true;
 await assert.rejects(readingPapers(ids,signal),{name:'AbortError'});
 assert.equal(calls,5);
});

test('a running legacy service can supply note titles in catalog pages without per-file requests',async t=>{
 const calls:string[]=[];
 let unavailable=false;
 t.mock.method(globalThis,'fetch',async(url:string)=>{
  calls.push(url);
  if(url.startsWith('/api/workspace/reading?'))return Response.json({documents:['c','a','b'].map(note)});
  if(unavailable)return Response.json({error:'offline'},{status:500});
  return Response.json({resources:[url.endsWith('offset=0')?resource('a'):{...resource('c'),missing:true}],total:2});
 });
 const signal=new AbortController().signal;
 const {papers,incomplete}=await readingPapers(['a','c'],signal);
 assert.equal(incomplete,false);
 assert.deepEqual(papers.map(p=>p.name),['c.pdf','a.pdf']);
 assert.equal(papers[0].resource?.missing,true);
 assert.deepEqual(calls.slice(1),['/api/workspace/resources?limit=250&offset=0','/api/workspace/resources?limit=250&offset=1']);
 unavailable=true;
 const partial=await readingPapers(['a'],signal);
 assert.equal(partial.papers.length,1);
 assert.equal(partial.incomplete,true);
 assert.equal(partial.papers[0].sourceUnavailable,true);
});
