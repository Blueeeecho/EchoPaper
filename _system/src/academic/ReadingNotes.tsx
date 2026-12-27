import {useEffect,useState} from 'react';
import {BookOpenText,LoaderCircle,NotebookPen,Quote,Search} from 'lucide-react';
import type {Resource} from '../../shared/workspace-types';
import {readingPage,type ReadingIndexItem,type ReadingNote} from '../../shared/reading';
import {api,prettyDate} from '../api';
import AiMarkdown from '../components/AiMarkdown';
import {ResourceReader} from './ReadingPanels';
import {readingPapers,type ReadingPaper as Paper} from './readingNotesData';

/** Every excerpt and reading note in one place: search across papers and jump back to the page. */
export default function ReadingNotes({topicResourceIds,onError,onGuardChange}:{
 topicResourceIds?:string[];
 onError:(message:string)=>void;
 onGuardChange?:(guard:(()=>Promise<boolean>)|undefined)=>void;
}){
 const scope=JSON.stringify(topicResourceIds);
 const [result,setResult]=useState<{scope:string|undefined;papers:Paper[]}>();
 const [query,setQuery]=useState(''),[mode,setMode]=useState<'excerpts'|'notes'>('excerpts');
 const [open,setOpen]=useState<{resource:Resource;page?:number;excerptId?:string}>(),[reload,setReload]=useState(0);
 useEffect(()=>{
  const controller=new AbortController(),{signal}=controller;
  const allowed=topicResourceIds?new Set(topicResourceIds):undefined;
  const load=async()=>{
   if(allowed?.size===0)return [];
   const {documents}=await api<{documents:ReadingIndexItem[]}>('/api/workspace/reading',{signal});
   return readingPapers(documents,allowed,id=>api<Resource>(`/api/workspace/resources/${encodeURIComponent(id)}`,{signal}),signal);
  };
  void load().then(papers=>{if(!signal.aborted)setResult({scope,papers});})
   .catch(error=>{if(!signal.aborted){setResult({scope,papers:[]});onError(error.message);}});
  return()=>controller.abort();
 },[reload,scope,onError]);
 const papers=result?.scope===scope?result?.papers:undefined;
 const scoped=papers??[];
 const q=query.trim().toLocaleLowerCase();
 const match=(n:ReadingNote,p:Paper)=>!q||[n.quote,n.translation,n.comment,p.name].some(v=>v.toLocaleLowerCase().includes(q));
 const excerptGroups=scoped.map(p=>({paper:p,notes:[...p.item.document.notes].filter(n=>match(n,p)).sort((a,b)=>(readingPage(a)??1e9)-(readingPage(b)??1e9))})).filter(g=>g.notes.length);
 const noteDocs=scoped.filter(p=>p.item.document.content.trim()&&(!q||p.item.document.content.toLocaleLowerCase().includes(q)||p.name.toLocaleLowerCase().includes(q)));
 const total=scoped.reduce((n,p)=>n+p.item.document.notes.length,0);
 const openPaper=(p:Paper,page?:number,excerptId?:string)=>{if(p.resource)setOpen({resource:p.resource,page,excerptId});else onError('原文件已失联，请在资料库中重新定位后再打开。');};
 return <section className="reading-notes">
  <header className="reading-notes-bar">
   <nav role="tablist"><button role="tab" aria-selected={mode==='excerpts'} onClick={()=>setMode('excerpts')}><Quote size={14}/>摘录<small>{total}</small></button><button role="tab" aria-selected={mode==='notes'} onClick={()=>setMode('notes')}><NotebookPen size={14}/>文献笔记<small>{scoped.filter(p=>p.item.document.content.trim()).length}</small></button></nav>
   <label className="reading-notes-search"><Search size={14}/><input aria-label="搜索阅读笔记" placeholder="搜索原文、译文、判断或论文名…" value={query} onChange={e=>setQuery(e.target.value)}/></label>
  </header>
  {!papers?<div className="reading-notes-empty"><LoaderCircle className="spin" size={18}/>正在读取阅读笔记…</div>
  :mode==='excerpts'?(excerptGroups.length?excerptGroups.map(({paper,notes})=><article key={paper.item.resourceId} className="reading-notes-paper">
    <header><button className="reading-notes-title" onClick={()=>openPaper(paper)} title="打开阅读"><BookOpenText size={15}/>{paper.name.replace(/\.pdf$/i,'')}</button><small>{notes.length} 条摘录 · {prettyDate(paper.item.updatedAt)}</small></header>
    {notes.map(n=>{const changed=!!paper.resource?.hash&&paper.resource.hash!==n.sourceHash;const at=changed?null:readingPage(n);return <div key={n.id} className="reading-note-card">
     <button className="reading-note-page" disabled={!paper.resource} onClick={()=>openPaper(paper,at??undefined,n.id)} title={changed?'原件已更新，打开文献核对位置':at===null?'查看未定位的摘录':'打开原文到此页并查看摘录'}>{changed?'待核对':at!==null?`p.${at}`:'未定位'}</button>
     <div><blockquote>{n.quote}</blockquote>{n.translation&&<p className="reading-note-translation">{n.translation}</p>}{n.comment&&<p className="reading-note-comment">{n.comment}</p>}</div>
    </div>;})}
   </article>):<div className="reading-notes-empty"><Quote size={22}/><strong>{q?'没有匹配的摘录':'还没有摘录'}</strong><p>{q?'换个关键词试试。':'在阅读器中选中文字，点“存为摘录”，就会汇总到这里。'}</p></div>)
  :(noteDocs.length?noteDocs.map(p=><article key={p.item.resourceId} className="reading-notes-paper">
    <header><button className="reading-notes-title" onClick={()=>openPaper(p)}><BookOpenText size={15}/>{p.name.replace(/\.pdf$/i,'')}</button><small>{prettyDate(p.item.updatedAt)}</small></header>
    <div className="research-note-markdown reading-notes-md"><AiMarkdown text={p.item.document.content}/></div>
   </article>):<div className="reading-notes-empty"><NotebookPen size={22}/><strong>{q?'没有匹配的笔记':'还没有文献笔记'}</strong><p>{q?'换个关键词试试。':'在阅读器右侧“笔记”页写下的整篇笔记会汇总到这里。'}</p></div>)}
  {open&&<ResourceReader key={`${open.resource.id}:${open.page??''}:${open.excerptId??''}`} resource={open.resource} onGuardChange={onGuardChange} initialPage={open.page} excerptId={open.excerptId} onClose={()=>{setOpen(undefined);setReload(n=>n+1);}}/>}
 </section>;
}
