import {memo,useCallback,useDeferredValue,useEffect,useId,useMemo,useRef,useState} from 'react';
import {BookOpenText,LoaderCircle,NotebookPen,Quote,Search} from 'lucide-react';
import type {Resource} from '../../shared/workspace-types';
import {readingPage,type ReadingNote} from '../../shared/reading';
import {api,ApiError,prettyDate} from '../api';
import AiMarkdown from '../components/StyledMarkdown';
import {readingPapers,type ReadingPaper as Paper} from './readingNotesData';
import {moveTabFocus} from './tabFocus';

interface Props {
 topicResourceIds?:string[];
 directoryRevision?:number;
 onError:(message:string)=>void;
 onOpenReader:(resource:Resource,initialPage?:number,excerptId?:string)=>void;
}
interface Result {scope?:string;papers?:Paper[];error?:string}
const tabs=[['excerpts','摘录',Quote],['notes','文献笔记',NotebookPen]] as const;
const missingMessage='原文件已失联，请在资料库中重新定位后再打开。';
type Mode=typeof tabs[number][0];

const PaperNotes=memo(function PaperNotes({paper,notes,mode,busy,openPaper}:{
 paper:Paper;
 notes:ReadingNote[];
 mode:Mode;
 busy:boolean;
 openPaper:(paper:Paper,note?:ReadingNote)=>void;
}){
 const missing=paper.resource?.missing??!paper.sourceUnavailable;
 return <article className="reading-notes-paper" aria-busy={busy}>
  <header>
   <button type="button" className="reading-notes-title" disabled={busy} onClick={()=>openPaper(paper)} title={missing?missingMessage:'打开阅读'}>
    {busy?<LoaderCircle className="spin" size={15}/>:<BookOpenText size={15}/>}{paper.name.replace(/\.pdf$/i,'')}
   </button>
   <small>{missing?'原件失联 · ':paper.sourceUnavailable?'来源待核对 · ':''}{mode==='excerpts'?notes.length+' 条摘录 · ':''}{prettyDate(paper.item.updatedAt)}</small>
  </header>
  {mode==='notes'?<div className="research-note-markdown reading-notes-md"><AiMarkdown noteHighlights text={paper.item.document.content}/></div>
   :notes.map(n=>{
    const changed=!!paper.resource?.hash&&paper.resource.hash!==n.sourceHash,at=changed?null:readingPage(n);
    return <div key={n.id} className="reading-note-card">
     <button type="button" className="reading-note-page" disabled={missing||busy} onClick={()=>openPaper(paper,n)}
      title={missing?missingMessage:changed?'原件已更新，打开文献核对位置':at===null?'查看未定位的摘录':'打开原文到此页并查看摘录'}>
      {changed?'待核对':at!==null?`p.${at}`:'未定位'}
     </button>
     <div><blockquote>{n.quote}</blockquote>{n.translation&&<p className="reading-note-translation">{n.translation}</p>}{n.comment&&<p className="reading-note-comment">{n.comment}</p>}</div>
    </div>;
   })}
 </article>;
});

