import {useEffect,useMemo,useState} from 'react';
import {CornerDownLeft,LoaderCircle,Quote,Search,X} from 'lucide-react';
import {readingPage,type ReadingNote} from '../../shared/reading';
import {readingPapers} from '../academic/readingNotesData';

type Row={resourceId:string;note:ReadingNote;paper:string;title:string;location:string};
const texEscape=(text:string)=>text.replace(/[\\%#&_{}$~^]/g,character=>{
 if(character==='\\')return '\\textbackslash{}';
 if(character==='~')return '\\textasciitilde{}';
 if(character==='^')return '\\textasciicircum{}';
 return '\\'+character;
});

/** Reading excerpts, searchable from the editor, inserted at the cursor with their source kept. */
export default function ExcerptPicker({path,onInsert,onClose}:{path:string;onInsert:(text:string)=>void;onClose:()=>void}){
 const [rows,setRows]=useState<Row[]>(),[query,setQuery]=useState(''),[error,setError]=useState(''),[retry,setRetry]=useState(0);
 useEffect(()=>{
  const controller=new AbortController(),{signal}=controller;
  setError('');
  void readingPapers(undefined,signal).then(({papers,incomplete})=>{
   if(signal.aborted)return;
   const next=papers.flatMap(({item,resource,name})=>{
    // Display and search the catalog title, retaining the original filename in citations.
    const paper=(resource?.name||name).replace(/\.pdf$/i,'').replace(/[\r\n]/g,' ');
    return item.document.notes.map(note=>{
     const changed=!!resource?.hash&&!!note.sourceHash&&resource.hash!==note.sourceHash;
     const page=readingPage(note);
     const location=changed?'原件已更新，页码待核对':page!==null?`p.${page}`:'';
     return {resourceId:item.resourceId,note,paper,title:resource?.title||paper,location};
    });
   });
   setRows(next.sort((a,b)=>(b.note.createdAt??'').localeCompare(a.note.createdAt??'')));
   if(incomplete)setError('部分摘录或来源暂时无法读取。');
  }).catch(()=>{if(!signal.aborted)setError('阅读摘录暂时无法读取。');});
  return()=>controller.abort();
 },[retry]);
 const q=query.trim().toLocaleLowerCase();
 const list=useMemo(()=>q?rows?.filter(r=>[r.note.quote,r.note.translation,r.note.comment,r.paper,r.title].some(v=>v?.toLocaleLowerCase().includes(q))):rows,[rows,q]);
 const tex=/\.tex$/i.test(path);
 function format(row:Row,useTranslation:boolean){
  const text=(useTranslation&&row.note.translation?row.note.translation:row.note.quote).trim();
  const source=row.paper+(row.location?', '+row.location:'');
  if(tex)return `% 摘录来源：${source}\n\\begin{quote}\n${texEscape(text)}\n\\end{quote}\n`;
  return `${text.split('\n').map(l=>'> '+l).join('\n')}\n>\n> — ${source}\n\n`;
 }
 return <aside className="excerpt-picker" aria-label="阅读摘录" onKeyDown={e=>{
  if(e.key==='Escape'&&!e.nativeEvent.isComposing){e.stopPropagation();onClose();}
 }}>
  <header><strong><Quote size={15}/>阅读摘录</strong><button type="button" onClick={onClose} aria-label="关闭"><X size={16}/></button></header>
  <label className="excerpt-picker-search"><Search size={14}/><input autoFocus aria-label="搜索摘录" placeholder="搜索原文、译文、判断或论文…" value={query} onChange={e=>setQuery(e.target.value)}/></label>
  <p className="excerpt-picker-hint">插入到光标处，{tex?'以 quote 环境并保留来源注释':'以 Markdown 引用并保留来源'}。</p>
  <div className="excerpt-picker-list" style={{overflowWrap:'anywhere'}}>
   {error&&<p className="excerpt-picker-empty" role="alert">{error}<button type="button" className="academic-secondary" onClick={()=>setRetry(n=>n+1)}>重试</button></p>}
   {!list?(!error&&<p className="excerpt-picker-empty" role="status"><LoaderCircle size={16} className="spin"/>正在读取…</p>)
   :!list.length?(!error&&<p className="excerpt-picker-empty">{q?'没有匹配的摘录。':'还没有摘录。在资料库阅读论文时选中文字，点“存为摘录”。'}</p>)
   :list.map(row=><article key={row.resourceId+':'+row.note.id}>
     <small title={row.paper}>{row.title}{row.location?' · '+row.location:''}</small>
     <blockquote>{row.note.quote}</blockquote>
     {row.note.translation&&<p className="excerpt-picker-tr">{row.note.translation}</p>}
     {row.note.comment&&<p className="excerpt-picker-comment">{row.note.comment}</p>}
     <footer><button type="button" onClick={()=>onInsert(format(row,false))}><CornerDownLeft size={13}/>插入原文</button>{row.note.translation&&<button type="button" onClick={()=>onInsert(format(row,true))}><CornerDownLeft size={13}/>插入译文</button>}</footer>
    </article>)}
  </div>
 </aside>;
}
