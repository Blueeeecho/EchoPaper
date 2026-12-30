import type {RefObject} from 'react';
import {Bold,Code,Italic,List,ListChecks,ListOrdered,PaintRoller,Quote,Redo2,SquareCode,Strikethrough,Table2,Undo2,type LucideIcon} from 'lucide-react';
import type {EditorView} from '@codemirror/view';
import {addTable,applyDocumentEdit,blockEdit,blocks,historyEdit,markEdit,type ListKind,type Mark} from './documentCommands';
import {formatGridField} from './MarkdownGridWidget';
import {codeBlockEdit} from './codeBlocks';
import {startBrush,type Brush} from './formatPainter';

const inline:[Mark,string,LucideIcon][]=[['bold','加粗',Bold],['italic','斜体',Italic],['strike','删除线',Strikethrough],['code','行内代码',Code]];
const lists:[ListKind,string,LucideIcon][]=[['bullet','项目列表',List],['number','编号列表',ListOrdered],['task','待办列表',ListChecks],['quote','引用',Quote]];
export default function DocumentToolbar({editor,format,disabled,notify,cell,painter}:{editor:RefObject<EditorView|null>;format:string;disabled:boolean;notify:(message:string)=>void;cell:HTMLTextAreaElement|null;painter:Brush|null}){
 const [level,kind,...active]=format.split(' ');
 const inCode=level==='block'&&!cell;
 const run=(command:(view:EditorView)=>boolean)=>{
  const view=editor.current;
  if(disabled||!view)return;
  if(!command(view))notify(cell?'请先输入或选择单元格中的文字。':'请将光标放在正文中，或选择同一段内的文字。');
  else notify('');
 };
 const pressed=(name:string)=>cell?cell.dataset.style===name:kind===name||active.includes(name);
 return <div className="note-format-bar" role="group" aria-label="文档格式" onMouseDown={e=>{if((e.target as Element).closest('button'))e.preventDefault();}}>
  <select aria-label="段落样式" title="段落样式" value={cell?'cell':level} disabled={disabled||!!cell} onChange={e=>{const v=e.target.value;run(view=>applyDocumentEdit(view,v==='block'?codeBlockEdit(view.state):blockEdit(view.state,Number(v))));}}>
   {cell&&<option value="cell">单元格</option>}
   {blocks.map((label,i)=><option key={label} value={i} disabled={inCode&&i>0}>{label}</option>)}
   <option value="block">代码块</option>
  </select>
  <span/>
  {inline.map(([mark,label,Icon])=><button key={mark} type="button" title={label} aria-label={label} aria-pressed={pressed(mark)} disabled={disabled||inCode}
   onClick={()=>run(view=>cell?formatGridField(cell,mark):applyDocumentEdit(view,markEdit(view.state,mark)))}><Icon size={15}/></button>)}
  <span/>
  {lists.map(([list,label,Icon])=><button key={list} type="button" title={label} aria-label={label} aria-pressed={pressed(list)} disabled={disabled||!!cell||inCode}
   onClick={()=>run(view=>applyDocumentEdit(view,blockEdit(view.state,list)))}><Icon size={16}/></button>)}
  <span/>
  <button type="button" title={inCode?'转为正文':'将所在段或选中行设为代码块（⌘ / Ctrl + Alt + C）'} aria-label="代码块" aria-pressed={inCode} disabled={disabled||!!cell} onClick={()=>run(view=>applyDocumentEdit(view,codeBlockEdit(view.state)))}><SquareCode size={15}/><span>代码块</span></button>
  <button type="button" title="插入表格" aria-label="插入表格" disabled={disabled||!!cell||inCode} onClick={()=>run(addTable)}><Table2 size={15}/><span>表格</span></button>
  <button type="button" aria-label="格式刷" title="复制光标处或选区的格式，单击刷一次，双击连续刷，Esc 取消" aria-pressed={!!painter}
   disabled={disabled||!!cell} onClick={e=>run(view=>startBrush(view,e.detail===2))}><PaintRoller size={15}/><span>格式刷</span></button>
  <span/>
  <button type="button" title="撤销" aria-label="撤销" disabled={disabled} onClick={()=>{if(editor.current)historyEdit(editor.current,false);}}><Undo2 size={15}/></button>
  <button type="button" title="重做" aria-label="重做" disabled={disabled} onClick={()=>{if(editor.current)historyEdit(editor.current,true);}}><Redo2 size={15}/></button>
  {painter&&<small role="status">{painter.repeat?'连续刷':'格式刷'} · {painter.sample.label}　选中目标文字，Esc 取消</small>}
 </div>;
}
