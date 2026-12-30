import {EditorSelection,EditorState,Prec,StateEffect,StateField,type TransactionSpec} from '@codemirror/state';
import {isolateHistory,redo,undo} from '@codemirror/commands';
import {syntaxTree} from '@codemirror/language';
import {EditorView,keymap} from '@codemirror/view';
import {headingLevel} from './researchMarkdownLanguage';
import {newTable} from './markdownTable';
import {codeAt,codeBlockEdit} from './codeBlocks';

export const blocks=['正文','一级标题','二级标题','三级标题','四级标题','五级标题','六级标题'] as const;
export type ListKind='bullet'|'number'|'task'|'quote';
const marks={bold:'**',italic:'*',strike:'~~',code:'`'} as const;
export type Mark=keyof typeof marks;
const markTypes={bold:'StrongEmphasis',italic:'Emphasis',strike:'Strikethrough',code:'InlineCode'};
const pendingStyle=StateEffect.define<Mark|null>();
const pending=StateField.define<Mark|null>({
 create:()=>null,
 update(value,tr){
  for(const effect of tr.effects)if(effect.is(pendingStyle))return effect.value;
  return tr.docChanged||tr.selection?null:value;
 },
});

function prefix(line:string){
 const indent=line.match(/^ {0,3}/)![0],text=line.slice(indent.length);
 const level=headingLevel(text);
 const marker=text.match(/^(?:[-+*]\s+\[[ xX]\]\s+|[-+*]\s+|\d+[.)]\s+|>\s*)/)?.[0]??'';
 const kind:ListKind|undefined=!marker?undefined:marker.startsWith('>')?'quote':marker.includes('[')?'task':/^\d/.test(marker)?'number':'bullet';
 const count=level?level+(text.slice(level).match(/^[ \t\u3000]*/)?.[0].length??0):marker.length;
 return {indent:indent.length,count,level,kind};
}

function protectedBlock(state:EditorState,from:number,to:number){
 let protectedRange=false;
 syntaxTree(state).iterate({from,to,enter(node){
  if(['Table','FencedCode','CodeBlock','HTMLBlock','HorizontalRule'].includes(node.name)&&node.from<=to&&node.to>=from){
   protectedRange=true;return false;
  }
 }});
 return protectedRange;
}

function formatSpec(changes:TransactionSpec['changes'],selection?:EditorSelection):TransactionSpec{
 return {changes,selection,annotations:isolateHistory.of('full'),userEvent:'input.format',scrollIntoView:true};
}

export function blockEdit(state:EditorState,kind:number|ListKind):TransactionSpec|undefined{
 const {from,to}=state.selection.main;
 if(kind===0&&codeAt(state))return codeBlockEdit(state,'remove');
 if(state.readOnly||protectedBlock(state,from,to))return;
 const first=state.doc.lineAt(from),last=state.doc.lineAt(to>from?to-1:to);
 const lines=[];
 for(let n=first.number;n<=last.number;n++){
  const line=state.doc.line(n);
  if(!line.text.trim()&&first.number!==last.number)continue;
  lines.push({line,...prefix(line.text)});
 }
 const clear=typeof kind==='string'&&lines.every(line=>line.kind===kind);
 const changes=lines.map(({line,indent,count},i)=>{
  const insert=clear?'':typeof kind==='number'?kind?'#'.repeat(kind)+' ':'':({bullet:'- ',number:(i+1)+'. ',task:'- [ ] ',quote:'> '})[kind];
  return {from:line.from+indent,to:line.from+indent+count,insert};
 });
 const set=state.changes(changes);
 return formatSpec(set,EditorSelection.single(set.mapPos(from,1),set.mapPos(to,1)));
}

function enclosing(state:EditorState,mark:Mark,{from,to}:{from:number;to:number}=state.selection.main){
 for(let node=syntaxTree(state).resolveInner(from,1);node;){
  if(node.name===markTypes[mark]&&node.to>=to)return node;
  if(!node.parent)break;
  node=node.parent;
 }
}

export function activeFormat(state:EditorState){
 if(codeAt(state))return 'block ';
 const {head}=state.selection.main;
 const line=prefix(state.doc.lineAt(head).text);
 const active=(Object.keys(marks) as Mark[]).filter(mark=>state.field(pending,false)===mark||enclosing(state,mark));
 return [line.level,line.kind??'',...active].join(' ');
}

function markLines(state:EditorState,mark:Mark,onlyApply:boolean){
 const {from,to}=state.selection.main,parts=[];
 for(let n=state.doc.lineAt(from).number;n<=state.doc.lineAt(to-1).number;n++){
  const line=state.doc.line(n),{indent,count}=prefix(line.text);
  const start=Math.max(from,line.from+indent+count),end=Math.min(to,line.to);
  if(start>=end)continue;
  const text=state.sliceDoc(start,end),trimmed=text.trim();
  if(!trimmed)continue;
  const a=start+text.indexOf(trimmed),b=a+trimmed.length;
  parts.push({a,b,parent:enclosing(state,mark,{from:a,to:b})});
 }
 if(!parts.length)return;
 const clear=!onlyApply&&parts.every(item=>item.parent);
 const token=marks[mark],changes=[];
 for(const {a,b,parent} of parts){
  if(clear&&parent?.firstChild&&parent.lastChild){
   changes.push({from:parent.from,to:parent.firstChild.to},{from:parent.lastChild.from,to:parent.to});
  }else if(!parent)changes.push({from:a,insert:token},{from:b,insert:token});
 }
 const set=state.changes(changes);
 return formatSpec(set,EditorSelection.single(set.mapPos(from,1),set.mapPos(to,-1)));
}

