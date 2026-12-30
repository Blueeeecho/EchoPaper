import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type ResourceReader from '../src/academic/ResourceReader';
import type {Resource} from '../shared/workspace-types';
import {emptyWorkbenchReadingState,focusPaperTab,openPaperTab,readWorkbenchReadingState,writeWorkbenchReadingState} from '../src/academic/workspaceTabs';

const resource:Resource={id:'paper',rootId:'sample',name:'sample.pdf',path:'sample.pdf',kind:'file',size:1,modifiedAt:'',tags:[],missing:false,revision:1,hash:'current'};

test('only an excerpt jump opens the excerpts panel and temporarily overrides the saved reader view',async t=>{
 const compiled=await build({
  entryPoints:[fileURLToPath(new URL('../src/academic/ResourceReader.tsx',import.meta.url))],
  bundle:true,write:false,platform:'node',format:'cjs',packages:'external',jsx:'automatic',
  plugins:[{name:'reader-shell',setup(builder){
   builder.onResolve({filter:/\.css$|\/(?:pdfDocument|ContinuousPdf|BilingualReading|ResearchTextEditor|AiMarkdown|ReadingSplit|PaperCardModal)$/},args=>({path:args.path,namespace:'reader-stub'}));
   builder.onLoad({filter:/.*/,namespace:'reader-stub'},args=>({contents:args.path.endsWith('ReadingSplit')?'export default function Split({children}){return children;}':'export function openPdfDocument(){} export default function Stub(){return null;}'}));
  }}],
 });
 const module={exports:{} as {default:typeof ResourceReader}};
 new Function('require','module','exports',compiled.outputFiles[0].text)(createRequire(import.meta.url),module,module.exports);
 const saved=JSON.stringify({panel:false,tab:'notes',view:'bilingual'}),previous=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
 let writes=0;
 Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
  getItem:(key:string)=>key==='echopaper-reader:prefs'?saved:null,setItem:()=>{writes++;},
 }});
 t.after(()=>{if(previous)Object.defineProperty(globalThis,'localStorage',previous);else Reflect.deleteProperty(globalThis,'localStorage');});
 const render=(initialPage?:number,excerptId?:string)=>renderToStaticMarkup(createElement(module.exports.default,{resource,onClose(){},initialPage,excerptId,embedded:true}));
 for(const html of [render(2,'chosen'),render(undefined,'unlocated')]){
  assert.doesNotMatch(html,/<aside[^>]*class="reader-panel"[^>]*hidden/);
  assert.match(html,/<button role="tab" tabindex="0" aria-selected="true">(?:(?!<\/button>)[^])*摘录/);
  assert.match(html,/<button role="tab" tabindex="-1" aria-selected="false">(?:(?!<\/button>)[^])*文献笔记/);
  assert.match(html,/<button aria-pressed="true" title="原版 PDF">/);
 }
 for(const html of [render(),render(2)]){
  assert.match(html,/<aside[^>]*class="reader-panel"[^>]*hidden/);
  assert.match(html,/<button aria-pressed="false" title="原版 PDF">/);
 }
 assert.equal(writes,0);
});

test('excerpt IDs follow a single jump, never a normal tab activation, search or restored session',()=>{
 let state=openPaperTab(emptyWorkbenchReadingState(),resource,{initialPage:2,excerptId:'first'});
 assert.equal(state.tabs[0].excerptId,'first');
 state=openPaperTab(state,resource,{initialPage:2,excerptId:'second'});
 assert.equal(state.tabs[0].excerptId,'second');
 state=openPaperTab(state,resource,{activate:false});
 assert.equal(state.tabs[0].excerptId,'second');
 assert.equal(focusPaperTab(state,resource.id).tabs[0].excerptId,undefined);
 assert.equal(openPaperTab(state,resource,{initialPage:2}).tabs[0].excerptId,undefined);
 let stored='';
 writeWorkbenchReadingState(state,{setItem:(_,value)=>{stored=value;}});
 assert.ok(!stored.includes('excerptId'));
 assert.equal(readWorkbenchReadingState({getItem:()=>stored}).tabs[0].excerptId,undefined);
});
