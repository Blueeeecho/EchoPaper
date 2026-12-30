import {EditorSelection,EditorState,Prec,type TransactionSpec} from '@codemirror/state';
import {syntaxTree} from '@codemirror/language';
import {isolateHistory} from '@codemirror/commands';
import {EditorView,keymap} from '@codemirror/view';
import type {SyntaxNode} from '@lezer/common';

export function codeBounds(state:EditorState,node:SyntaxNode){
 const first=state.doc.lineAt(node.from),last=state.doc.lineAt(node.to);
 const fenced=node.name==='FencedCode';
 const close=fenced&&node.lastChild?.name==='CodeMark'&&node.lastChild.from>node.from?node.lastChild:null;
 const top=node.parent?.name==='Document';
 const openEnd=fenced&&first.number<last.number?first.to+1:first.from;
 const end=close?Math.max(openEnd,last.from-1):last.to;
 const info=node.getChild('CodeInfo');
 const language=info?state.sliceDoc(info.from,info.to).trim().split(/\s/)[0]:'';
 return {first,last,top,fenced,closed:!!close,start:openEnd,end,language};
}

export function codeAt(state:EditorState,pos=state.selection.main.from){
 const line=state.doc.lineAt(pos);
 const indent=/^\s+/.exec(line.text)?.[0].length??0;
 if(indent&&pos<line.from+indent)pos=line.from+indent;
 for(const bias of [1,-1] as const){
  for(let node:SyntaxNode|null=syntaxTree(state).resolveInner(pos,bias);node;node=node.parent){
   if(node.name==='FencedCode'||node.name==='CodeBlock')return codeBounds(state,node);
  }
 }
}

function format(changes:TransactionSpec['changes'],selection:EditorSelection):TransactionSpec{
 return {changes,selection,userEvent:'input.format',annotations:isolateHistory.of('full'),scrollIntoView:true};
}

