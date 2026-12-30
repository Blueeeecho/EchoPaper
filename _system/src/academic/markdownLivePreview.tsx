import {tableHistory} from './tableHistory';
import {addParagraphButtons,tableGapClicks} from './tableParagraph';
import {useLayoutEffect} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {EditorSelection,StateField,EditorState,findClusterBreak,type Range} from '@codemirror/state';
import {syntaxTree} from '@codemirror/language';
import {Decoration,EditorView,WidgetType,type DecorationSet} from '@codemirror/view';
import katex from 'katex';
import AiMarkdown from '../components/AiMarkdown';
import {highlightSpans} from '../../shared/note-highlights';
import {formulaRanges} from './noteHighlight';
import {maxGridCells,parseGrid} from './markdownTable';
import {MarkdownGridWidget} from './MarkdownGridWidget';
import {codeAt,codeBlockEdit,codeBounds,codeBoundaries,editCodeKeys} from './codeBlocks';

const roots=new WeakMap<HTMLElement,Root>();
const inlineStyles:Record<string,string>={StrongEmphasis:'markdown-live-strong',Emphasis:'markdown-live-em',Strikethrough:'markdown-live-strike',InlineCode:'markdown-live-code'};

function RenderedBlock({text,view}:{text:string;view:EditorView}){
 useLayoutEffect(()=>{view.requestMeasure();},[text,view]);
 return <AiMarkdown text={text}/>;
}

