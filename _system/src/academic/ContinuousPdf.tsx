import {memo,useLayoutEffect,useEffect,useMemo,useRef,useState,type CSSProperties,type RefObject} from 'react';
import {TextLayer,type PDFDocumentProxy,type PDFPageProxy,type RenderTask} from 'pdfjs-dist';
import {mostVisiblePdfPage} from '../pdfClick';
import {observePdfVisibility,pdfRasterScale} from './pdfRendering';
import {readingPageInput} from './readingPosition';

type PageSize={width:number;height:number};
const PAGE_PREFETCH_PX=900;
export interface PdfPageNavigation {
 pendingPage?:number;
 jump?:(page:number)=>void;
}
type PdfPageProps={estimate:PageSize;pdf:PDFDocumentProxy;number:number;zoom:number;container:RefObject<HTMLDivElement|null>;dpr?:number};
export const PdfPage=memo(function PdfPage({pdf,number,zoom,container,estimate,dpr=typeof window==='undefined'?1:window.devicePixelRatio||1}:PdfPageProps){
 const host=useRef<HTMLDivElement>(null),canvas=useRef<HTMLCanvasElement>(null),layer=useRef<HTMLDivElement>(null);
 const committedText=useRef<TextLayer|undefined>(undefined),zoomRef=useRef(zoom);
 const [visible,setVisible]=useState(false),[page,setPage]=useState<PDFPageProxy>(),[loadError,setLoadError]=useState('');
 const [paintError,setPaintError]=useState(''),[textError,setTextError]=useState(''),[empty,setEmpty]=useState(false);
 const [nearScreen,setNearScreen]=useState(false);
 const renderDpr=nearScreen?dpr:1;
 const size=useMemo(()=>page?.getViewport({scale:1})??estimate,[page,estimate]);
 useLayoutEffect(()=>{
  zoomRef.current=zoom;
  if(page)committedText.current?.update({viewport:page.getViewport({scale:zoom})});
 },[page,zoom]);
 useEffect(()=>{
  const element=host.current;
  if(element)return observePdfVisibility(element,container.current,PAGE_PREFETCH_PX,setVisible);
 },[container]);
 useEffect(()=>{
  const element=host.current;
  if(element&&dpr>1)return observePdfVisibility(element,container.current,120,setNearScreen);
 },[container,dpr]);
 useEffect(()=>{
  if(!visible||page)return;
  let cancelled=false;
  void pdf.getPage(number).then(value=>{if(!cancelled){setLoadError('');setPage(value);}},error=>{if(!cancelled)setLoadError(String(error));});
  return()=>{cancelled=true;};
 },[pdf,number,visible,page]);
 useEffect(()=>{
  const drawingCanvas=canvas.current;
  if(!visible||!drawingCanvas)return;
  return()=>{drawingCanvas.width=0;drawingCanvas.height=0;};
 },[visible]);
 useEffect(()=>{
  const drawingCanvas=canvas.current;
  if(!visible||!page||!drawingCanvas)return;
  let cancelled=false,task:RenderTask|undefined;
  const draw=async()=>{
   const viewport=page.getViewport({scale:zoom});
   const ratio=pdfRasterScale(viewport.width,viewport.height,renderDpr);
   const buffer=document.createElement('canvas');
   buffer.width=Math.max(1,Math.floor(viewport.width*ratio));
   buffer.height=Math.max(1,Math.floor(viewport.height*ratio));
   try{
    const context=buffer.getContext('2d');
    if(!context)throw Error('无法创建 PDF 画布。');
    const transform=[buffer.width/viewport.width,0,0,buffer.height/viewport.height,0,0];
    task=page.render({canvas:buffer,canvasContext:context,viewport,transform});
    await task.promise;
    if(cancelled||canvas.current!==drawingCanvas)return;
    drawingCanvas.width=buffer.width;drawingCanvas.height=buffer.height;
    drawingCanvas.getContext('2d')?.drawImage(buffer,0,0);
    drawingCanvas.dataset.ready='true';
    setPaintError('');
   }finally{buffer.width=0;buffer.height=0;}
  };
  const start=()=>void draw().catch(error=>{if(!cancelled)setPaintError(String(error));});
  // A viewport resize keeps the previous frame while the last size settles.
  const timer=drawingCanvas.dataset.ready?setTimeout(start,60):undefined;
  if(timer===undefined)start();
  return()=>{cancelled=true;clearTimeout(timer);task?.cancel();};
 },[page,zoom,visible,renderDpr]);
 useEffect(()=>{
  const textContainer=layer.current;
  if(!visible||!page||!textContainer)return;
  let cancelled=false,textLayer:TextLayer|undefined;
  const current=()=>!cancelled&&layer.current===textContainer;
  const draw=async()=>{
   const content=await page.getTextContent();
   if(!current())return;
   // Untagged PDFs must not inherit the UI locale's fallback font.
   const lang=content.lang||'und';
   textContainer.lang=lang;
   textLayer=new TextLayer({textContentSource:{...content,lang},container:textContainer,viewport:page.getViewport({scale:zoomRef.current})});
   await textLayer.render();
   if(!current())return;
   textLayer.update({viewport:page.getViewport({scale:zoomRef.current})});
   committedText.current=textLayer;
   const end=document.createElement('div');end.className='endOfContent';textContainer.append(end);
   setEmpty(!content.items.some(item=>'str'in item&&item.str.trim()));
   setTextError('');
  };
  void draw().catch(error=>{if(current())setTextError(String(error));});
  return()=>{cancelled=true;committedText.current=undefined;textLayer?.cancel();textContainer.replaceChildren();};
 },[page,visible]);
 const stopSelecting=useRef<(()=>void)|undefined>(undefined);
 useEffect(()=>()=>stopSelecting.current?.(),[]);
 const startSelecting=()=>{
  const element=layer.current;if(!element)return;
  stopSelecting.current?.();
  element.classList.add('selecting');
  const stop=()=>{
   element.classList.remove('selecting');
   document.removeEventListener('pointerup',stop);document.removeEventListener('pointercancel',stop);
   stopSelecting.current=undefined;
  };
  stopSelecting.current=stop;
  document.addEventListener('pointerup',stop);document.addEventListener('pointercancel',stop);
 };
 const style={width:size.width*zoom,height:size.height*zoom,'--total-scale-factor':zoom*(page?.userUnit??1)} as CSSProperties;
 const error=loadError||paintError||textError;
 return <section onPointerDown={startSelecting} ref={host} data-pdf-page={number} data-pdf-layout-ready={!!page||!!loadError} aria-label={`PDF 第${number}页`} style={style} className="resource-reader-page">
  {visible&&<><canvas ref={canvas} style={{width:'100%',height:'100%'}}/><div ref={layer} className="textLayer"/>
   {empty&&<p>本页无可选文字，未进行 OCR。</p>}{error&&<p role="alert">{error}</p>}</>}
 </section>;
});