/** A block command changes the selected lines, preserving their exact text, including blank lines. */
export function codeBlockEdit(state:EditorState,mode:'toggle'|'set'|'remove'='toggle',language=''):TransactionSpec|undefined{
 if(state.readOnly||state.selection.ranges.length!==1)return;
 const {from,to,empty}=state.selection.main;
 const block=codeAt(state);
 if(block){
  if(!block.top||to>block.last.to+1)return;
  if(mode==='set')return {};
  if(!block.fenced){
   const changes=[];
   for(let i=block.first.number;i<=block.last.number;i++){
    const line=state.doc.line(i),indent=/^(?: {4}| {0,3}\t)/.exec(line.text);
    if(indent)changes.push({from:line.from,to:line.from+indent[0].length});
   }
   const set=state.changes(changes);
   return format(set,EditorSelection.single(set.mapPos(from),set.mapPos(to)));
  }
  const raw=block.first.number===block.last.number?'':state.sliceDoc(block.start,block.end);
  const position=(offset:number)=>block.first.from+Math.min(raw.length,Math.max(0,offset-block.start));
  return format({from:block.first.from,to:block.last.to,insert:raw},EditorSelection.single(position(from),position(to)));
 }
 if(mode==='remove')return;
 const first=state.doc.lineAt(from),last=state.doc.lineAt(empty?to:to-1);
 let protectedRange=false;
 syntaxTree(state).iterate({from:first.from,to:last.to,enter(node){
  if(['Table','FencedCode','CodeBlock','HTMLBlock'].includes(node.name)){protectedRange=true;return false;}
 }});
 if(protectedRange)return;
 const raw=state.sliceDoc(first.from,last.to);
 const fence='`'.repeat(Math.max(3,...Array.from(raw.matchAll(/`{3,}/g),m=>m[0].length+1)));
 const start=fence+(/^[\w.+#-]+$/.test(language)?language:'')+'\n';
 const insert=start+raw+'\n'+fence;
 return format({from:first.from,to:last.to,insert},EditorSelection.single(from+start.length,Math.min(to,last.to)+start.length));
}

function exitCode(view:EditorView){
 const block=codeAt(view.state);
 if(!block?.top||view.state.readOnly||!view.state.selection.main.empty)return false;
 const end=block.last.to;
 const marker=block.first.text.trim().match(/^(?:`{3,}|~{3,})/)?.[0];
 const append=block.fenced&&!block.closed&&marker?'\n'+marker+'\n':end===view.state.doc.length?'\n':'';
 view.dispatch({changes:append?{from:end,insert:append}:undefined,selection:{anchor:end+(append.length||1)},scrollIntoView:true,userEvent:'input.codeExit'});
 view.focus();return true;
}

// A visual line also contains its hidden fence. Keep Home, End and mouse selections inside the body.
export const codeBoundaries=EditorState.transactionFilter.of(tr=>{
 const state=tr.startState;
 if(state.selection.ranges.length!==1)return tr;
 if(!tr.docChanged&&tr.selection&&tr.selection.ranges.length===1){
  const {anchor,head,from,to}=tr.selection.main;
  const block=codeAt(state,from);
  if(!block?.top||!block.closed||to>block.last.to)return tr;
  const clamp=(p:number)=>Math.max(block.start,Math.min(p,block.end));
  if(from<block.start||to>block.end)return [tr,{selection:EditorSelection.single(clamp(anchor),clamp(head))}];
 }
 if(!tr.docChanged||!(tr.isUserEvent('input.type')||tr.isUserEvent('input.paste')))return tr;
 const block=codeAt(state);
 if(!block?.top||!block.closed)return tr;
 let count=0,from=0,to=0,insert='';
 tr.changes.iterChanges((a,b,_x,_y,text)=>{count++;from=a;to=b;insert=text.toString();});
 if(count!==1||from<block.first.from||to>block.last.to)return tr;
 const start=Math.max(block.start,Math.min(from,block.end));
 const end=Math.max(block.start,Math.min(to,block.end));
 const empty=block.start===block.last.from;
 // Prompts often include their own fenced examples. Lengthen only the outer markers.
 if(/[`~\n]/.test(insert)||tr.isUserEvent('input.paste')){
  const marker=/^ {0,3}(`{3,}|~{3,})/.exec(block.first.text)?.[1];
  if(marker){
   const body=state.sliceDoc(block.start,start)+insert+state.sliceDoc(end,block.end);
   let length=marker.length;
   for(const match of body.matchAll(/^ {0,3}(`{3,}|~{3,})[ \t]*$/gm)){
    if(match[1][0]===marker[0])length=Math.max(length,match[1].length+1);
   }
   if(length>marker.length){
    const extra=marker[0].repeat(length-marker.length);
    const open=block.first.from+block.first.text.indexOf(marker);
    const close=block.last.from+block.last.text.indexOf(marker);
    return {changes:[{from:open,insert:extra},{from:start,to:end,insert:insert+(empty?'\n':'')},{from:close,insert:extra}],
     selection:{anchor:start+insert.length+extra.length},userEvent:tr.isUserEvent('input.paste')?'input.paste':'input.type'};
   }
  }
 }
 if(start===from&&end===to&&!empty)return tr;
 return {changes:{from:start,to:end,insert:insert+(empty?'\n':'')},selection:{anchor:start+insert.length},userEvent:tr.isUserEvent('input.paste')?'input.paste':'input.type'};
});

function acrossFence(view:EditorView,forward:boolean){
 const {state}=view,sel=state.selection.main,block=codeAt(state);
 if(!sel.empty||!block?.top||!block.closed||sel.head!==(forward?block.end:block.start))return false;
 const pos=forward?block.last.to+1:block.first.from-1;
 if(pos<0||pos>state.doc.length)return false;
 view.dispatch({selection:{anchor:pos},scrollIntoView:true,userEvent:'select'});
 return true;
}

export const editCodeKeys=Prec.highest(keymap.of([
 {key:'ArrowRight',run:view=>acrossFence(view,true)},
 {key:'ArrowLeft',run:view=>acrossFence(view,false)},
 {key:'Escape',run:exitCode},
 {key:'Mod-Enter',run:exitCode},
 {key:'Enter',run:view=>{
  const {state}=view,block=codeAt(state);
  if(!block?.top||state.readOnly||!block.fenced||!block.closed||state.selection.main.to>block.end||state.selection.main.from<block.start)return false;
  // A prompt may contain a list or numbered examples. Enter must not continue Markdown markup here.
  view.dispatch(state.replaceSelection('\n'),{scrollIntoView:true,userEvent:'input.type'});
  return true;
 }},
]));
