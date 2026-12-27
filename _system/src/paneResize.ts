export interface PointerCaptureHandle extends EventTarget { setPointerCapture(id:number):void;releasePointerCapture(id:number):void;hasPointerCapture(id:number):boolean }
export interface PaneResizeOptions {axis?:'x'|'y';minimum?:number;maximum?:number;onFinish?:()=>void}
/** Capture the drag without disabling text selection on the document. */
export function beginPaneDrag(events:EventTarget,handle:PointerCaptureHandle,pointerId:number,onMove:(pointer:PointerEvent)=>void,onFinish?:()=>void) {
 let active=true;
 const move=(event:Event)=>{
  const pointer=event as PointerEvent;
  if(active&&pointer.pointerId===pointerId)onMove(pointer);
 };
 const finish=(event?:Event)=>{
  if(!active)return;
  if(event && 'pointerId' in event && event.pointerId!==pointerId)return;
  active=false;
  events.removeEventListener('pointermove',move);
  events.removeEventListener('pointerup',finish);
  events.removeEventListener('pointercancel',finish);
  events.removeEventListener('blur',finish);
  handle.removeEventListener('lostpointercapture',finish);
  try{if(handle.hasPointerCapture(pointerId))handle.releasePointerCapture(pointerId);}catch{}
  onFinish?.();
 };
 events.addEventListener('pointermove',move);
 events.addEventListener('pointerup',finish);
 events.addEventListener('pointercancel',finish);
 events.addEventListener('blur',finish);
 handle.addEventListener('lostpointercapture',finish);
 try{handle.setPointerCapture(pointerId);}catch{/* Window listeners still clean up if capture is unavailable. */}
 return ()=>finish();
}

export function beginPaneResize(events:EventTarget,handle:PointerCaptureHandle,pointerId:number,left:number,width:number,onChange:(percent:number)=>void,options:PaneResizeOptions={}) {
 return beginPaneDrag(events,handle,pointerId,pointer=>{
  if(!(width>0))return;
  const position=options.axis==='y'?pointer.clientY:pointer.clientX;
  onChange(Math.min(options.maximum??72,Math.max(options.minimum??28,(position-left)/width*100)));
 },options.onFinish);
}