const scrollingKeys=new Set(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','PageUp','PageDown','Home','End',' ','Spacebar']);

/** Hold an explicit jump while the estimated heights above the target become exact. */
function anchorPdfPage(root:HTMLDivElement,pages:HTMLElement[],index:number){
 const target=pages[index];
 const padding=Number.parseFloat(getComputedStyle(root).scrollPaddingTop)||0;
 function align(){
  const top=root.getBoundingClientRect().top+root.clientTop+padding;
  const delta=target.getBoundingClientRect().top-top;
  if(Math.abs(delta)>.5)root.scrollTo({top:root.scrollTop+delta,behavior:'instant'});
 }
 align();
 const cancellation=new AbortController();
 const observer=new ResizeObserver(update);
 const timer=setTimeout(stop,1200);
 function stop(){
  clearTimeout(timer);observer.disconnect();cancellation.abort();
 }
 function stopForKey(event:KeyboardEvent){if(scrollingKeys.has(event.key))stop();}
 function update(){
  if(cancellation.signal.aborted)return;
  if(!root.clientHeight){stop();return;}
  align();
  const cutoff=root.getBoundingClientRect().top-PAGE_PREFETCH_PX;
  let waiting=false;
  for(let preceding=index;preceding>=0;preceding--){
   const element=pages[preceding];
   if(preceding!==index&&element.getBoundingClientRect().bottom<=cutoff)break;
   if(element.dataset.pdfLayoutReady==='true')observer.unobserve(element);
   else{observer.observe(element);waiting=true;}
  }
  if(!waiting)stop();
 }
 for(const event of ['wheel','pointerdown','touchstart'])root.addEventListener(event,stop,{capture:true,passive:true,signal:cancellation.signal});
 root.addEventListener('keydown',stopForKey,{capture:true,signal:cancellation.signal});
 update();
 return stop;
}

// Keep the top line of each recently viewed document, even on a page boundary.
const positions=new Map<string,{page:number;fraction:number}>();
export default function ContinuousPdf({pdf,zoom,container,onPage,initialPage,positionKey,jump,navigation}:{positionKey:string;jump:boolean;pdf:PDFDocumentProxy;zoom:number;container:RefObject<HTMLDivElement|null>;onPage:(page:number)=>void;initialPage:number;navigation?:RefObject<PdfPageNavigation>}){
 const [estimate,setEstimate]=useState<PageSize>();
 const [dpr,setDpr]=useState(()=>typeof window==='undefined'?1:window.devicePixelRatio||1);
 useEffect(()=>{
  const query=window.matchMedia(`(resolution: ${dpr}dppx)`);
  const measure=()=>setDpr(window.devicePixelRatio||1);
  query.addEventListener('change',measure);
  return()=>query.removeEventListener('change',measure);
 },[dpr]);
 useEffect(()=>{
  let stopped=false;
  void pdf.getPage(1).then(page=>{
   const {width,height}=page.getViewport({scale:1});
   if(!stopped)setEstimate({width,height});
  }).catch(()=>{if(!stopped)setEstimate({width:612,height:792});});
  return()=>{stopped=true;};
 },[pdf]);
 const first=useRef(true);
 const callback=useRef(onPage);callback.current=onPage;
 useLayoutEffect(()=>{
  if(!estimate)return;
  const root=container.current;
  if(!root)return;
  const pages=Array.from(root.querySelectorAll<HTMLElement>('[data-pdf-page]'));
  let frame=0,lastPage:number|undefined;
  let stopAnchor:(()=>void)|undefined;
  const controller=navigation?.current;
  const jumpToPage=(page:number)=>{
   if(!pages.length||!root.clientHeight)return;
   if(controller)controller.pendingPage=undefined;
   stopAnchor?.();stopAnchor=anchorPdfPage(root,pages,readingPageInput(page,pages.length)-1);
  };
  if(controller)controller.jump=jumpToPage;
  const explicit=controller?.pendingPage??(first.current&&jump?initialPage:undefined);
  const saved=first.current&&jump?undefined:positions.get(positionKey);
  first.current=false;
  const anchor=pages[(saved?.page??initialPage)-1];
  if(controller&&explicit!==undefined)jumpToPage(explicit);
  else if(anchor&&root.clientHeight){
   const box=anchor.getBoundingClientRect();
   root.scrollTop+=box.top-root.getBoundingClientRect().top+(saved?box.height*saved.fraction:-16);
  }
  const track=()=>{
   cancelAnimationFrame(frame);
   frame=requestAnimationFrame(()=>{
    const viewport=root.getBoundingClientRect();
    let first=0,end=pages.length;
    while(first<end){
     const middle=Math.floor((first+end)/2);
     if(pages[middle].getBoundingClientRect().bottom<=viewport.top)first=middle+1;
     else end=middle;
    }
    if(!root.clientHeight||!pages[first])return;
    const box=pages[first].getBoundingClientRect();
    if(box.height){
     positions.delete(positionKey);
     positions.set(positionKey,{page:first+1,fraction:(viewport.top-box.top)/box.height});
     if(positions.size>16)positions.delete(positions.keys().next().value!);
    }
    const visible=[];
    for(let index=first;index<pages.length;index++){
     const {top,bottom}=pages[index].getBoundingClientRect();
     if(top>=viewport.bottom)break;
     visible.push({page:Number(pages[index].dataset.pdfPage),top,bottom});
    }
    const current=mostVisiblePdfPage(visible,viewport.top,viewport.bottom);
    if(current&&current!==lastPage){lastPage=current;callback.current(current);}
   });
  };
  root.addEventListener('scroll',track,{passive:true});
  track();
  return()=>{
   if(controller?.jump===jumpToPage)controller.jump=undefined;
   stopAnchor?.();cancelAnimationFrame(frame);root.removeEventListener('scroll',track);
  };
 },[pdf,estimate,zoom,positionKey,navigation,container]);
 return useMemo(()=>estimate?<>{Array.from({length:pdf.numPages},(_,i)=><PdfPage estimate={estimate} key={`${positionKey}:${i+1}`} pdf={pdf} number={i+1} zoom={zoom} dpr={dpr} container={container}/>)}</>:null,[pdf,estimate,zoom,dpr,positionKey,container]);
}
