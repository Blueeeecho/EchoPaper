import { workspaceLocal as localStorage } from '../workspaceScope';
import {pluginMode} from '../workbenchMode';
import {createPortal} from 'react-dom';
import {useCallback,useRef,useState,type ComponentProps} from 'react';
import NoteAssistant,{type NoteTextSelection} from './NoteAssistant';
import MarkdownEditor from './MarkdownEditor';
import {CodeXml,Highlighter,Text} from 'lucide-react';
import {colorNames,highlightColors,type HighlightColor} from '../../shared/note-highlights';
import {highlightHint,preferredInk} from './noteHighlight';
/** Persistence stays with the owning record, including AI edits and Markdown input. */
export default function ResearchTextEditor({onChange,value,textSelectionRef,assistantToolbar,highlight=false,...props}:Pick<ComponentProps<'textarea'>,'aria-label'|'rows'|'disabled'|'readOnly'|'placeholder'|'maxLength'|'autoFocus'|'required'>&{
    value: string;
    onChange: (value: string) => void;
    textSelectionRef?: React.RefObject<NoteTextSelection|null>;
    assistantToolbar?: HTMLElement|null;
    highlight?: boolean;
}) {
    const fallbackSelection=useRef<NoteTextSelection|null>(null);
    const selection=textSelectionRef??fallbackSelection;
    const [source,setSource]=useState(false);
    const [ink,setInk]=useState(preferredInk);
    const [marked,setMarked]=useState<HighlightColor>();
    const palette=useRef<HTMLDivElement>(null);
    const choose=useCallback((color:HighlightColor)=>{
        setInk(color);
        try{localStorage.setItem('echopaper:note-ink',color);}catch{/* The current editor keeps its color. */}
    },[]);
    function openColors(button:HTMLButtonElement){
        const menu=palette.current;
        if(!menu)return;
        if(menu.matches(':popover-open')){menu.hidePopover();return;}
        setMarked(selection.current?.ink?.());
        const rect=button.getBoundingClientRect();
        menu.style.left=Math.max(6,Math.min(rect.left,innerWidth-208))+'px';
        menu.style.top=(rect.bottom+96>innerHeight?Math.max(6,rect.top-92):rect.bottom+5)+'px';
        menu.showPopover();
    }
    function apply(color:HighlightColor|null){
        palette.current?.hidePopover();
        selection.current?.highlight?.(color);
    }
    const formatting=<>
        {highlight&&!source&&<>
          <button type="button" className="note-highlight-trigger" title={highlightHint} data-ink={ink} aria-label="荧光笔" aria-haspopup="true" aria-keyshortcuts="Meta+Shift+H Control+Shift+H"
            disabled={props.disabled||props.readOnly} onClick={event=>openColors(event.currentTarget)}><Highlighter size={15}/><span>荧光笔</span></button>
          <div popover="auto" ref={palette} className="note-ink-menu" aria-label="荧光笔颜色">
            <div>{colorNames.map(color=><button key={color} className="note-ink-swatch" type="button" data-ink={color}
              title={highlightColors[color]+'色高亮'} aria-label={highlightColors[color]+'色高亮'} aria-pressed={(marked??ink)===color} onClick={()=>apply(color)}/>)}</div>
            {marked&&<button className="note-ink-clear" type="button" onClick={()=>apply(null)}>取消高亮</button>}
          </div>
        </>}
        <button type="button" className="note-source-trigger" title={source?'返回排版编辑':'编辑 Markdown 源码'} aria-label={source?'返回排版编辑':'编辑 Markdown 源码'}
            aria-pressed={source} onMouseDown={event=>event.preventDefault()} onClick={()=>setSource(value=>!value)}>
            {source?<Text size={15}/>:<CodeXml size={15}/>}<span>{source?'排版':'源码'}</span>
        </button>
    </>;
    const formattingBar=<div className="note-assistant-bar">{formatting}</div>;
    const label=props['aria-label']||'当前笔记';
    return <div className="research-text-editor">
        <MarkdownEditor source={source} onInk={choose} highlight={highlight} value={value} onChange={onChange} selectionRef={selection} label={label} rows={props.rows??12} placeholder={props.placeholder} maxLength={props.maxLength} readOnly={props.disabled||props.readOnly} autoFocus={props.autoFocus} required={props.required}/>
        {pluginMode?(assistantToolbar===undefined
            ? <div className="note-assistant" onClick={event=>event.stopPropagation()}>{formattingBar}</div>
            : assistantToolbar&&createPortal(formattingBar,assistantToolbar))
            : <NoteAssistant formatting={formatting} highlight={highlight} value={value} onChange={onChange} editorRef={selection} disabled={props.disabled||props.readOnly} maxLength={props.maxLength} label={label} toolbar={assistantToolbar}/>}
    </div>;
}
