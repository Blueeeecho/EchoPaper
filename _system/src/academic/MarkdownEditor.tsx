import {useCallback,useLayoutEffect,useMemo,useRef,useState,type RefObject} from 'react';
import CodeMirror from '@uiw/react-codemirror';
import {Compartment,EditorState} from '@codemirror/state';
import {EditorView} from '@codemirror/view';
import {liveMarkdownExtensions,moveCaretOutsideGrid} from './markdownLivePreview';
import {researchMarkdownLanguage} from './researchMarkdownLanguage';
import type {NoteTextSelection} from './NoteAssistant';
import './markdown-editor.css';

const setup={lineNumbers:false,foldGutter:false,highlightActiveLine:false,highlightActiveLineGutter:false,highlightSelectionMatches:false,autocompletion:false};

export default function MarkdownEditor({value,onChange,selectionRef,label,placeholder,rows=5,maxLength,readOnly=false,autoFocus=false}:{value:string;onChange:(value:string)=>void;selectionRef:RefObject<NoteTextSelection|null>;label:string;placeholder?:string;rows?:number;maxLength?:number;readOnly?:boolean;autoFocus?:boolean}){
 const [preview]=useState(()=>new Compartment());
 const [source,setSource]=useState(false);
 const editor=useRef<EditorView|null>(null);
 const latestChange=useRef(onChange);
 useLayoutEffect(()=>{latestChange.current=onChange;},[onChange]);
 const changed=useCallback((text:string)=>latestChange.current(text),[]);
 const extensions=useMemo(()=>[
  researchMarkdownLanguage,EditorView.lineWrapping,preview.of(liveMarkdownExtensions),
  EditorView.contentAttributes.of({'aria-label':label,'aria-multiline':'true'}),
  EditorState.transactionFilter.of(transaction=>maxLength!==undefined&&transaction.docChanged&&transaction.isUserEvent('input')&&transaction.newDoc.length>maxLength&&transaction.newDoc.length>transaction.startState.doc.length?[]:transaction),
 ],[label,maxLength,preview]);
 function toggleSource(){
  const view=editor.current;
  if(!view)return;
  const next=!source;
  view.dispatch({effects:preview.reconfigure(next?[]:liveMarkdownExtensions)});
  if(!next)moveCaretOutsideGrid(view);
  setSource(next);
 }
 return <>
 <div className="markdown-editor-modes">
  <button type="button" aria-pressed={source} onClick={toggleSource}>Markdown 源码</button>
 </div>
 <CodeMirror className="markdown-editor" value={value} onChange={changed} extensions={extensions} basicSetup={setup} theme="light" minHeight={`${Math.max(2,rows)*24}px`} editable={!readOnly} readOnly={readOnly} autoFocus={autoFocus} placeholder={placeholder} onCreateEditor={view=>{
  editor.current=view;
  selectionRef.current={get selectionStart(){return view.state.selection.main.from;},get selectionEnd(){return view.state.selection.main.to;}};
 }}/></>;
}
