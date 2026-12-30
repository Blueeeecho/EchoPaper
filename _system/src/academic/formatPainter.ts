import {EditorSelection,EditorState,Prec,StateEffect,StateField,type TransactionSpec} from '@codemirror/state';
import {isolateHistory} from '@codemirror/commands';
import {EditorView,keymap} from '@codemirror/view';
import {codeAt,codeBlockEdit} from './codeBlocks';
import {activeFormat,applyDocumentEdit,blockEdit,blocks,markEdit,type ListKind,type Mark} from './documentCommands';
import {highlightEdit,selectedInk} from './noteHighlight';
import {highlightColors,type HighlightColor} from '../../shared/note-highlights';

type Sample={label:string;code?:boolean;language?:string;paragraph?:number|ListKind;marks:Mark[];ink?:HighlightColor};
export type Brush={sample:Sample;repeat:boolean};
const setBrush=StateEffect.define<Brush|null>();
export const brush=StateField.define<Brush|null>({
 create:()=>null,
 update(current,tr){
  for(const effect of tr.effects)if(effect.is(setBrush))return effect.value;
  return tr.docChanged||tr.state.readOnly?null:current;
 },
 provide:field=>EditorView.editorAttributes.from(field,value=>value?{class:'note-painting'}:{class:''}),
});

const names={bold:'加粗',italic:'斜体',strike:'删除线',code:'行内代码',quote:'引用',bullet:'项目列表',number:'编号列表',task:'待办列表'};

/** No source text or source positions are stored in the brush. */
export function sampleFormat(state:EditorState):Sample|undefined{
 if(state.readOnly)return;
 const code=codeAt(state);
 if(code)return {label:'代码块',code:true,language:code.language,marks:[]};
 const [level,kind,...active]=activeFormat(state).split(' ');
 const marks=active as Mark[],ink=selectedInk(state);
 const paragraph=kind?kind as ListKind:Number(level)||(!marks.length&&!ink?0:undefined);
 const labels=marks.map(m=>names[m]);
 if(ink)labels.push(highlightColors[ink]+'色高亮');
 if(paragraph!==undefined)labels.unshift(typeof paragraph==='number'?blocks[paragraph]:names[paragraph]);
 return {label:labels.join('、'),paragraph,marks,ink};
}

export function paintFormat(state:EditorState,sample:Sample):TransactionSpec|undefined{
 if(state.readOnly||state.selection.ranges.length!==1)return;
 if(sample.code)return codeBlockEdit(state,'set',sample.language);
 if(sample.paragraph===undefined&&state.selection.main.empty)return;
 if(codeAt(state)&&sample.paragraph!==0)return;
 let current=state,changes=state.changes([]);
 const apply=(spec?:TransactionSpec)=>{
  if(!spec)return false;
  const tr=current.update(spec);
  if(spec.changes&&!tr.docChanged&&!tr.selection)return false;
  changes=changes.compose(tr.changes);current=tr.state;
  return true;
 };
 if(sample.paragraph!==undefined){
  const sameList=typeof sample.paragraph==='string'&&activeFormat(current).split(' ')[1]===sample.paragraph;
  if(!sameList&&!apply(blockEdit(current,sample.paragraph)))return;
 }
 if(!current.selection.main.empty){
  for(const mark of sample.marks){
   if(!activeFormat(current).split(' ').includes(mark)&&!apply(markEdit(current,mark,true)))return;
  }
  if(sample.ink&&!apply(highlightEdit(current,sample.ink)))return;
 }
 return {changes,selection:current.selection,annotations:isolateHistory.of('full'),userEvent:'input.paint',scrollIntoView:true};
}

function cancel(view:EditorView){
 if(!view.state.field(brush,false))return false;
 view.dispatch({effects:setBrush.of(null)});return true;
}

export function startBrush(view:EditorView,repeat=false){
 if(view.state.readOnly)return false;
 const previous=view.state.field(brush);
 if(previous&&!repeat)return cancel(view);
 const sample=previous?.sample??sampleFormat(view.state);
 if(!sample)return false;
 view.dispatch({effects:setBrush.of({sample,repeat}),selection:EditorSelection.cursor(view.state.selection.main.from)});
 view.focus();return true;
}

function applyBrush(view:EditorView){
 const value=view.state.field(brush,false);
 if(!value)return false;
 const spec=paintFormat(view.state,value.sample);
 if(!spec)return false;
 view.dispatch({...spec,effects:setBrush.of(value.repeat?value:null)});
 view.focus();return true;
}

function finishSelection(view:EditorView){
 const value=view.state.field(brush,false);
 if(!value)return;
 // Wait for CodeMirror to commit its pointer or keyboard selection.
 requestAnimationFrame(()=>{
  if(view.dom.isConnected&&view.hasFocus&&view.state.field(brush,false)===value)applyBrush(view);
 });
}

export const painterExtensions=[
 brush,
 Prec.highest(keymap.of([
  {key:'Escape',run:cancel},
  {key:'Mod-Alt-p',run:view=>startBrush(view)},
  {key:'Enter',run:view=>!view.state.selection.main.empty&&applyBrush(view)},
 ])),
 EditorView.domEventHandlers({
  mouseup(event,view){if(event.button===0&&view.contentDOM.contains(event.target as Node))finishSelection(view);},
  keyup(event,view){if(event.key==='Shift'&&!view.state.selection.main.empty)finishSelection(view);},
 }),
];

export function selectionActions(view:EditorView,dom:HTMLElement){
 const code=codeAt(view.state);
 const button=(label:string,name:string,run:()=>void)=>{
  const b=document.createElement('button');
  b.type='button';b.textContent=label;b.className='note-ink-clear';b.title=name;b.setAttribute('aria-label',name);b.onclick=run;
  dom.append(b);
 };
 button(code?'转正文':'代码块',code?'选区转为正文':'选区设为代码块',()=>applyDocumentEdit(view,codeBlockEdit(view.state)));
 button('格式刷','复制选区格式',()=>startBrush(view));
 return !code;
}