/** Search saved reading notes without having to open every original file. */
export default function ReadingNotes({topicResourceIds,directoryRevision=0,onError,onOpenReader}:Props){
 const scope=JSON.stringify(topicResourceIds),id=useId();
 const [result,setResult]=useState<Result>(),[query,setQuery]=useState(''),[mode,setMode]=useState<Mode>('excerpts');
 const [reload,setReload]=useState(0),[opening,setOpening]=useState<string>();
 const openRequest=useRef<AbortController|null>(null);
 useEffect(()=>{
  const refresh=()=>setReload(value=>value+1);
  window.addEventListener('echopaper:reader-return',refresh);
  return()=>window.removeEventListener('echopaper:reader-return',refresh);
 },[]);
 useEffect(()=>{
  const controller=new AbortController(),{signal}=controller;
  void readingPapers(topicResourceIds,signal).then(({papers,incomplete})=>{
   if(!signal.aborted)setResult({scope,papers,error:incomplete?'部分阅读记录或来源暂时无法读取。':undefined});
  }).catch(()=>{
   if(!signal.aborted)setResult(previous=>({
    scope,papers:previous?.scope===scope&&previous?.papers?.length?previous.papers:undefined,
    error:'阅读记录暂时无法更新。'
   }));
  });
  return()=>controller.abort();
 },[reload,scope,directoryRevision]);
 useEffect(()=>{
  setOpening(undefined);
  return()=>openRequest.current?.abort();
 },[scope]);
 const current=result?.scope===scope?result:undefined;
 const papers=current?.papers;
 const q=useDeferredValue(query).trim().toLocaleLowerCase();
 const counts=useMemo(()=>({
  excerpts:papers?.reduce((n,p)=>n+p.item.document.notes.length,0),
  notes:papers?.filter(p=>p.item.document.content.trim()).length,
 }),[papers]);
 const groups=useMemo(()=>(papers??[]).flatMap(paper=>{
  const {document}=paper.item;
  const titleMatch=!q||paper.name.toLocaleLowerCase().includes(q);
  if(mode==='notes'){
   return document.content.trim()&&(titleMatch||document.content.toLocaleLowerCase().includes(q))?[{paper,notes:[]}]:[];
  }
  const notes=document.notes.filter(n=>titleMatch||[n.quote,n.translation,n.comment].some(v=>v?.toLocaleLowerCase().includes(q)));
  notes.sort((a,b)=>(readingPage(a)??Number.MAX_SAFE_INTEGER)-(readingPage(b)??Number.MAX_SAFE_INTEGER));
  return notes.length?[{paper,notes}]:[];
 }),[papers,q,mode]);

 const openPaper=useCallback(async(paper:Paper,note?:ReadingNote)=>{
  openRequest.current?.abort();
  const controller=new AbortController(),{signal}=controller;
  openRequest.current=controller;
  const resourceId=paper.item.resourceId;
  setOpening(resourceId);
  try{
   const resource=await api<Resource>('/api/workspace/resources/'+encodeURIComponent(resourceId),{signal,timeoutMs:15000});
   signal.throwIfAborted();
   if(resource.missing||resource.id!==resourceId){onError(missingMessage);return;}
   // A library refresh can lag a replacement on disk. Never apply a stale PDF page.
   const page=note&&resource.hash&&note.sourceHash===resource.hash?readingPage(note):undefined;
   onOpenReader(resource,page??undefined,note?.id);
  }catch(error){
   if(!signal.aborted)onError(error instanceof ApiError&&error.status===404?missingMessage:'暂时无法打开原文件，请重试。');
  }finally{
   if(!signal.aborted)setOpening(undefined);
  }
 },[onError,onOpenReader]);

 return <section className="reading-notes">
  <header className="reading-notes-bar">
   <nav role="tablist" aria-label="阅读记录" onKeyDown={moveTabFocus}>
    {tabs.map(([tab,label,Icon])=><button type="button" key={tab} id={`${id}-tab-${tab}`} role="tab"
     aria-controls={`${id}-panel-${tab}`} aria-selected={mode===tab} tabIndex={mode===tab?0:-1} onClick={()=>setMode(tab)}>
     <Icon size={14}/>{label}<small>{counts[tab]??'—'}</small>
    </button>)}
   </nav>
   <label className="reading-notes-search"><Search size={14}/><input aria-label="搜索阅读笔记" placeholder="搜索原文、译文、判断或论文名…" value={query} onChange={e=>setQuery(e.target.value)}/></label>
  </header>
  {current?.error&&<p role="alert" className="academic-inline-error">{current.error} <button type="button" className="academic-secondary" onClick={()=>setReload(n=>n+1)}>重试</button></p>}
  {tabs.map(([tab,label,Icon])=><div key={tab} id={`${id}-panel-${tab}`} role="tabpanel" aria-labelledby={`${id}-tab-${tab}`} hidden={tab!==mode}>
   {tab===mode&&(!papers?(!current?.error&&<div className="reading-notes-empty" role="status"><LoaderCircle className="spin" size={18}/>正在读取阅读笔记…</div>)
   :groups.length?groups.map(({paper,notes})=><PaperNotes key={paper.item.resourceId} paper={paper} notes={notes} mode={mode}
      busy={opening===paper.item.resourceId} openPaper={openPaper}/>)
   :!current?.error&&<div className="reading-notes-empty">
    <Icon size={22}/><strong>{q?'没有匹配的'+label:'还没有'+label}</strong>
    <p>{q?'换个关键词试试。':mode==='excerpts'?'在阅读器中选中文字，点“存为摘录”，就会汇总到这里。':'在阅读器的“文献笔记”中写下的内容会汇总到这里。'}</p>
   </div>)}
  </div>)}
 </section>;
}
