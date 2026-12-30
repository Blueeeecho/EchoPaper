import {isolateHistory} from '@codemirror/commands';
import {type EditorState,type TransactionSpec} from '@codemirror/state';
import {EditorView,ViewPlugin} from '@codemirror/view';

type Side='before'|'after';

/** Keep a blank separator between the new paragraph and the GFM table.
 * Reuse an empty paragraph on repeated clicks, without rewriting any cells. */
export function tableParagraph(state:EditorState,from:number,text:string,side:Side,navigate=false):TransactionSpec|undefined{
 const {doc}=state,end=from+text.length;
 if(state.readOnly||!text||from<0||end>doc.length||state.sliceDoc(from,end)!==text)return;
 const after=side==='after',step=after?1:-1;
 const edge=doc.lineAt(after?end:from);
 const available=after?doc.lines-edge.number:edge.number-1;
 const line=(distance:number)=>doc.line(edge.number+step*distance);
 let blanks=0;
 while(blanks<available&&blanks<3&&!line(blanks+1).length)blanks++;
 // Leaving a cell for existing prose must not add a paragraph on each trip.
 if(navigate&&blanks<2&&blanks<available){
  const adjacent=line(blanks+1);
  return {selection:{anchor:after?adjacent.from:adjacent.to},scrollIntoView:true,userEvent:'select.table'};
 }
 if(blanks>=2)return {selection:{anchor:line(2).from},scrollIntoView:true,userEvent:'select.table'};
 const count=(available===blanks?2:3)-blanks;
 const at=after?edge.to:edge.from;
 return {
  changes:{from:at,insert:'\n'.repeat(count)},
  selection:{anchor:after?at+2:at+count-2},scrollIntoView:true,
  userEvent:'input.table.paragraph',annotations:isolateHistory.of('full'),
 };
}

const tables=new WeakMap<HTMLElement,()=>string>();

export function enterTableParagraph(view:EditorView,dom:HTMLElement,side:Side,navigate=false){
 if(!view.contentDOM.contains(dom)||view.state.readOnly)return false;
 const text=tables.get(dom)?.();
 if(!text)return false;
 const spec=tableParagraph(view.state,view.posAtDOM(dom),text,side,navigate);
 if(!spec)return false;
 const original=view.state.doc;
 view.dispatch(spec);
 if(spec.changes&&view.state.doc===original){
  const status=dom.querySelector<HTMLElement>('[role=status]');
  if(status)status.textContent='超出笔记长度上限，无法插入段落';
  return false;
 }
 view.focus();
 return true;
}

export function addParagraphButtons(view:EditorView,dom:HTMLElement,bar:HTMLElement,text:()=>string){
 tables.set(dom,text);
 dom.classList.add('note-table-block');
 const group=document.createElement('div');
 group.className='note-table-paragraphs';
 for(const side of ['before','after'] as const){
  const button=document.createElement('button');
  button.type='button';
  button.textContent=side==='before'?'↑ 表前插入':'↓ 表后插入';
  button.title=side==='before'?'在表格前插入段落':'在表格后插入段落';
  button.setAttribute('aria-label',button.title);
  button.onmousedown=event=>event.preventDefault();
  button.onclick=()=>enterTableParagraph(view,dom,side);
  group.append(button);
 }
 bar.append(group);
}

// A block replacement at the document edge has no text line to receive a
// click. Intercept only empty space beyond the first or last table.
export const tableGapClicks=ViewPlugin.define(view=>{
 const place=(event:MouseEvent)=>{
  if(event.defaultPrevented||event.button!==0||event.detail>1||event.shiftKey||event.metaKey||event.altKey||event.ctrlKey||view.state.readOnly)return;
  const target=event.target;
  if(!(target instanceof HTMLElement))return;
  // Empty CodeMirror lines normally contain a single <br>.
  const emptyLine=target.closest('.cm-line');
  if(target!==view.contentDOM&&target!==view.scrollDOM&&
     !target.matches('.note-table-block,.note-grid-tools,.note-table-paragraphs')&&
     !(emptyLine&&!emptyLine.textContent))return;
  const nodes=view.contentDOM.querySelectorAll<HTMLElement>('.note-table-block');
  if(!nodes.length)return;
  for(const side of ['before','after'] as const){
   const before=side==='before',dom=nodes[before?0:nodes.length-1];
   const rect=dom.querySelector('table')?.getBoundingClientRect();
   if(!rect||(before?event.clientY>=rect.top:event.clientY<=rect.bottom))continue;
   const from=view.posAtDOM(dom),text=tables.get(dom)?.();
   if(!text)continue;
   const {doc}=view.state;
   const distance=before?from:doc.length-from-text.length;
   // Beyond two newlines the user already has independently editable lines.
   if(distance>2||distance<0)continue;
   const gap=before?view.state.sliceDoc(0,from):view.state.sliceDoc(from+text.length);
   if(!/^\n*$/.test(gap))continue;
   event.preventDefault();
   event.stopPropagation();
   enterTableParagraph(view,dom,side);
   return;
  }
 };
 view.scrollDOM.addEventListener('mousedown',place,true);
 return {destroy:()=>view.scrollDOM.removeEventListener('mousedown',place,true)};
});
