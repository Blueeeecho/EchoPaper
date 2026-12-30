import {workspaceLocal as localStorage} from '../workspaceScope';
import {useEffect,useState} from 'react';
import {ArrowUpRight,BookOpenText} from 'lucide-react';
import type {Resource} from '../../shared/workspace-types';
import type {ReadingIndexItem} from '../../shared/reading';
import {api,ApiError,prettyDate} from '../api';
import {readWorkbenchReadingState} from './workspaceTabs';
import {readingPosition} from './readingPosition';

type Summary=Pick<ReadingIndexItem,'resourceId'|'updatedAt'>&{noteCount:number;hasContent:boolean};
type RecentItem={id:string;time:string;resource?:Resource;page?:number;noteCount?:number;hasContent?:boolean};

async function recentReading(signal:AbortSignal){
 const {tabs}=readWorkbenchReadingState();
 const params=new URLSearchParams({recent:'1'});
 if(tabs.length)params.set('include',tabs.map(tab=>tab.resource.id).join(','));
 const options={signal,timeoutMs:12000};
 // A running service from the previous release still returns full reading documents.
 const {documents}=await api<{documents:(Summary|ReadingIndexItem)[]}>('/api/workspace/reading?'+params,options);
 signal.throwIfAborted();
 const byId=new Map(documents.map(item=>[item.resourceId,item]));
 const recent=new Map(documents.map(item=>[item.resourceId,Date.parse(item.updatedAt)||0]));
 for(const tab of tabs){
  if(tab.openedAt>0&&tab.openedAt<=Date.now()&&tab.openedAt>(recent.get(tab.resource.id)??0))recent.set(tab.resource.id,tab.openedAt);
 }
 let partial=false;
 const list=await Promise.all([...recent].sort((a,b)=>b[1]-a[1]).slice(0,4).map(async([id,at])=>{
  const item=byId.get(id);
  const summary=item&&'document' in item?{noteCount:item.document.notes.length,hasContent:!!item.document.content.trim()}:item;
  let resource:Resource|undefined;
  try{resource=await api<Resource>('/api/workspace/resources/'+encodeURIComponent(id),options);}
  catch(error){
   signal.throwIfAborted();
   if(!(error instanceof ApiError&&error.status===404)){partial=true;return;}
  }
  let page:number|undefined;
  try{
   const position=localStorage.getItem('echopaper-reading:'+id+':position');
   if(resource&&position&&JSON.parse(position)?.hash===resource.hash)page=readingPosition(position,resource.hash).page;
  }catch{/* Storage is optional. */}
  return {id,time:new Date(at).toISOString(),resource,page,noteCount:summary?.noteCount,hasContent:summary?.hasContent};
 }));
 return {items:list.filter(row=>row!==undefined),partial};
}

/** Home: the papers read most recently, reopened at the last position. */
export default function ContinueReading({onNavigate,onOpenReader}:{onNavigate:(path:string)=>void;onOpenReader:(resource:Resource)=>void}){
 const [items,setItems]=useState<RecentItem[]>(),[failed,setFailed]=useState(false),[revision,setRevision]=useState(0);
 useEffect(()=>{
  const refresh=()=>setRevision(n=>n+1);
  window.addEventListener('echopaper:reader-return',refresh);
  return()=>window.removeEventListener('echopaper:reader-return',refresh);
 },[]);
 useEffect(()=>{
  const controller=new AbortController();
  setFailed(false);
  void recentReading(controller.signal).then(({items,partial})=>{
   if(controller.signal.aborted)return;
   if(items.length||!partial)setItems(items);
   setFailed(partial);
  }).catch(()=>{
   if(!controller.signal.aborted)setFailed(true);
   controller.abort();
  });
  return()=>controller.abort();
 },[revision]);
 return <section className="continue-reading">
  <div className="academic-section-title"><h2>继续阅读</h2><button onClick={()=>onNavigate('/library')}>资料库<ArrowUpRight size={13}/></button></div>
  {failed&&<p className="research-quiet-message" role="alert">阅读记录暂时无法更新。<button className="academic-secondary" onClick={()=>setRevision(n=>n+1)}>重试</button></p>}
  {!failed&&!items&&<p className="research-quiet-message" role="status">正在读取…</p>}
  {!failed&&items?.length===0&&<p className="research-quiet-message">从资料库打开一篇 PDF 后，阅读记录会出现在这里。</p>}
  {!!items?.length&&<div className="continue-reading-list">{items.map(({resource,id,time,page,noteCount,hasContent})=><button key={id} disabled={!resource||resource.missing} onClick={()=>resource&&onOpenReader(resource)}>
   <BookOpenText size={16}/><span><strong title={resource?.title||resource?.name}>{resource?.title||(resource?.name||'已失联的资料').replace(/^\d+_/,'').replace(/\.pdf$/i,'')}</strong><small>{[page?'第 '+page+' 页':'',noteCount?noteCount+' 条摘录':'',hasContent?'有笔记':'',prettyDate(time)].filter(Boolean).join(' · ')}</small></span>
  </button>)}</div>}
 </section>;
}
