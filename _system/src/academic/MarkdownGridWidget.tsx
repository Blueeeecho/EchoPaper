import {GridPicker,columnLabel,type Axis,type GridSelection} from './gridSelection';
import {reorderedLayout,tableChange,tableLayoutChange} from './tableHistory';
import {attachTableSizing} from './tableSizing';
import {addParagraphButtons,enterTableParagraph} from './tableParagraph';
import {isolateHistory,redo,undo} from '@codemirror/commands';
import {EditorState} from '@codemirror/state';
import {EditorView,WidgetType} from '@codemirror/view';
import {createRoot,type Root} from 'react-dom/client';
import AiMarkdown from '../components/AiMarkdown';
import {cellText,changeGrid,editableCell,maxGridCells,alignGridColumns,deleteGridAxes,fillGrid,gridTSV,parseGrid,pasteGridSelection,pasteVisibleGrid,wrapCell,writeCell,type GridAction,type MarkdownGrid} from './markdownTable';
import {markEdit,type Mark} from './documentCommands';
import {researchMarkdownLanguage} from './researchMarkdownLanguage';

const sheets=new WeakMap<HTMLElement,GridView>();
export function formatGridField(field:HTMLTextAreaElement,mark:Mark){
 const dom=field.closest<HTMLElement>('.note-grid');
 return !!dom&&!!sheets.get(dom)?.format(field,mark);
}
const controls:[GridAction,string][]=[['addRow','＋ 行'],['addColumn','＋ 列'],['deleteRow','删行'],['deleteColumn','删列'],['left','左对齐'],['center','居中'],['right','右对齐']];
const alignment=(rule='')=>rule.endsWith(':')?rule.startsWith(':')?'center':'right':'left';
const address=(r:number,c:number)=>(r===0?'表头':'第 '+r+' 行')+'第 '+(c+1)+' 列';