function renderFastDom(dom:HTMLElement,text:string,block:boolean):boolean{
 const trim=text.trim();
 if(block&&trim.startsWith('$$')&&trim.endsWith('$$')&&trim.length>=4){
  const body=trim.slice(2,-2).trim();
  try{dom.innerHTML=katex.renderToString(body,{displayMode:true,throwOnError:false,output:'html'});return true;}catch{return false;}
 }
 if(!block&&trim.startsWith('$')&&trim.endsWith('$')&&!trim.startsWith('$$')&&trim.length>=3){
  const body=trim.slice(1,-1).trim();
  try{dom.innerHTML=katex.renderToString(body,{displayMode:false,throwOnError:false,output:'html'});return true;}catch{return false;}
 }
 if(!block){
  const link=trim.match(/^\[([^\][\n*$!`\\]+)\]\(([^)\s]+)\)$/);
  if(link&&/^(?:https?:\/\/|\/|#)/i.test(link[2])){
   const a=document.createElement('a');
   a.href=link[2];a.target='_blank';a.rel='noopener noreferrer';a.textContent=link[1];
   dom.append(a);return true;
  }
 }
 return false;
}

class MarkdownWidget extends WidgetType{
 constructor(readonly text:string,readonly from:number,readonly block:boolean,readonly table=false){super();}
 // Ignore `from` so typing above a widget reuses its DOM node instead of remounting React/KaTeX on every keystroke.
 eq(other:MarkdownWidget){return this.text===other.text&&this.block===other.block&&this.table===other.table;}
 toDOM(view:EditorView){
  const dom=document.createElement(this.block?'div':'span');
  dom.className=`markdown-live-widget research-note-markdown ${this.block?'block':'inline'}`;
  dom.title='在工具栏切换到“源码”可编辑此内容';
  dom.addEventListener('mousedown',event=>{
   if((event.target as Element).closest('a,button'))return;
   event.preventDefault();
   const pos=view.posAtDOM(dom);
   view.dispatch({selection:EditorSelection.cursor(pos),scrollIntoView:true});
   view.focus();
  });
  let host=dom;
  if(this.table){
   addParagraphButtons(view,dom,dom,()=>this.text);
   host=document.createElement('div');dom.append(host);
  }
  if(!renderFastDom(host,this.text,this.block)){
   const root=createRoot(host);roots.set(dom,root);
   root.render(<RenderedBlock text={this.text} view={view}/>);
  }
  return dom;
 }
 destroy(dom:HTMLElement){const root=roots.get(dom);roots.delete(dom);if(root)queueMicrotask(()=>root.unmount());}
}

class BulletWidget extends WidgetType{
 constructor(readonly label:string){super();}
 eq(other:BulletWidget){return this.label===other.label;}
 toDOM(){const dom=document.createElement('span');dom.className='markdown-live-bullet';dom.textContent=this.label;return dom;}
}

class TaskWidget extends WidgetType{
 constructor(readonly checked:boolean,readonly locked:boolean){super();}
 eq(other:TaskWidget){return other.checked===this.checked&&other.locked===this.locked;}
 toDOM(view:EditorView){
  const box=document.createElement('input');
  box.type='checkbox';box.className='markdown-task';box.checked=this.checked;box.disabled=this.locked;
  box.setAttribute('aria-label',this.checked?'标为未完成':'标为已完成');
  box.onchange=()=>{
   const from=view.posAtDOM(box);
   if(view.state.readOnly||!/^\[[ xX]\]$/.test(view.state.sliceDoc(from,from+3))){box.checked=this.checked;return;}
   view.dispatch({changes:{from:from+1,to:from+2,insert:box.checked?'x':' '},userEvent:'input.task'});
  };
  return box;
 }
}

/** Decorations change presentation only. Markdown remains the exact persisted document. */
const replace=(options:Parameters<typeof Decoration.replace>[0])=>Decoration.replace({...options,atomic:true});
export function markdownDecorations(state:EditorState):DecorationSet{
 let tableSlot=0;
 const ranges:Range<Decoration>[]=[];
 const protectedRanges:{from:number;to:number}[]=[];
 const protectedAt=(from:number,to:number)=>protectedRanges.some(range=>from<range.to&&to>range.from);
 const hide=(from:number,to:number,pair?:DelimiterPair)=>{if(from<to)ranges.push(replace({pair}).range(from,to));};
 syntaxTree(state).iterate({enter(node){
  const name=node.name;
  if(name==='FencedCode'||name==='CodeBlock'){
   protectedRanges.push({from:node.from,to:node.to});
   const block=codeBounds(state,node.node);
   const {first,last,start,end}=block;
   // Only replace the delimiters. Every character of the prompt remains native editor text.
   const hideFence=block.top&&block.closed;
   if(hideFence){
    hide(first.from,start);
    hide(end,last.to);
   }
   const count=hideFence?Math.max(1,last.number-first.number-1):last.number-first.number+1;
   for(let i=0;i<count;i++){
    const line=state.doc.line(first.number+i+(i&&hideFence?1:0));
    const cls='markdown-live-code-line'+(!i?' code-first':'')+(i===count-1?' code-last':'');
    ranges.push(Decoration.line({class:cls}).range(line.from));
   }
   return false;
  }
  if(['Table','HorizontalRule','SetextHeading1','SetextHeading2'].includes(name)){
   protectedRanges.push({from:node.from,to:node.to});
   const text=state.sliceDoc(node.from,node.to);
   const grid=name==='Table'&&node.node.parent?.name==='Document'?parseGrid(text):undefined;
   const widget=grid&&grid.width*grid.rows.length<=maxGridCells?new MarkdownGridWidget(text,grid,state.readOnly,tableSlot++):new MarkdownWidget(text,node.from,true,name==='Table'&&node.node.parent?.name==='Document');
   ranges.push(replace({widget,block:true}).range(node.from,node.to));
   return false;
  }
  if(name==='Link'||name==='Image'){
   protectedRanges.push({from:node.from,to:node.to});
   ranges.push(replace({widget:new MarkdownWidget(state.sliceDoc(node.from,node.to),node.from,false)}).range(node.from,node.to));
   return false;
  }
  if(/^ATXHeading[1-6]$/.test(name)){
   const line=state.doc.lineAt(node.from),level=Number(name.slice(-1));
   const empty=/^[#＃]{1,6}\s*$/.test(line.text.trim());
   ranges.push(Decoration.line({class:`markdown-live-heading h${level}`,attributes:empty?{'data-heading-hint':'一二三四五六'[level-1]+'级标题'}:{}}).range(line.from));
  }
  if(name==='HeaderMark'){
   const line=state.doc.lineAt(node.from);
   const opening=node.from===node.node.parent?.from;
   const before=opening?0:line.text.slice(0,node.from-line.from).match(/[ \t]+$/)?.[0].length??0;
   const after=opening?line.text.slice(node.to-line.from).match(/^[ \t\u3000]+/)?.[0].length??0:0;
   const from=node.from-before,to=node.to+after;
   hide(from,to);
  }
  if(inlineStyles[name])ranges.push(Decoration.mark({class:inlineStyles[name]}).range(node.from,node.to));
  if(name==='InlineCode')protectedRanges.push({from:node.from,to:node.to});
  if(['EmphasisMark','StrikethroughMark','CodeMark','LinkMark'].includes(name)){
   const parent=node.node.parent,opening=parent?.firstChild,closing=parent?.lastChild;
   hide(node.from,node.to,opening&&closing&&opening.name===name&&closing.name===name?
    {from:opening.from,open:opening.to,close:closing.from,to:closing.to}:undefined);
  }
  if(name==='ListMark'&&/^[-+*]$/.test(state.sliceDoc(node.from,node.to))){
   if(node.node.nextSibling?.name==='Task')hide(node.from,node.node.nextSibling.from);
   else ranges.push(replace({widget:new BulletWidget('•')}).range(node.from,node.to));
  }
  if(name==='TaskMarker')ranges.push(replace({widget:new TaskWidget(state.sliceDoc(node.from,node.to).toLowerCase()==='[x]',state.readOnly)}).range(node.from,node.to));
  if(name==='QuoteMark'){
   ranges.push(Decoration.line({class:'markdown-live-quote'}).range(state.doc.lineAt(node.from).from));
   hide(node.from,Math.min(node.to+1,state.doc.lineAt(node.from).to));
  }
 }});
 const text=state.doc.toString();
 if(text.includes('$')){
  // Formula widgets share the existing safe Markdown/KaTeX renderer.
  for(const match of text.matchAll(/^\$\$[^\S\n]*\n[\s\S]*?\n\$\$[^\S\n]*$|^\$\$[^\n]+\$\$[^\S\n]*$/gm)){
   const from=match.index,to=from+match[0].length;
   if(protectedAt(from,to))continue;
   protectedRanges.push({from,to});
   ranges.push(replace({widget:new MarkdownWidget(match[0],from,true),block:true}).range(from,to));
  }
  for(const match of text.matchAll(/(?<![\\$])\$(?!\$)([^\n$]+?)(?<!\\)\$(?!\$)/g)){
   const from=match.index,to=from+match[0].length;
   if(!protectedAt(from,to))ranges.push(replace({widget:new MarkdownWidget(match[0],from,false)}).range(from,to));
  }
 }
 if(text.includes('==')){
  const excluded=[...protectedRanges,...formulaRanges(text)].sort((a,b)=>a.from-b.from);
  let offset=0;
  for(const block of [...excluded,{from:text.length,to:text.length}]){
   if(block.from>offset)for(const span of highlightSpans(text.slice(offset,block.from))){
    const from=offset+span.from,end=offset+span.end;
    ranges.push(Decoration.mark({class:'markdown-live-highlight',attributes:{'data-ink':span.color}}).range(from+2,end));
    const pair={from,open:from+2,close:end,to:offset+span.to};
    hide(from,pair.open,pair);
    hide(end,pair.to,pair);
   }
   offset=Math.max(offset,block.to);
  }
 }
 return Decoration.set(ranges,true);
}

// A selection, blur, toolbar click or save must never change the layout.
export const liveMarkdown=StateField.define<DecorationSet>({
 create:markdownDecorations,
 update:(value,tr)=>tr.docChanged||tr.startState.readOnly!==tr.state.readOnly||syntaxTree(tr.startState)!==syntaxTree(tr.state)?markdownDecorations(tr.state):value,
 provide:field=>EditorView.decorations.from(field),
});

// Only hidden Markdown and widgets are atomic. Formatted text remains directly editable.
const atoms=(state:EditorState)=>state.field(liveMarkdown).update({filter:(_from,_to,d)=>d.spec.atomic===true});
export const markdownAtoms=StateField.define<DecorationSet>({
 create:atoms,
 update:(value,tr)=>tr.startState.field(liveMarkdown,false)===tr.state.field(liveMarkdown)?value:atoms(tr.state),
 provide:field=>EditorView.atomicRanges.of(view=>view.state.field(field)),
});
interface DelimiterPair {from:number;open:number;close:number;to:number}

/** Deleting at the visible edge of a mark should not leave one half of its syntax behind. */
const visibleDeletion=EditorState.transactionFilter.of(tr=>{
 if(!tr.docChanged||!tr.isUserEvent('delete')||tr.startState.selection.ranges.length!==1)return tr;
 const state=tr.startState,selection=state.selection.main,hidden=state.field(markdownAtoms);
 let from=0,to=0,count=0;
 tr.changes.iterChanges((a,b,_c,_d,inserted)=>{from=a;to=b;count+=inserted.length?2:1;});
 if(count!==1||from===to)return tr;
 const originalFrom=from,originalTo=to;
 if(selection.empty){
  const block=codeAt(state);
  if(block?.closed&&block.top&&((from<=block.start&&to===block.start)||(from===block.end&&to>=block.end+1)))
   return codeBlockEdit(state,'remove')??[];
  // A single backspace must not erase a whole table, formula or reference.
  let widget=false;
  hidden.between(from,to,(a,b,d)=>{if(a===from&&b===to&&(d.spec.widget instanceof MarkdownWidget||d.spec.widget instanceof MarkdownGridWidget))widget=true;});
  if(widget)return {selection:EditorSelection.single(from,to),userEvent:'select'};
  const backward=selection.head===to;
  let pos=selection.head;
  for(;;){
   let next=pos;
   hidden.between(pos,pos,(a,b,d)=>{
    if(d.spec.pair&&(backward?b===pos:a===pos))next=backward?a:b;
   });
   if(next===pos)break;
   pos=next;
  }
  if(pos!==selection.head){
   const line=state.doc.lineAt(pos),other=line.from+findClusterBreak(line.text,pos-line.from,!backward);
   if(other===pos)return [];
   from=Math.min(pos,other);to=Math.max(pos,other);
  }
 }
 // Last visible character removed, including nested emphasis or a colored marker.
 let changed=true;
 while(changed){
  changed=false;
  const expand=(_a:number,_b:number,d:Decoration)=>{
   const pair:DelimiterPair|undefined=d.spec.pair;
   if(!pair||from>pair.open||to<pair.close||from<=pair.from&&to>=pair.to)return;
   from=Math.min(from,pair.from);to=Math.max(to,pair.to);changed=true;
  };
  hidden.between(from,from,expand);hidden.between(to,to,expand);
 }
 if(from===originalFrom&&to===originalTo)return tr;
 return {changes:{from,to},selection:EditorSelection.cursor(from),userEvent:'delete',scrollIntoView:true};
});
export const liveMarkdownExtensions=[tableHistory,tableGapClicks,liveMarkdown,markdownAtoms,visibleDeletion,codeBoundaries,editCodeKeys];
