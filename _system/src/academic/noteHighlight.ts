import { workspaceLocal as localStorage } from '../workspaceScope';
import {EditorSelection,type EditorState,type ChangeSpec} from '@codemirror/state';
import {isolateHistory} from '@codemirror/commands';
import {ensureSyntaxTree} from '@codemirror/language';
import {EditorView,keymap,showTooltip} from '@codemirror/view';
import {colorNames,highlightColors,highlightEnd,highlightSpans,type HighlightColor} from '../../shared/note-highlights';

type Span={from:number;to:number};
export const highlightHint='选择荧光笔颜色，或用 ⌘ / Ctrl + Shift + H 快速标记';
export function preferredInk():HighlightColor{
 try{
  const color=localStorage.getItem('echopaper:note-ink') as HighlightColor;
  if(colorNames.includes(color))return color;
 }catch{/* Storage may be unavailable. */}
 return 'yellow';
}

export function selectedInk(state:EditorState){
 const range=state.selection.main,start=state.doc.lineAt(range.from).from,end=state.doc.lineAt(range.to).to;
 return highlightSpans(state.sliceDoc(start,end)).find(s=>range.empty?
  start+s.from<=range.from&&start+s.to>=range.to:start+s.from<range.to&&start+s.to>range.from)?.color;
}

export function formulaRanges(text:string){
 const ranges:Span[]=[];
 for(const match of text.matchAll(/^\$\$[^\S\n]*\n[\s\S]*?\n\$\$[^\S\n]*$|^\$\$[^\n]+\$\$[^\S\n]*$|(?<![\\$])\$(?!\$)([^\n$]+?)(?<!\\)\$(?!\$)/gm)){
  ranges.push({from:match.index,to:match.index+match[0].length});
 }
 return ranges;
}

/** One undo step, with a separate pair of delimiters per prose fragment. */
export function highlightEdit(state:EditorState,ink?:HighlightColor|null){
 const selection=state.selection.main;
 if(state.readOnly||state.selection.ranges.length!==1)return;
 const tree=ensureSyntaxTree(state,selection.to,100);
 if(!tree)return;
 const first=state.doc.lineAt(selection.from),last=state.doc.lineAt(selection.to);
 const excluded=formulaRanges(state.doc.toString());
 tree.iterate({from:first.from,to:last.to,enter(node){
  if(['Table','HorizontalRule','FencedCode','CodeBlock','InlineCode','Link','Image','Autolink','URL','HTMLTag','HTMLBlock','SetextHeading1','SetextHeading2','HeaderMark','ListMark','TaskMarker','QuoteMark'].includes(node.name)){
   excluded.push({from:node.from,to:node.to});return false;
  }
 }});
 excluded.sort((a,b)=>a.from-b.from);
 const marked:(Span&{end:number})[]=[],add:Span[]=[];
 const closing=highlightEnd(ink??'yellow');
 function fragment(start:number,end:number){
  const from=Math.max(start,selection.from),to=Math.min(end,selection.to);
  if(from>to||from===to&&!selection.empty)return;
  const source=state.sliceDoc(start,end);
  for(const span of highlightSpans(source)){
   const a=start+span.from,b=start+span.to;
   if(selection.empty?from>=a&&from<=b:from<b&&to>a)marked.push({from:a,end:start+span.end,to:b});
  }
  const selected=state.sliceDoc(from,to),value=selected.trim();
  if(!value||value.includes('=='))return;
  const a=from+selected.indexOf(value),b=a+value.length;
  // Avoid forming ambiguous runs of equals signs next to operators.
  if(!highlightSpans(source.slice(0,a-start)+'=='+value+closing+source.slice(b-start)).some(m=>m.from===a-start&&m.to===b-start+2+closing.length))return;
  add.push({from:a,to:b});
 }
 let index=0;
 for(let n=first.number;n<=last.number;n++){
  const line=state.doc.line(n);
  let pos=line.from;
  while(index<excluded.length&&excluded[index].to<=pos)index++;
  for(let i=index;i<excluded.length&&excluded[i].from<line.to;i++){
   if(excluded[i].from>pos)fragment(pos,excluded[i].from);
   pos=Math.max(pos,excluded[i].to);
  }
  if(pos<line.to)fragment(pos,line.to);
 }
 const spans=marked.length?marked:add;
 if(!spans.length||ink===null&&!marked.length)return;
 const changes:ChangeSpec[]=[];
 if(marked.length){
  for(const {from,end,to} of marked){
   if(ink){if(state.sliceDoc(end,to)!==closing)changes.push({from:end,to,insert:closing});}
   else changes.push({from,to:from+2},{from:end,to});
  }
 }else{
  for(const {from,to} of add)changes.push({from,insert:'=='},{from:to,insert:closing});
 }
 const changeSet=state.changes(changes);
 const end=changeSet.mapPos(spans[spans.length-1].to,1);
 return {changes:changeSet,selection:spans.length===1?EditorSelection.cursor(end):EditorSelection.single(changeSet.mapPos(spans[0].from,-1),end),userEvent:'input.highlight',annotations:isolateHistory.of('full')};
}

export function highlightTools(maxLength:number|undefined,notify:(message:string)=>void,choose:(color:HighlightColor)=>void,actions?:(view:EditorView,dom:HTMLElement)=>boolean){
 const apply=(view:EditorView,ink?:HighlightColor|null)=>{
  if(view.state.readOnly)return false;
  if(ink)choose(ink);
  const edit=highlightEdit(view.state,ink);
  if(!edit){
   if(!view.state.selection.main.empty)notify('请选取正文，避开代码、链接、表格和公式。');
   else if(!ink)notify('请先选中文字，或将光标放在已有高亮内。');
  }else if(maxLength!==undefined&&edit.changes.newLength>maxLength&&edit.changes.newLength>view.state.doc.length)notify('标记后将超出笔记长度上限。');
  else{view.dispatch(edit);notify('');}
  view.focus();
  return true;
 };
 return {apply,extensions:[
  keymap.of([{key:'Mod-Shift-h',run:view=>apply(view,selectedInk(view.state)?null:preferredInk())}]),
  showTooltip.compute(['selection','doc'],state=>{
   const range=state.selection.main;
   if(range.empty||state.readOnly)return null;
   const first=state.doc.lineAt(range.from).number,last=state.doc.lineAt(range.to).number;
   // The toolbar sits directly above the first line. Keep it available for the selected text.
   const anchoredBelow=first===1||range.head===range.to&&last-first>4;
   return {pos:anchoredBelow?range.to:range.from,above:!anchoredBelow,create(view){
    const dom=document.createElement('div'),marked=selectedInk(state);
    dom.className='note-highlight-popover';dom.setAttribute('role','group');dom.setAttribute('aria-label','选区高亮');
    dom.onmousedown=event=>event.preventDefault();
    if(actions&&!actions(view,dom))return {dom};
    for(const color of colorNames){
     const button=document.createElement('button'),label=highlightColors[color]+'色高亮';
     button.type='button';button.className='note-ink-swatch';button.dataset.ink=color;
     button.title=label;button.setAttribute('aria-label',label);button.setAttribute('aria-pressed',String(marked===color));
     button.onclick=()=>apply(view,color);dom.append(button);
    }
    if(marked){
     const remove=document.createElement('button');remove.type='button';remove.textContent='取消高亮';
     remove.className='note-ink-clear';remove.onclick=()=>apply(view,null);dom.append(remove);
    }
    return {dom};
   }};
  }),
 ]};
}
