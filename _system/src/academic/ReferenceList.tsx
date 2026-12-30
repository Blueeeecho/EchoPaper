import {publication,PublicationBadge} from './PublicationBadge';
import {useEffect,useMemo,useRef,useState} from 'react';
import {BookMarked,BookOpenText,FileText,Folder,FolderOpen,LoaderCircle,MoreHorizontal,NotebookPen,Search,Sparkles,Star,X} from 'lucide-react';
import type {CSSProperties} from 'react';
import {canRetryReading,ProcessingBadge,readingStatusText,type ReadingProcessing} from './ReadingProcessing';
import {resourceGroup} from '../../shared/resource-kind';
import type {Resource,ResourcePage,SourceRoot} from '../../shared/workspace-types';
import {api} from '../api';
import {compareResourceNames,paperTitle,resourceLocation,uniquePaperResources} from '../../shared/resource-order';
import SearchExcerpt from './SearchExcerpt';
/** Full, searchable reference list. Clicking a paper opens it in the in-app reader. */
// Notes are sorted newest first and tagged by what they are, so summaries and our own notes are easy to tell apart.
const noteKind=(name:string)=>resourceGroup(name)==='summary'?'整理报告':/\.bib$/i.test(name)?'参考文献库':/\.(json|csv|tsv|ya?ml)$/i.test(name)?'数据':'笔记';
export interface ReferenceListSearch {value:string;onChange:(value:string)=>void;loading:boolean;total:number;offset?:number}
export interface ReferenceListProps {readingList?:ResourcePage['readingList'];processing?:ReadingProcessing;files:Resource[];onOpen?:(file:Resource)=>void;variant?:'papers'|'notes'|'files';starred?:Set<string>;onToggleStar?:(file:Resource)=>void;starDisabled?:boolean;topicId?:string;search?:ReferenceListSearch;onDetails?:(file:Resource)=>void;selectedId?:string;roots?:SourceRoot[];presentationSelection?:ReadonlySet<string>;onSelectPresentationSource?:(file:Resource)=>void}
export default function ReferenceList({files,readingList,onOpen,variant='papers',starred,onToggleStar,starDisabled,processing,topicId,search,onDetails,selectedId,roots=[],presentationSelection,onSelectPresentationSource}:ReferenceListProps){
 const [localQuery,setQuery]=useState('');
 const query=search?.value??localQuery;
 const [searchResult,setSearchResult]=useState<{key:string;resources:Resource[];error?:string}>();
 const [searching,setSearching]=useState(false),[retry,setRetry]=useState(0);
 const request=useRef(0);
 const keywords=query.trim().replace(/\s+/g,' ');
 const remoteSearch=!search&&!!topicId&&!!keywords;
 const fileScope=files.map(file=>`${file.id}:${file.revision}`).sort().join(',');
 const searchKey=JSON.stringify([topicId,variant,keywords,fileScope]);
 const completed=useRef(new Set<string>());
 const completedCount=useRef(0);
 for(const file of files){
  if(processing?.snapshot?.statuses[file.id]?.stage==='complete'&&!completed.current.has(file.id)){
   completed.current.add(file.id);
   completedCount.current++;
  }
 }
 const cacheDone=completedCount.current;
 useEffect(()=>{
  const generation=++request.current;
  if(search||!topicId||!keywords){setSearchResult(undefined);setSearching(false);return;}
  const controller=new AbortController();
  setSearching(true);
  const timer=setTimeout(()=>{
   const params=new URLSearchParams({q:keywords,topicId,limit:'1000',deduplicate:'true'});
   if(variant==='papers')params.set('group','paper');
   void api<ResourcePage>(`/api/workspace/resources?${params}`,{signal:controller.signal,timeoutMs:30000})
    .then(result=>{if(generation===request.current&&!controller.signal.aborted)setSearchResult({key:searchKey,resources:result.resources});})
    .catch((error:Error)=>{if(generation===request.current&&!controller.signal.aborted)setSearchResult({key:searchKey,resources:[],error:error.message});})
    .finally(()=>{if(generation===request.current&&!controller.signal.aborted)setSearching(false);});
  },180);
  return()=>{request.current++;clearTimeout(timer);controller.abort();};
 },[topicId,keywords,variant,searchKey,cacheDone,retry,!!search]);
 const currentResult=searchResult?.key===searchKey?searchResult:undefined;
 const waiting=search?search.loading:remoteSearch&&(searching||!currentResult);
 const {filtered,numbers}=useMemo(()=>{
  const ids=new Set(files.map(file=>file.id));
  const terms=keywords.toLocaleLowerCase().split(' ').filter(Boolean);
  const candidates=search?files:remoteSearch?(currentResult?.resources||[]).filter(file=>ids.has(file.id)):files.filter(file=>terms.every(term=>[file.title??'',file.titleZh??'',file.venue??'',file.year??'',...(file.keywords??[]),file.name,file.path,...file.tags].some(value=>value.toLocaleLowerCase().includes(term))));
  const filtered=uniquePaperResources(candidates,starred)
   .sort((first,second)=>{
    if(variant==='notes')return second.modifiedAt.localeCompare(first.modifiedAt);
    return compareResourceNames(first,second);
   });
  const numbers=new Map(filtered.map((file,index)=>[file.id,readingList?.[file.id]?.number??(search?.offset??0)+index+1]));
  if(variant==='papers'){
   const pinned=(file:Resource)=>Number(starred?.has(file.id)??readingList?.[file.id]?.starred??false);
   filtered.sort((a,b)=>pinned(b)-pinned(a)||numbers.get(a.id)!-numbers.get(b.id)!);
  }
  return {filtered,numbers};
 },[files,keywords,remoteSearch,currentResult,variant,starred,readingList,!!search,search?.offset]);
 return <div className="reference-list ep-references">
  <div className="reference-search"><Search size={14}/><input aria-label={search?'搜索资料':'筛选已存文献'} placeholder={variant==='papers'?'筛选当前文献 · 标题、作者、原文或译文':variant==='notes'?'筛选当前笔记和报告…':'筛选当前文件…'} value={query} onKeyDown={event=>{
   if(event.nativeEvent.isComposing)return;
   if(event.key==='Escape'&&query){event.preventDefault();(search?.onChange??setQuery)('');}
   if(event.key==='Enter'&&!waiting&&filtered.length===1&&!filtered[0].missing)onOpen?.(filtered[0]);
  }} onChange={e=>(search?.onChange??setQuery)(e.target.value)}/>{keywords&&(waiting?<LoaderCircle size={13} className="spin" aria-label="正在搜索"/>:!currentResult?.error&&<small>{search?.total??filtered.length} {variant==='papers'?'篇':'项'}</small>)}{query&&<button aria-label="清空列表筛选" onClick={()=>(search?.onChange??setQuery)('')}><X size={14}/></button>}</div>
  <ol className="reference-rows" aria-busy={waiting} inert={waiting}>{filtered.map(f=>{const number=variant==='papers'?String(numbers.get(f.id)):undefined;const status=processing?.snapshot?.statuses[f.id];const title=paperTitle(f);const isStarred=starred?.has(f.id)??readingList?.[f.id]?.starred;const match=keywords?f.searchMatch:undefined;const starAction=readingList&&!topicId?(isStarred?'取消资料库收藏':'收藏到资料库'):(isStarred?'移出重点文献':'设为重点文献');const isPdf=f.kind==='file'&&/\.pdf$/i.test(f.name);const venue=publication(f);const readingLabel=f.bib?.readingStatus==='deep_read'?'精读':f.bib?.readingStatus==='skimming'?'粗读':f.bib?.readingStatus==='cited'?'已引用':'';const displayKeywords=f.keywords?.length?f.keywords:f.tags.map(t=>t.replace(/&amp;/g,'&'));const showPaperMeta=(variant==='papers'||isPdf)&&(venue.full||readingLabel||f.bib?.retracted||displayKeywords.length>0||(!f.title&&isPdf));return <li key={f.id} className={[isStarred?'starred':'',match?'has-search-excerpt':'',selectedId===f.id?'is-selected':''].filter(Boolean).join(' ')}>
   {presentationSelection&&isPdf&&<input className="reference-ppt-checkbox" type="checkbox" disabled={f.missing} checked={presentationSelection.has(f.id)} onChange={()=>onSelectPresentationSource?.(f)} aria-label={`选择汇报材料：${title}（${resourceLocation(f,roots)}）`}/>}
   {!onToggleStar&&readingList&&variant==='papers'&&<span className="reference-star-indicator" aria-hidden={!isStarred}>{isStarred&&<Star size={14} fill="currentColor" role="img" aria-label="已收藏"/>}</span>}
   {onToggleStar&&isPdf&&<button type="button" className="reference-star" disabled={starDisabled} aria-pressed={isStarred} aria-label={`${starAction} ${title}`} title={starAction} onClick={()=>onToggleStar(f)}><Star size={14}/></button>}
   <button className="reference-row-main" disabled={f.missing} onClick={()=>onOpen?onOpen(f):window.open(`/api/workspace/resources/${f.id}/raw`,'_blank','noopener')} title={f.missing?'原文件已失联':`${variant==='files'?'打开':'阅读'}：${f.title||f.name}`}>
    <span className={`reference-number ${status?.stage==='complete'?'is-cached':status?`is-${status.stage}`:''}`} title={status?readingStatusText(status,processing?.snapshot?.settings.enabled):undefined} aria-label={status?`${number||'文献'}，${readingStatusText(status,processing?.snapshot?.settings.enabled)}`:undefined} style={{'--cache-progress':`${status?.total?status.done/status.total*100:0}%`} as CSSProperties}>{f.kind==='directory'?<Folder size={14}/>:variant==='notes'?(noteKind(f.name)==='整理报告'?<Sparkles size={14}/>:<NotebookPen size={14}/>):number||<FileText size={14}/>}</span>
    <span className="reference-title">
     <span className="reference-name">{variant==='papers'?title:f.title||f.name}</span>
     {presentationSelection&&isPdf&&<small>{resourceLocation(f,roots)}</small>}
     {(variant==='papers'||isPdf)&&f.titleZh&&<span className="reference-title-zh">{f.titleZh}</span>}
     {showPaperMeta&&<span className="reference-meta"><PublicationBadge value={venue}/>{f.bib?.retracted&&<span className="reference-venue is-danger">已撤稿</span>}{readingLabel&&<span className="reference-venue is-status">{readingLabel}</span>}{displayKeywords.length>0&&<span className="reference-keywords">{displayKeywords.slice(0,4).join(' · ')}</span>}{!f.title&&isPdf&&<span className="reference-keywords">论文标题待核对</span>}</span>}
     {variant==='notes'&&<small>{noteKind(f.name)} · {f.modifiedAt.slice(0,10)}{f.tags.length>0?` · ${f.tags.join(' · ')}`:''}</small>}
     {variant==='files'&&!isPdf&&f.tags.length>0&&<small>{f.tags.join(' · ')}</small>}
     {variant==='papers'&&status&&<ProcessingBadge status={status} enabled={processing?.snapshot?.settings.enabled}/>}
     {match&&<SearchExcerpt match={match}/>}
    </span>
    <span className="reference-open">{f.missing?'失联':variant==='files'?<><FolderOpen size={14}/>打开</>:<><BookOpenText size={14}/>阅读</>}</span>
   </button>{processing?.snapshot?.settings.enabled&&canRetryReading(status)&&<button className="reference-retry" disabled={processing.busy} title={status?.error} aria-label={`重试处理 ${f.title||f.name}`} onClick={()=>void processing.enqueue([f.id])}>重试</button>}{onDetails&&<button className="reference-details" aria-label={`查看 ${f.title||f.name}`} title={isPdf?'打开文献卡（框架图、中文摘要与元数据）':'详情、标签与课题关联'} onClick={()=>onDetails(f)}>{isPdf?<><BookMarked size={13}/><span>文献卡</span></>:<><MoreHorizontal size={14}/><span>详情</span></>}</button>}</li>;})}</ol>
  {waiting&&!filtered.length&&<p className="reference-search-status" role="status">{keywords?'正在搜索本地原文与译文…':'正在读取资料…'}</p>}
  {remoteSearch&&currentResult?.error&&<p className="reference-search-status" role="alert">搜索失败，{currentResult.error}<button onClick={()=>setRetry(value=>value+1)}>重试</button></p>}
  {!filtered.length&&!waiting&&!currentResult?.error&&<p className="reference-empty">{variant==='notes'?'没有匹配的笔记与整理。':variant==='files'?'没有匹配的资料。':'没有匹配的文献。'}</p>}
 </div>;
}