class GridView {
 private r=0;
 private c=0;
 private fields:HTMLTextAreaElement[][]=[];
 private previews=new Map<HTMLTextAreaElement,Root>();
 private buttons=new Map<GridAction,HTMLButtonElement>();
 private table=document.createElement('table');
 private message=document.createElement('span');
 private writing=false;
 private sizing?:ReturnType<typeof attachTableSizing>;
 constructor(readonly dom:HTMLElement,private view:EditorView,private grid:MarkdownGrid,private locked:boolean,readonly slot:number){
  dom.className='markdown-live-widget block note-grid';
  const bar=document.createElement('div');
  bar.className='note-grid-tools';bar.setAttribute('role','group');bar.setAttribute('aria-label','表格操作');
  for(const [action,label] of controls){
   const button=document.createElement('button');
   button.type='button';button.textContent=label;
   button.title=({addRow:'在下方插入行',addColumn:'在右侧插入列',deleteRow:'删除当前行',deleteColumn:'删除当前列',left:'当前列左对齐',center:'当前列居中',right:'当前列右对齐'})[action];
   button.setAttribute('aria-label',button.title);
   button.onmousedown=event=>event.preventDefault();
   button.onclick=()=>this.structure(action);
   this.buttons.set(action,button);bar.append(button);
  }
  this.createTools(bar);
  this.message.setAttribute('role','status');bar.append(this.message);
  addParagraphButtons(view,dom,bar,()=>this.grid.text);
  const scroll=document.createElement('div');scroll.className='note-grid-scroll';
  this.table.setAttribute('aria-label','笔记表格');scroll.append(this.table);dom.append(bar,scroll,this.summary);
  document.addEventListener('pointerdown',this.outside,true);
  this.paint(true);
 }
 private picker?:GridPicker;
 private hiddenMenu=document.createElement('select');
 private showAll=document.createElement('button');
 private hideRow=document.createElement('button');
 private hideColumn=document.createElement('button');
 private summary=document.createElement('div');
 private count=document.createElement('span');
 private fillValue=document.createElement('input');
 private applyFill=document.createElement('button');
 private outside=(event:PointerEvent)=>{
  const target=event.target;
  if(target instanceof Element&&!this.dom.contains(target)&&!target.closest('.note-format-bar'))this.picker?.clear();
 };
 private createTools(bar:HTMLElement){
  const control=(button:HTMLButtonElement,label:string,action:()=>void)=>{
   button.type='button';button.textContent=label;
   button.onmousedown=event=>event.preventDefault();
   button.onclick=action;
   return button;
  };
  this.hiddenMenu.setAttribute('aria-label','恢复隐藏的行或列');
  this.hiddenMenu.onchange=()=>{
   const [axis,index]=this.hiddenMenu.value.split(':');
   if(axis==='rows'||axis==='columns')this.sizing?.show(axis,[Number(index)]);
   this.refreshHidden();
  };
  control(this.hideRow,'隐藏行',()=>this.hide('rows'));
  control(this.hideColumn,'隐藏列',()=>this.hide('columns'));
  control(this.showAll,'全部显示',()=>{
   this.sizing?.show('columns');this.sizing?.show('rows');this.refreshHidden();
  });
  this.showAll.title='显示本表全部隐藏行和列';
  bar.append(this.hideRow,this.hideColumn,this.hiddenMenu,this.showAll);
  this.summary.className='note-grid-selection';
  this.summary.hidden=true;
  this.count.setAttribute('role','status');
  this.applyFill.disabled=true;
  this.fillValue.oninput=()=>{this.applyFill.disabled=!this.fillValue.value;};
  this.fillValue.type='text';this.fillValue.placeholder='批量填充值';
  this.fillValue.setAttribute('aria-label','批量填充值');
  this.fillValue.onkeydown=event=>{
   event.stopPropagation();
   if(event.isComposing)return;
   if(event.key==='Enter'){event.preventDefault();if(this.fillValue.value)this.fill(this.fillValue.value);}
   if(event.key==='Escape'){event.preventDefault();this.picker?.clear();this.move(this.r,this.c);}
  };
  this.summary.append(this.count,this.fillValue,
   control(this.applyFill,'填充',()=>this.fill(this.fillValue.value)),
   control(document.createElement('button'),'清空内容',()=>this.fill('')),
   control(document.createElement('button'),'取消选择',()=>{this.picker?.clear();this.move(this.r,this.c);}));
 }
 private get visible(){
  const hidden=this.sizing?.hidden;
  return {width:this.grid.width,rows:this.grid.rows.map((_,i)=>i).filter(i=>!hidden?.rows.has(i)),
   columns:Array.from({length:this.grid.width},(_,i)=>i).filter(i=>!hidden?.columns.has(i))};
 }
 private targets(axis:Axis){
  const selection=this.picker?.selected;
  if(axis==='rows')return selection?.mode==='columns'?[]:(selection?.rows??[this.r]).filter(r=>r!==0);
  return selection?.mode==='rows'?[]:selection?.columns??[this.c];
 }
 private refreshHidden(){
  const hidden=this.sizing?.hidden;
  const rows=[...hidden?.rows??[]].sort((a,b)=>a-b),columns=[...hidden?.columns??[]].sort((a,b)=>a-b);
  this.hiddenMenu.hidden=this.showAll.hidden=!rows.length&&!columns.length;
  this.hiddenMenu.replaceChildren(new Option(`已隐藏 ${rows.length} 行 ${columns.length} 列`,''));
  for(const r of rows)this.hiddenMenu.add(new Option(`显示第 ${r} 行`,`rows:${r}`));
  for(const c of columns)this.hiddenMenu.add(new Option(`显示 ${columnLabel(c)} 列`,`columns:${c}`));
  this.hiddenMenu.options[0].disabled=true;
  this.hiddenMenu.selectedIndex=0;
  this.actions();
 }
 private hide(axis:Axis){
  if(this.locked||!this.sizing)return;
  const indexes=this.targets(axis);
  if(!indexes.length||(axis==='columns'&&indexes.length>=this.visible.columns.length))return;
  this.picker?.clear();
  this.sizing.hide(axis,indexes);
  this.refreshHidden();
  this.move(this.r,this.c);
 }
 private picked(selection?:GridSelection){
  this.summary.hidden=this.locked||!selection;
  this.message.textContent='';
  this.applyFill.disabled=true;
  this.fillValue.value='';
  this.count.textContent=selection?`已选 ${selection.cells.size} 个单元格`:'';
  if(!selection){this.actions();return;}
  const key=selection.cells.values().next().value!;
  const r=Math.floor(key/this.grid.width),c=key%this.grid.width;
  if(!this.table.contains(document.activeElement)||!selection.cells.has(this.r*this.grid.width+this.c)){
   this.fields[r][c].focus({preventScroll:true});
  }
  this.actions();
 }
 private fill(value:string){
  const selected=this.picker?.selected;
  if(!selected||this.locked)return;
  if(value.length*selected.cells.size>Math.max(100000,this.grid.text.length)){
   this.message.textContent='超出笔记长度上限';return;
  }
  const text=fillGrid(this.grid,selected.rows,selected.columns,value,selected.cells);
  if(this.commit(text,true)){
   this.fillValue.value='';this.applyFill.disabled=true;
   this.fields[this.r]?.[this.c]?.focus({preventScroll:true});
  }
 }
 private actions(){
  const rows=this.targets('rows').length,columns=this.targets('columns').length;
  const allColumns=columns>=this.grid.width-(this.sizing?.hidden.columns.size??0);
  this.hideRow.disabled=this.locked||!rows;
  this.hideColumn.disabled=this.locked||!columns||allColumns;
  this.hideColumn.title=allColumns?'至少保留一列可见':'仅在当前浏览器隐藏所选列';
  this.hideRow.title='仅在当前浏览器隐藏所选数据行';
  for(const [action,button] of this.buttons){
   button.disabled=this.locked||action==='deleteRow'&&!rows||action==='deleteColumn'&&(!columns||allColumns);
   if(action==='deleteRow'||action==='deleteColumn'){
    const count=action==='deleteRow'?rows:columns,unit=action==='deleteRow'?'行':'列';
    const label=count>1?`删除所选 ${count} ${unit}`:'删除当前'+unit;
    button.textContent=count>1?`删 ${count} ${unit}`:'删'+unit;
    button.title=label+'（可撤销）';button.setAttribute('aria-label',label);
   }
   if(['left','center','right'].includes(action))button.setAttribute('aria-pressed',String(action===alignment(this.grid.rules[this.c])));
  }
 }
 dispose(permanent=false){
  if(permanent)document.removeEventListener('pointerdown',this.outside,true);
  this.picker?.destroy();this.picker=undefined;
  this.sizing?.destroy();this.sizing=undefined;
  const previews=[...this.previews.values()];this.previews.clear();
  if(previews.length)queueMicrotask(()=>previews.forEach(root=>root.unmount()));
 }
 private sync(field:HTMLTextAreaElement,r:number,c:number){
  const {value,token,style}=editableCell(cellText(this.grid.rows[r]?.[c]));
  if(field.value!==value)field.value=value;
  field.dataset.token=token;field.dataset.style=style;
  if(field.dataset.rendered!==value){
   this.preview(field);field.dataset.rendered=value;
  }
 }
 private preview(field:HTMLTextAreaElement){
  const text=field.value,cell=field.parentElement!;
  if(!this.previews.has(field)&&!/[\x60*$~_\[]|==/.test(text))return;
  let root=this.previews.get(field);
  if(!root){
   const host=document.createElement('div');host.className='note-grid-preview';host.setAttribute('aria-hidden','true');
   cell.append(host);root=createRoot(host);this.previews.set(field,root);
  }
  root.render(<AiMarkdown text={text} noteHighlights/>);
  cell.classList.toggle('has-format',/[\x60*$~_\[]|==/.test(text));
 }
 private makeCell(r:number,c:number,row:HTMLTableRowElement){
  const cell=document.createElement(r===0?'th':'td'),field=document.createElement('textarea');
  field.rows=1;field.spellcheck=false;field.setAttribute('aria-label',address(r,c));field.className='note-grid-field';
  cell.append(field);row.append(cell);
  cell.onpointerdown=event=>this.picker?.start(event,'cells',{r,c});
  cell.onclick=()=>{if(!this.picker?.selected&&document.activeElement!==field)field.focus();};
  field.oncopy=event=>{
   const selection=this.picker?.selected;
   if(!selection||!event.clipboardData)return;
   event.preventDefault();event.stopPropagation();
   event.clipboardData.setData('text/plain',gridTSV(this.grid,selection.rows,selection.columns,selection.cells));
  };
  field.onfocus=()=>{
   this.r=r;this.c=c;this.actions();
   // Drop any prose selection so a subsequent toolbar action cannot change the previous paragraph.
   const anchor=this.view.posAtDOM(this.dom);
   if(!this.view.state.selection.main.empty||this.view.state.selection.main.head!==anchor)
    this.view.dispatch({selection:{anchor},userEvent:'select.table'});
  };
  field.onblur=()=>{if(field.isConnected)this.sync(field,r,c);};
  field.oninput=()=>{
   this.picker?.clear();
   const value=wrapCell(field.value,field.dataset.token??'');
   if(!this.commit(writeCell(this.grid,r,c,value),false))this.sync(field,r,c);
  };
  field.onpaste=event=>{
   const value=event.clipboardData?.getData('text/plain');
   const selected=this.picker?.selected;
   if(!value||this.locked)return;
   const trimmed=value.replace(/\r?\n$/,'');
   if(!/[\t\r\n]/.test(trimmed)){
    if(selected){event.preventDefault();this.fill(trimmed);}
    return;
   }
   event.preventDefault();
   if(selected&&selected.cells.size>1){
    const replacement=pasteGridSelection(this.grid,selected,value);
    if(replacement===undefined){this.message.textContent='粘贴范围与选区不符，请选择一个起点或相同大小的区域';return;}
    this.commit(replacement,true);return;
   }
   const startRow=selected?.rows[0]??r,startCol=selected?.columns[0]??c;
   const hidden=this.sizing?.hidden;
   const text=pasteVisibleGrid(this.grid,startRow,startCol,value,hidden?.rows??new Set(),hidden?.columns??new Set());
   if(text===undefined){this.message.textContent='粘贴范围太大，请分批粘贴';return;}
   if(this.commit(text,true)){this.picker?.clear();this.move(startRow,startCol);}
  };
  field.onkeydown=e=>{
   if(e.isComposing||e.keyCode===229)return;
   const mod=e.metaKey||e.ctrlKey;
   if(mod&&e.key.toLowerCase()==='s')return;
   e.stopPropagation();
   const mark=mod&&!e.altKey&&({b:'bold',i:'italic',e:'code',...(e.shiftKey?{x:'strike'}:{})} as Record<string,Mark>)[e.key.toLowerCase()];
   if(mark){e.preventDefault();this.format(field,mark);return;}
   if(this.picker?.selected){
    if(e.key==='Escape'){e.preventDefault();this.picker.clear();return;}
    if(e.shiftKey&&e.key.startsWith('Arrow')&&this.picker.extend(e.key)){e.preventDefault();return;}
    if(!mod&&(e.key==='Delete'||e.key==='Backspace')){e.preventDefault();this.fill('');return;}
    if(!this.locked&&!mod&&!e.altKey&&e.key.length===1){
     e.preventDefault();this.fillValue.value=e.key;this.applyFill.disabled=false;this.fillValue.focus();return;
    }
    if(!mod)this.picker.clear();
   }
   if(mod&&['z','y'].includes(e.key.toLowerCase())){
    e.preventDefault();this.picker?.clear();(e.shiftKey||e.key.toLowerCase()==='y'?redo:undo)(this.view);this.move(r,c);return;
   }
   if(!mod&&!e.altKey&&!e.shiftKey&&field.selectionStart===field.selectionEnd){
    if(e.key==='ArrowUp'&&r===0&&field.selectionStart===0){e.preventDefault();this.leave(false);return;}
    if(e.key==='ArrowDown'&&r===this.visible.rows.at(-1)&&field.selectionEnd===field.value.length){e.preventDefault();this.leave(true);return;}
   }
   if(e.key==='Escape'){e.preventDefault();this.leave(true);return;}
   if(e.key!=='Tab'&&e.key!=='Enter')return;
   e.preventDefault();
   if(mod){this.leave(!e.shiftKey);return;}
   const delta=e.shiftKey?-1:1;
   const {rows,columns}=this.visible;
   const next=rows.indexOf(r)*columns.length+columns.indexOf(c)+delta*(e.key==='Tab'?1:columns.length);
   if(next<0){this.leave(false);return;}
   if(next>=columns.length*rows.length){
    if(this.locked)this.leave(true);
    else this.structure('addRow',e.key==='Tab'?columns[0]:c);
    return;
   }
   this.move(rows[Math.floor(next/columns.length)],columns[next%columns.length]);
  };
  return field;
 }
 private formatPicked(mark:Mark){
  const selection=this.picker?.selected;
  if(!selection)return false;
  const token={bold:'**',italic:'*',strike:'~~',code:'`'}[mark];
  const values=[...selection.cells].map(key=>this.grid.rows[Math.floor(key/this.grid.width)]?.[key%this.grid.width]?.raw??'').filter(Boolean);
  if(!values.length)return false;
  const remove=values.every(raw=>editableCell(raw).token===token);
  const value=fillGrid(this.grid,selection.rows,selection.columns,raw=>{
   if(!raw)return raw;
   if(editableCell(raw).token===token)return remove?raw.slice(token.length,-token.length):raw;
   return token+raw+token;
  },selection.cells);
  return this.commit(value,true);
 }
 format(field:HTMLTextAreaElement,mark:Mark){
  if(this.picker?.selected&&!this.locked)return this.formatPicked(mark);
  if(this.locked||this.fields[this.r]?.[this.c]!==field||!field.value.trim())return false;
  const {selectionStart:from,selectionEnd:to,value}=field;
  const token=field.dataset.token??'';
  const selection={anchor:token.length+(from===to?0:from),head:token.length+(from===to?value.length:to)};
  const state=EditorState.create({doc:token+value+token,selection,extensions:[researchMarkdownLanguage]});
  const edit=markEdit(state,mark);
  if(!edit)return false;
  const next=state.update(edit).state;
  if(!this.commit(writeCell(this.grid,this.r,this.c,next.doc.toString()),true))return false;
  const offset=field.dataset.token?.length??0;
  field.focus();field.setSelectionRange(Math.max(0,next.selection.main.from-offset),Math.max(0,next.selection.main.to-offset));
  return true;
 }
 private paint(rebuild:boolean){
  if(rebuild){
   this.dispose();this.table.replaceChildren();
   const head=this.table.createTHead(),body=this.table.createTBody();
   this.fields=this.grid.rows.map((_,r)=>{
    const row=(r?body:head).insertRow();
    return Array.from({length:this.grid.width},(_,c)=>this.makeCell(r,c,row));
   });
  }
  this.dom.classList.toggle('read-only',this.locked);
  this.fields.forEach((row,r)=>row.forEach((field,c)=>{
   if(!(this.writing&&document.activeElement===field))this.sync(field,r,c);
   const align=alignment(this.grid.rules[c]);
   field.readOnly=this.locked;field.parentElement!.style.textAlign=align;
  }));
  if(rebuild){
   this.picker=new GridPicker({
    table:this.table,visible:()=>this.visible,cursor:()=>({r:this.r,c:this.c}),onChange:selection=>this.picked(selection)
   });
   const change=this.view.state.field(tableLayoutChange,false);
   const layout=change?.slot===this.slot?change.after:undefined;
   this.sizing=attachTableSizing(this.view,this.table,this.slot,this.picker.layout,layout);
   this.summary.hidden=true;
   this.fillValue.value='';this.applyFill.disabled=true;
   const {rows,columns}=this.visible;
   if(!rows.includes(this.r))this.r=rows[0];
   if(!columns.includes(this.c))this.c=columns[0];
   this.refreshHidden();
  }
  this.actions();
 }
 update(grid:MarkdownGrid,locked:boolean){
  const rebuild=grid.width!==this.grid.width||grid.rows.length!==this.grid.rows.length;
  const layout=this.view.state.field(tableLayoutChange,false);
  // Source-mode edits may change the shape without a table transaction.
  if(rebuild&&this.sizing&&layout?.slot!==this.slot){
   const old=this.grid;
   if(grid.width!==old.width){
    let c=0;
    while(c<Math.min(old.width,grid.width)&&old.rows.every((row,r)=>row[c]?.raw===grid.rows[r]?.[c]?.raw))c++;
    this.sizing.shift('columns',c,grid.width-old.width);
   }
   if(grid.rows.length!==old.rows.length){
    let r=0;
    while(r<Math.min(old.rows.length,grid.rows.length)&&old.rows[r].every((cell,c)=>cell.raw===grid.rows[r][c]?.raw))r++;
    this.sizing.shift('rows',r,grid.rows.length-old.rows.length);
   }
  }
  this.grid=grid;this.locked=locked;
  this.r=Math.min(this.r,grid.rows.length-1);this.c=Math.min(this.c,grid.width-1);
  this.paint(rebuild);
 }
 private move(r:number,c:number){
  const {rows,columns}=this.visible;
  const targetRow=rows.find(i=>i>=r)??rows[rows.length-1],targetCol=columns.find(i=>i>=c)??columns[columns.length-1];
  const field=this.fields[targetRow]?.[targetCol];
  if(field){field.focus({preventScroll:true});field.select();field.scrollIntoView({block:'nearest',inline:'nearest'});}
 }
 private leave(after:boolean){
  if(this.locked||this.view.state.readOnly){this.view.focus();return;}
  enterTableParagraph(this.view,this.dom,after?'after':'before',true);
 }
 private structure(action:GridAction,column?:number){
  if(this.locked||this.view.state.readOnly)return;
  if((this.grid.rows.length+Number(action==='addRow'))*(this.grid.width+Number(action==='addColumn'))>maxGridCells){
   this.message.textContent='表格过大，请拆分后继续';return;
  }
  if(action==='deleteRow'||action==='deleteColumn'){
   const axis=action==='deleteRow'?'rows':'columns';
   const indexes=this.targets(axis);
   if(!indexes.length||(axis==='columns'&&indexes.length>=this.visible.columns.length))return;
   const {text,order}=deleteGridAxes(this.grid,axis,indexes);
   const r=axis==='rows'?indexes[0]:this.r,c=axis==='columns'?indexes[0]:this.c;
   if(this.commit(text,true,{axis,order}))this.move(r,c);
   return;
  }
  if(action==='left'||action==='right'||action==='center'){
   const columns=this.picker?.selected?.columns??[this.c];
   const value=alignGridColumns(this.grid,columns,action);
   this.commit(value,true);
   return;
  }
  const result=changeGrid(this.grid,this.r,this.c,action);
  const axis=action==='addRow'?'rows':'columns';
  const order:(number|null)[]=Array.from({length:axis==='rows'?this.grid.rows.length:this.grid.width},(_,i)=>i);
  order.splice(axis==='rows'?result.r:result.c,0,null);
  if(this.commit(result.text,true,{axis,order}))this.move(result.r,column??result.c);
 }
 private commit(value:string,separate:boolean,shape?:{axis:Axis;order:(number|null)[]}){
  if(this.locked||this.view.state.readOnly)return false;
  const from=this.view.posAtDOM(this.dom),before=this.grid.text;
  if(this.view.state.sliceDoc(from,from+before.length)!==before){this.message.textContent='表格已更新，请重新选择';return false;}
  if(value===before)return true;
  this.message.textContent='';
  // Preserve other selections and undo granularity by replacing just the changed bytes.
  let start=0,suffix=0;
  while(start<before.length&&start<value.length&&before[start]===value[start])start++;
  while(suffix<before.length-start&&suffix<value.length-start&&before[before.length-suffix-1]===value[value.length-suffix-1])suffix++;
  const beforeLayout=this.sizing?.snapshot();
  let afterLayout=beforeLayout;
  if(beforeLayout&&shape)afterLayout=reorderedLayout(beforeLayout,shape.axis,shape.order);
  else if(beforeLayout&&separate){
   // Rectangular paste can append rows and columns in the same undo step.
   const parsed=parseGrid(value);
   if(parsed&&(parsed.width>this.grid.width||parsed.rows.length>this.grid.rows.length)){
    afterLayout={...beforeLayout,
     rows:beforeLayout.rows.concat(Array(Math.max(0,parsed.rows.length-this.grid.rows.length)).fill(0)),
     columns:beforeLayout.columns.concat(Array(Math.max(0,parsed.width-this.grid.width)).fill(0))};
   }
  }
  const effects=beforeLayout&&afterLayout&&afterLayout!==beforeLayout?
   tableChange.of({slot:this.slot,before:beforeLayout,after:afterLayout}):undefined;
  this.writing=!separate;
  try{
   this.view.dispatch({effects,changes:{from:from+start,to:from+before.length-suffix,insert:value.slice(start,value.length-suffix)},
    userEvent:separate?'input.table':'input.type.table',annotations:separate?isolateHistory.of('full'):undefined});
  }finally{this.writing=false;}
  if(this.view.state.sliceDoc(from,from+value.length)!==value){this.message.textContent='超出笔记长度上限';return false;}
  this.view.requestMeasure();
  return true;
 }
}

export class MarkdownGridWidget extends WidgetType{
 constructor(readonly text:string,readonly grid:MarkdownGrid,readonly locked:boolean,readonly slot=0){super();}
 eq(other:MarkdownGridWidget){return this.text===other.text&&this.locked===other.locked&&this.slot===other.slot;}
 toDOM(view:EditorView){
  const dom=document.createElement('div');
  sheets.set(dom,new GridView(dom,view,this.grid,this.locked,this.slot));
  return dom;
 }
 updateDOM(dom:HTMLElement){
  const sheet=sheets.get(dom);if(!sheet||sheet.slot!==this.slot)return false;
  sheet.update(this.grid,this.locked);return true;
 }
 destroy(dom:HTMLElement){sheets.get(dom)?.dispose(true);sheets.delete(dom);}
}
