import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import * as React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {PDFDocumentProxy} from 'pdfjs-dist';
import type ContinuousPdf from '../src/academic/ContinuousPdf';
import type {PdfPage} from '../src/academic/ContinuousPdf';

const compiled=await build({entryPoints:[fileURLToPath(new URL('../src/academic/ContinuousPdf.tsx',import.meta.url))],bundle:true,write:false,platform:'node',format:'cjs',packages:'external',jsx:'automatic'});
function deferred<T>(){
 let resolve!:(value:T)=>void,reject!:(reason:unknown)=>void;
 const promise=new Promise<T>((accept,refuse)=>{resolve=accept;reject=refuse;});
 return {promise,resolve,reject};
}
const flush=()=>new Promise<void>(resolve=>setImmediate(resolve));
function drawing(){return {...deferred<void>(),cancelled:0,cancel(){this.cancelled++;}};}

function harness(context:test.TestContext,pdf:PDFDocumentProxy,textLayers:ReturnType<typeof deferred<void>>[]=[],dpr=1){
 const states:any[]=[true,undefined,'','','',false,true],refs:Array<{current:any}>=[],effects:Array<(()=>void|(()=>void))|undefined>=[],cleanups:Array<void|(()=>void)>=[];
 const dependencies:Array<readonly unknown[]|undefined>=[];
 let stateIndex=0,refIndex=0,effectIndex=0;
 const register=(effect:()=>void|(()=>void),next:readonly unknown[])=>{
  const index=effectIndex++,previous=dependencies[index];
  if(!previous||next.some((value,position)=>!Object.is(value,previous[position]))){dependencies[index]=next;effects[index]=effect;}
 };
 const hooks={...React,
  useState(initial:any){const index=stateIndex++;if(!(index in states))states[index]=initial;return [states[index],(value:any)=>{states[index]=typeof value==='function'?value(states[index]):value;}];},
  useRef(initial:any){const index=refIndex++;return refs[index]??={current:initial};},
  useEffect:register,useLayoutEffect:register,useMemo:(calculate:()=>unknown)=>calculate(),
 };
 const layers:MockTextLayer[]=[];
 class MockTextLayer{
  cancelled=0;
  lang:string;
  widths:number[]=[];
  constructor({textContentSource}:{textContentSource:{lang:string}}){this.lang=textContentSource.lang;layers.push(this);}
  render(){return textLayers[layers.indexOf(this)]?.promise??Promise.resolve();}
  update({viewport}:{viewport:{width:number}}){this.widths.push(viewport.width);}
  cancel(){this.cancelled++;}
 }
 const require=createRequire(import.meta.url),module={exports:{} as {PdfPage:typeof PdfPage}};
 new Function('require','module','exports',compiled.outputFiles[0].text)((name:string)=>name==='react'?hooks:name==='pdfjs-dist'?{TextLayer:MockTextLayer}:require(name),module,module.exports);
 const previous=Object.getOwnPropertyDescriptors(globalThis);
 Object.defineProperty(globalThis,'window',{configurable:true,value:{devicePixelRatio:dpr}});
 Object.defineProperty(globalThis,'document',{configurable:true,value:{createElement(){return {className:'',getContext:()=>({})};}}});
 const dispose=()=>{cleanups.splice(0).forEach(cleanup=>cleanup?.());};
 context.after(()=>{dispose();for(const name of ['document','window']){
  if(previous[name])Object.defineProperty(globalThis,name,previous[name]);else Reflect.deleteProperty(globalThis,name);
 }});
 const canvas={width:0,height:0,dataset:{} as Record<string,string>,getContext:()=>({drawImage(){}})};
 const layer={lang:'',children:[] as unknown[],replaceChildren(){this.children=[];},append(value:unknown){this.children.push(value);},style:{setProperty(){}}};
 const container={current:null};
 return {
  states,layers,canvas,layer,dispose,
  render(zoom:number){
   stateIndex=0;refIndex=0;effectIndex=0;
   renderToStaticMarkup(React.createElement(module.exports.PdfPage,{pdf,number:1,estimate:{width:600,height:800},zoom,container}));
   refs[1].current=states[0]?canvas:null;refs[2].current=states[0]?layer:null;
   effects.forEach((effect,index)=>{if(effect){cleanups[index]?.();cleanups[index]=effect();effects[index]=undefined;}});
  },
 };
}

function page(text:ReturnType<typeof deferred<{items:{str:string}[];lang?:string|null}>>,drawings:ReturnType<typeof drawing>[]){
 let rendered=0,read=0;
 const transforms:number[][]=[];
 return {getViewport:({scale}:{scale:number})=>({width:600*scale,height:800*scale}),
  render({transform}:{transform:number[]}){transforms.push(transform);return drawings[rendered++];},
  getTextContent(){read++;return text.promise;},count:()=>rendered,textCount:()=>read,transforms};
}

test('a pending page cannot draw after its reader unmounts',async context=>{
 const pending=deferred<any>(),text=deferred<{items:{str:string}[]}>(),task=drawing(),source=page(text,[task]);
 const pdf={getPage:()=>pending.promise} as unknown as PDFDocumentProxy;
 const h=harness(context,pdf);h.render(1);h.dispose();
 pending.resolve(source);await flush();
 assert.equal(h.canvas.width,0);assert.equal(source.count(),0);assert.equal(h.states[1],undefined);
});

