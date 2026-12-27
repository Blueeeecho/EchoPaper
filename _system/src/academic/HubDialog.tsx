import {useLayoutEffect,useRef} from 'react';
import {X} from 'lucide-react';
export default function HubDialog({title,onClose,children,wide=false,closeDisabled=false,suspended=false,initialFocus}:{title:string;onClose:()=>void;children:React.ReactNode;wide?:boolean;closeDisabled?:boolean;suspended?:boolean;initialFocus?:string}) {
 const panel=useRef<HTMLElement>(null),close=useRef(onClose);close.current=closeDisabled?()=>{}:onClose;
 useLayoutEffect(()=>{
  const root=panel.current;
  if(suspended||!root)return;
  const before=document.activeElement as HTMLElement|null;
  const visible=(node:HTMLElement)=>node.getClientRects().length>0&&!node.closest('[inert]')&&!node.matches(':disabled');
  const focusable=()=>Array.from(root.querySelectorAll<HTMLElement>(
   'button,input,textarea,select,a[href],summary,[contenteditable="true"],[tabindex]'
  )).filter(node=>node.tabIndex>=0&&visible(node));
  const initial=initialFocus?root.querySelector<HTMLElement>(initialFocus):null;
  const nodes=focusable();
  const target=initial&&visible(initial)?initial:nodes.find(n=>n.matches('input,textarea,select'))??nodes[0]??root;
  target.focus({preventScroll:true});
  if(!root.contains(document.activeElement))root.focus({preventScroll:true});
  const key=(e:KeyboardEvent)=>{
   if(e.defaultPrevented||e.isComposing||e.keyCode===229)return;
   const nested=(document.activeElement as HTMLElement|null)?.closest('[role="dialog"]');
   if(nested&&nested!==root)return;
   if(e.key==='Escape'){e.preventDefault();close.current();return;}
   if(e.key!=='Tab')return;
   const list=focusable();
   if(!list.length){e.preventDefault();root.focus();return;}
   const first=list[0],last=list[list.length-1];
   if(!root.contains(document.activeElement)||document.activeElement===root||document.activeElement===(e.shiftKey?first:last)){
    e.preventDefault();(e.shiftKey?last:first).focus();
   }
  };
  document.addEventListener('keydown',key);
  return()=>{document.removeEventListener('keydown',key);if(before?.isConnected)before.focus({preventScroll:true});};
 },[suspended,initialFocus]);
 return <div className="academic-dialog-backdrop" style={suspended?{display:'none'}:undefined} onMouseDown={e=>{if(!closeDisabled&&e.target===e.currentTarget)onClose();}}><section ref={panel} tabIndex={-1} className={`academic-dialog ${wide?'wide':''}`} role="dialog" aria-modal="true" aria-label={title}><header><h2>{title}</h2><button disabled={closeDisabled} onClick={onClose} aria-label="关闭"><X size={19}/></button></header>{children}</section></div>;
}