export function markEdit(state:EditorState,mark:Mark,onlyApply=false):TransactionSpec|undefined{
 const {from,to,empty}=state.selection.main;
 if(state.readOnly||protectedBlock(state,from,to))return;
 if(state.doc.lineAt(from).number!==state.doc.lineAt(to).number)return markLines(state,mark,onlyApply);
 const token=marks[mark],parent=enclosing(state,mark);
 if(parent?.firstChild&&parent.lastChild){
  const left=parent.firstChild.to,right=parent.lastChild.from;
  if(empty&&from===right)return {selection:EditorSelection.cursor(parent.to)};
  const changes=state.changes([{from:parent.from,to:left},{from:right,to:parent.to}]);
  return formatSpec(changes,EditorSelection.single(changes.mapPos(from),changes.mapPos(to)));
 }
 if(empty)return {effects:pendingStyle.of(state.field(pending,false)===mark?null:mark)};
 const line=state.doc.lineAt(from),{indent,count}=prefix(line.text);
 const body=count?Math.max(from,line.from+indent+count):from;
 if(body>=to)return;
 const text=state.sliceDoc(body,to),trimmed=text.trim();
 if(!trimmed)return;
 const start=body+text.indexOf(trimmed),end=start+trimmed.length;
 return formatSpec([{from:start,insert:token},{from:end,insert:token}],EditorSelection.single(start+token.length,end+token.length));
}

export function insertGrid(state:EditorState):TransactionSpec|undefined{
 const {head}=state.selection.main;
 const line=state.doc.lineAt(head);
 if(state.readOnly||protectedBlock(state,head,head))return;
 const blank=!line.text.trim(),at=blank?line.from:line.to;
 const before=blank?(line.number>1&&state.doc.line(line.number-1).text.trim()?'\n':''):'\n\n';
 const insert=before+newTable()+'\n\n';
 return formatSpec({from:at,to:line.to,insert},EditorSelection.single(at+insert.length));
}

export function applyDocumentEdit(view:EditorView,spec:TransactionSpec|undefined){
 if(!spec)return false;
 view.dispatch(spec);view.focus();
 return true;
}

export function addTable(view:EditorView){
 const spec=insertGrid(view.state);
 if(!spec)return false;
 const before=view.state.doc;
 applyDocumentEdit(view,spec);
 if(view.state.doc===before)return false;
 const start=view.state.selection.main.head-newTable().length-2;
 const widget=Array.from(view.contentDOM.querySelectorAll<HTMLElement>('.note-grid')).find(dom=>view.posAtDOM(dom)===start);
 const first=widget?.querySelector('textarea');
 if(first){first.focus();first.select();}
 return true;
}

export const documentCommands=[
 pending,
 EditorState.transactionFilter.of(tr=>{
  const mark=tr.startState.field(pending,false);
  if(!mark||!tr.isUserEvent('input.type')||tr.isUserEvent('input.type.table')||!tr.docChanged||!tr.startState.selection.main.empty)return tr;
  const anchor=tr.startState.selection.main.head;
  let insertion='';
  tr.changes.iterChanges((a,b,_x,_y,text)=>{if(a===anchor&&b===anchor)insertion=text.toString();});
  if(!insertion.trim()||insertion.includes('\n'))return tr;
  const token=marks[mark];
  return formatSpec({from:anchor,insert:token+insertion+token},EditorSelection.single(anchor+token.length+insertion.length));
 }),
 Prec.highest(keymap.of([
  {key:'Mod-Alt-c',run:view=>applyDocumentEdit(view,codeBlockEdit(view.state))},
  ...(['bold','italic','strike','code'] as Mark[]).map((mark,i)=>({key:['Mod-b','Mod-i','Mod-Shift-x','Mod-e'][i],run:(view:EditorView)=>applyDocumentEdit(view,markEdit(view.state,mark))})),
  ...blocks.map((_,level)=>({key:'Mod-Alt-'+level,run:(view:EditorView)=>applyDocumentEdit(view,blockEdit(view.state,level))})),
  {key:'Mod-Shift-7',run:view=>applyDocumentEdit(view,blockEdit(view.state,'number'))},
  {key:'Mod-Shift-8',run:view=>applyDocumentEdit(view,blockEdit(view.state,'bullet'))},
 ])),
];
export function historyEdit(view:EditorView,forward:boolean){
 (forward?redo:undo)(view);view.focus();
}