for(const lang of ['en-GB',null])test(`text measurement and selection share the PDF language (${lang??'untagged'})`,async context=>{
 const drawn=drawing(),text=deferred<{items:{str:string}[];lang?:string|null}>();
 const source=page(text,[drawn]);
 const h=harness(context,{getPage:async()=>source} as unknown as PDFDocumentProxy);
 h.render(1);await flush();h.render(1);
 text.resolve({items:[{str:'Position bias'}],lang});drawn.resolve();await flush();
 assert.equal(h.layer.lang,lang??'und');assert.equal(h.layers[0].lang,h.layer.lang);
});

test('a zoom redraw cancels obsolete canvas work and updates the existing selection layer',async context=>{
 const text=deferred<{items:{str:string}[]}>(),first=drawing(),second=drawing();
 const source=page(text,[first,second]),pdf={getPage:async()=>source} as unknown as PDFDocumentProxy;
 const h=harness(context,pdf,[],2);h.render(1);await flush();h.render(1);
 text.resolve({items:[{str:'Current text'}]});await flush();
 assert.equal(source.count(),1);assert.equal(source.textCount(),1);
 h.render(1.5);assert.equal(first.cancelled,1);assert.equal(source.count(),2);
 first.reject(Object.assign(new Error('cancelled'),{name:'RenderingCancelledException'}));await flush();
 assert.equal(h.canvas.width,0);
 second.resolve();await flush();
 assert.equal(h.canvas.width,1800);assert.equal(h.canvas.height,2400);
 assert.deepEqual(source.transforms[1],[2,0,0,2,0,0]);
 assert.equal(source.textCount(),1);assert.equal(h.layers.length,1);
 assert.equal(h.layers[0].widths.at(-1),900);assert.equal(h.layer.children.length,1);
 assert.equal(h.states[3],'');
});

test('leaving the rendering range cancels PDF work and releases the page canvas',async context=>{
 const text=deferred<{items:{str:string}[]}>(),oldLayer=deferred<void>(),drawn=drawing();
 const source=page(text,[drawn]),pdf={getPage:async()=>source} as unknown as PDFDocumentProxy;
 const h=harness(context,pdf,[oldLayer]);h.render(1);await flush();h.render(1);
 text.resolve({items:[{str:'Document text'}]});drawn.resolve();await flush();
 assert.equal(h.canvas.width,600);assert.equal(h.layers.length,1);
 h.states[0]=false;h.render(1);
 assert.equal(h.layers[0].cancelled,1);assert.equal(h.canvas.width,0);assert.equal(h.canvas.height,0);
 oldLayer.reject(Object.assign(new Error('old layer stopped'),{name:'AbortException'}));await flush();
 assert.equal(h.layer.children.length,0);assert.equal(h.states[4],'');
});

test('restoring a page does not load all earlier pages, and scrolling only reads the visible region',async context=>{
 let effect:(()=>()=>void)|undefined;
 const react={...React,useRef:(current:unknown)=>({current}),useState:()=>[{width:600,height:100}],useEffect:()=>{},useMemo:(calculate:()=>unknown)=>calculate(),useLayoutEffect:(next:()=>()=>void)=>{effect=next;}};
 const require=createRequire(import.meta.url),module={exports:{} as {default:typeof ContinuousPdf}};
 new Function('require','module','exports',compiled.outputFiles[0].text)((name:string)=>name==='react'?react:name==='pdfjs-dist'?{}:require(name),module,module.exports);
 const frames=new Map<number,()=>void>();
 const previous=Object.getOwnPropertyDescriptors(globalThis);
 let frameId=0;
 Object.defineProperty(globalThis,'requestAnimationFrame',{configurable:true,value:(next:()=>void)=>{frames.set(++frameId,next);return frameId;}});
 Object.defineProperty(globalThis,'cancelAnimationFrame',{configurable:true,value:(index:number)=>frames.delete(index)});
 context.after(()=>{for(const name of ['requestAnimationFrame','cancelAnimationFrame']){if(previous[name])Object.defineProperty(globalThis,name,previous[name]);else Reflect.deleteProperty(globalThis,name);}});
 const animation=()=>{while(frames.size){const [id,next]=frames.entries().next().value!;frames.delete(id);next();}};
 let offset=0,reads=0,scroll:(()=>void)|undefined;
 const nodes=Array.from({length:256},(_,index)=>({
  dataset:{pdfPage:String(index+1)},
  getBoundingClientRect(){reads++;return{height:100,top:index*100-offset,bottom:(index+1)*100-offset};},
  scrollIntoView(){offset=index*100;},
 }));
 const container={clientHeight:120,get scrollTop(){return offset;},set scrollTop(top:number){offset=top;},getBoundingClientRect:()=>({top:0,bottom:120}),querySelectorAll:()=>nodes,addEventListener:(_type:string,next:()=>void)=>{scroll=next;},removeEventListener:()=>{scroll=undefined;}};
 const reported:number[]=[],requested:number[]=[];
 const pdf={numPages:nodes.length,getPage(number:number){requested.push(number);return number===2?Promise.reject(Error('unavailable')):Promise.resolve({});}} as unknown as PDFDocumentProxy;
 module.exports.default({pdf,positionKey:'fixture',jump:true,zoom:1,container:{current:container as unknown as HTMLDivElement},onPage:page=>reported.push(page),initialPage:3});
 const stop=effect?.();assert.ok(stop);
 try{
  await flush();animation();
  assert.deepEqual(requested,[]);assert.deepEqual(reported,[3]);
  reads=0;offset=15000;scroll?.();animation();
  assert.deepEqual(reported,[3,151]);assert.ok(reads<20);
  offset++;scroll?.();animation();assert.deepEqual(reported,[3,151]);
 }finally{stop();}
});
