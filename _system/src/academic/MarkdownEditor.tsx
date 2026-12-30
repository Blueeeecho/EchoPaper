import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,type RefObject} from 'react';
import type {HighlightColor} from '../../shared/note-highlights';
import {highlightTools,selectedInk} from './noteHighlight';
import CodeMirror from '@uiw/react-codemirror';
import {EditorState} from '@codemirror/state';
import {EditorView} from '@codemirror/view';
import {liveMarkdownExtensions,markdownAtoms} from './markdownLivePreview';
import {researchMarkdownLanguage} from './researchMarkdownLanguage';
import type {NoteTextSelection} from './NoteAssistant';
import DocumentToolbar from './DocumentToolbar';
import {activeFormat,documentCommands} from './documentCommands';
import {brush,painterExtensions,selectionActions,type Brush} from './formatPainter';
import 'katex/dist/katex.min.css';
import './markdown-editor.css';

const setup={lineNumbers:false,foldGutter:false,highlightActiveLine:false,highlightActiveLineGutter:false,highlightSelectionMatches:false,autocompletion:false};

export default function MarkdownEditor({value,onChange,selectionRef,label,placeholder,rows=5,maxLength,readOnly=false,autoFocus=false,required=false,highlight=false,source=false,onInk}:{source?:boolean;onInk:(color:HighlightColor)=>void;value:string;onChange:(value:string)=>void;selectionRef:RefObject<NoteTextSelection|null>;label:string;placeholder?:string;rows?:number;maxLength?:number;readOnly?:boolean;autoFocus?:boolean;required?:boolean;highlight?:boolean}){
 // React parents refresh as the save status changes. Keep the same CodeMirror configuration.
 const change=useRef(onChange);
 useLayoutEffect(()=>{change.current=onChange;},[onChange]);
 const changed=useCallback((text:string)=>change.current(text),[]);
 const editor=useRef<EditorView|null>(null);
 useEffect(()=>{
  // Returning from source with the caret inside a URL, formula or hidden marker
  // must not leave subsequent input in invisible Markdown.
  const view=editor.current;
  if(source||!view||!view.state.selection.main.empty)return;
  const anchor=view.state.selection.main.head;
  let visible=anchor;
  view.state.field(markdownAtoms,false)?.between(anchor,anchor,(from,to)=>{
   if(from<anchor&&anchor<to)visible=to;
  });
  if(visible!==anchor)view.dispatch({selection:{anchor:visible}});
 },[source]);
 const [format,setFormat]=useState('0 ');
 const [painter,setPainter]=useState<Brush|null>(null);
 const [cell,setCell]=useState<HTMLTextAreaElement|null>(null);
 useEffect(()=>{if(source||readOnly){setCell(null);setPainter(null);}},[source,readOnly]);
 const [hint,setHint]=useState('');
 useEffect(()=>{if(hint){const timer=setTimeout(()=>setHint(''),2800);return()=>clearTimeout(timer);}},[hint]);
 const tools=useMemo(()=>highlight?highlightTools(maxLength,setHint,onInk,selectionActions):null,[highlight,maxLength,onInk]);
 const extensions=useMemo(()=>[
  // Apply the limit after any formatting or automatic fence adjustments.
  EditorState.transactionFilter.of(transaction=>maxLength!==undefined&&transaction.docChanged&&transaction.isUserEvent('input')&&transaction.newDoc.length>maxLength&&transaction.newDoc.length>transaction.startState.doc.length?[]:transaction),
  researchMarkdownLanguage,EditorView.lineWrapping,...(!highlight||source?[]:[painterExtensions]),...(source?[]:liveMarkdownExtensions),
  ...(source?[]:(tools?.extensions??[])),
  ...(!highlight||source?[]:[documentCommands,EditorView.updateListener.of(update=>{
   if(update.startState.field(brush,false)!==update.state.field(brush,false))setPainter(update.state.field(brush,false)??null);
   if(update.docChanged||update.selectionSet||update.transactions.some(tr=>tr.effects.length||tr.reconfigured))setFormat(activeFormat(update.state));
  })]),
  EditorView.contentAttributes.of({'aria-label':label,'aria-multiline':'true','aria-required':String(required)}),
 ],[label,maxLength,tools,source,highlight,required]);
 return <>
  {highlight&&!source&&<DocumentToolbar editor={editor} format={format} painter={painter} cell={cell?.isConnected?cell:null} disabled={readOnly} notify={setHint}/>}
  {hint&&<div role="status" className="note-highlight-hint">{hint}</div>}
  <CodeMirror onFocusCapture={e=>setCell(e.target instanceof HTMLTextAreaElement?e.target:null)}
   className={source?'markdown-editor markdown-source':'markdown-editor'} value={value} onChange={changed} extensions={extensions} basicSetup={setup} theme="light" minHeight={`${Math.max(2,rows)*24}px`} editable={!readOnly} readOnly={readOnly} autoFocus={autoFocus} placeholder={placeholder} onCreateEditor={view=>{
  editor.current=view;
  if(highlight)setFormat(activeFormat(view.state));
  selectionRef.current={get selectionStart(){return view.state.selection.main.from;},get selectionEnd(){return view.state.selection.main.to;},highlight:color=>tools?.apply(view,color),ink:()=>selectedInk(view.state)};
 }}/></>;
}
