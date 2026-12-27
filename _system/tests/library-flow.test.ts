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

const compiled=await build({
 entryPoints:['Library','ReadingNotes'].map(name=>fileURLToPath(new URL('../src/academic/'+name+'.tsx',import.meta.url))),
 bundle:true,metafile:true,write:false,platform:'node',format:'cjs',packages:'external',
 outdir:'out',loader:{'.css':'empty'},jsx:'automatic',
 plugins:[{name:'lazy-boundaries',setup(builder){
  builder.onResolve({filter:/.*/},args=>args.kind==='dynamic-import'?{path:args.path,external:true}:undefined);
 }}],
});

test('opening the library or reading notes does not load the PDF viewer',()=>{
 const files=Object.keys(compiled.metafile.inputs).join('\n');
 assert.doesNotMatch(files,/\/(?:ResourceReader|pdfDocument)\.tsx?\b/);
 const library=Object.entries(compiled.metafile.outputs).find(([name])=>name.endsWith('Library.js'))!;
 assert.doesNotMatch(Object.keys(library[1].inputs).join('\n'),/\/(?:ReadingNotes|AiMarkdown)\.tsx\b/);
});

test('a pending, unknown or archived topic cannot expose the global collection or import actions',()=>{
 const code=compiled.outputFiles.find(file=>file.path.endsWith('Library.js'))!;
 const mod={exports:{} as {default:typeof Library}};
 new Function('require','module','exports',code.text)(createRequire(import.meta.url),mod,mod.exports);
 const overview:WorkspaceOverview={topics:[],roots:[],resources:[],operations:[],externalOriginalsIncludedInBackup:false};
 const render=(topicId?:string,overview?:WorkspaceOverview)=>renderToStaticMarkup(createElement(mod.exports.default,{
  topicId,overview,onRefresh:async()=>{},onError(){},registerGuard(){},
 }));
 const archived={id:'archived',archived:true} as WorkspaceOverview['topics'][number];
 for(const html of [render('a'),render('a',overview),render('archived',{...overview,topics:[archived]})]){
  assert.match(html,/当前课题/);
  assert.doesNotMatch(html,/搜索资料|连接文件夹|导入 PDF|阅读笔记与摘录/);
 }
 assert.match(render(undefined,overview),/搜索资料/);
});

function note(resourceId:string):ReadingIndexItem {
 return {resourceId,updatedAt:'2026-01-01',document:{version:1,resourceId,content:'note',notes:[]}};
}
function resource(id:string):Resource {
 return {id,name:id+'.pdf',path:id+'.pdf',kind:'file',rootId:'test',size:1,revision:1,tags:[],missing:false,modifiedAt:'2026-01-01'};
}

test('reading notes request only topic members, retaining order and notes with missing originals',async()=>{
 const documents=['a','b','c'].map(note),calls:string[]=[];
 const lookup=async(id:string)=>{calls.push(id);if(id==='c')throw Error('missing');return resource(id);};
 const signal=new AbortController().signal;
 assert.deepEqual(await readingPapers(documents,new Set(),lookup,signal),[]);
 const papers=await readingPapers(documents,new Set(['c','a']),lookup,signal);
 assert.deepEqual(calls,['a','c']);
 assert.deepEqual(papers.map(p=>p.item.resourceId),['a','c']);
 assert.equal(papers[0].name,'a.pdf');
 assert.equal(papers[1].resource,undefined);
});

test('the all-topics view bounds pending requests and stops after a scope change',async()=>{
 const documents=Array.from({length:30},(_,i)=>note(String(i)));
 const controller=new AbortController();
 let active=0,peak=0;
 const papers=await readingPapers(documents,undefined,async id=>{
  active++;peak=Math.max(peak,active);
  await new Promise<void>(resolve=>setImmediate(resolve));
  active--;return resource(id);
 },controller.signal);
 assert.equal(papers.length,documents.length);
 assert.ok(peak>0&&peak<=6);
 let calls=0;
 await assert.rejects(readingPapers(documents,undefined,async id=>{
  calls++;controller.abort();return resource(id);
 },controller.signal),{name:'AbortError'});
 assert.equal(calls,1);
});
