import { workspaceLocal as localStorage } from '../workspaceScope';
import {publication,PublicationBadge} from './PublicationBadge';
import {useCallback,useEffect,useId,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {useMediaQuery} from '../useMediaQuery';
import {useDialogFocus} from './useDialogFocus';
import {moveTabFocus} from './tabFocus';
import {ArrowLeft,Star,BookMarked,FileText,LoaderCircle,PanelLeftClose,PanelLeftOpen,PenLine,ChevronLeft,ChevronRight,Search,X} from 'lucide-react';
import type {Resource,ResourcePage} from '../../shared/workspace-types';
import {paperTitle} from '../../shared/resource-order';
import {api} from '../api';
import {PaperCardModal,ResourceReader} from './ReadingPanels';
import SearchExcerpt from './SearchExcerpt';
import {useReadingProcessing,readingStatusText} from './ReadingProcessing';
import {type OpenPaperTab,type WorkbenchReadingState} from './workspaceTabs';
import './workbench-dock.css';

type ReaderSearchOptions={
 query:string;topic?:string;all?:boolean;limit:number;
 favorites?:'only'|'show';visible?:boolean;
};

// One request owner for both the quick picker and the reader rail. While typing,
// only keep results within the same scope, and prevent opening stale matches.
function useReaderSearch({query,topic,all=false,limit,favorites,visible=true}:ReaderSearchOptions){
 const [composing,setComposing]=useState(false);
 const [revision,setRevision]=useState(0);
 const retry=useCallback(()=>setRevision(v=>v+1),[]);
 const term=query.trim();
 const scope=JSON.stringify([topic,all,favorites]);
 const key=JSON.stringify([scope,term,limit,revision]);
 const [result,setResult]=useState<{key:string;scope:string;term:string;page?:ResourcePage;error?:string}>();
 useEffect(()=>{
  if(!visible||composing)return;
  const controller=new AbortController();
  const timer=setTimeout(async()=>{
   const params=new URLSearchParams({limit:String(limit),offset:'0',deduplicate:'true'});
   if(!all)params.set('group','paper');
   if(topic)params.set('topicId',topic);
   if(favorites)params.set('favorites',favorites);
   if(term)params.set('q',term);
   try{
    const page=await api<ResourcePage>('/api/workspace/resources?'+params,{signal:controller.signal,timeoutMs:30000});
    if(!controller.signal.aborted)setResult({key,scope,term,page});
   }catch(error){
    if(!controller.signal.aborted)setResult({key,scope,term,error:(error as Error).message||'无法读取资料。'});
   }
  },term?160:0);
  return()=>{clearTimeout(timer);controller.abort();};
 },[visible,composing,key,scope,term,topic,all,limit,favorites]);
 const page=result?.scope===scope?result.page:undefined;
 const error=result?.key===key?result.error:undefined;
 const stale=!!page&&result?.term!==term;
 const loading=result?.key!==key;
 // A folder scan publishes its first results asynchronously. Only poll until that scan is done.
 useEffect(()=>{
  if(!visible||composing||loading||!page?.indexing)return;
  const check=()=>{if(!document.hidden)retry();};
  const timer=setTimeout(check,1800);
  document.addEventListener('visibilitychange',check);
  return()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',check);};
 },[visible,composing,loading,page,retry]);
 const items=useMemo(()=>page?.resources.filter(r=>r.kind==='file'&&!r.missing)??[],[page]);
 const more=!!page&&page.total>page.resources.length&&page.resources.length<1000&&(loading||limit<1000);
 const composition={onCompositionStart:()=>setComposing(true),onCompositionEnd:()=>setComposing(false)};
 return {page,items,error,retry,stale,composition,loading,more};
}

export interface SearchSession {query:string;all:boolean;topic?:string;scroll:number;index:number;limit?:number;id?:string}
export function PaperQuickPicker({tabs,topicId,topicTitle,session,onSelect,onClose,onBrowse}:{
 tabs:OpenPaperTab[];topicId?:string;topicTitle?:string;
 session:{current:SearchSession};
 onSelect:(resource:Resource,page?:number)=>void;
 onClose:()=>void;
 onBrowse:(query:string,topic?:string,id?:string)=>void;
}){
 const [query,setQuery]=useState(session.current.query);
 const [all,setAll]=useState(session.current.all);
 const [topic,setTopic]=useState(session.current.topic===topicId?topicId:undefined);
 const [index,setIndex]=useState(session.current.index);
 const [limit,setLimit]=useState(session.current.limit??40);
 const restore=useRef(session.current.id);
 const [detail,setDetail]=useState<Resource>();
 const panel=useDialogFocus<HTMLElement>(onClose,!detail,'.ep-find-input input');
 const resultsId=useId();
 const input=useRef<HTMLInputElement>(null),list=useRef<HTMLDivElement>(null);
 const {page,items,error,retry,stale,composition,loading,more}=useReaderSearch({query,topic,all,limit});
 const recent=!all&&!topic&&!query.trim()?[...tabs].sort((a,b)=>b.openedAt-a.openedAt).map(t=>t.resource):[];
 const rows=recent.length?[...recent,...items.filter(r=>!recent.some(t=>t.id===r.id))]:items;
 const selected=Math.min(index,Math.max(0,rows.length-1));
 const reset=()=>{restore.current=undefined;setIndex(0);setLimit(40);session.current.scroll=0;if(list.current)list.current.scrollTop=0;};
 useLayoutEffect(()=>{input.current?.select();},[]);
 useLayoutEffect(()=>{
  if(page&&!loading&&list.current){
   list.current.scrollTop=session.current.scroll;
   if(restore.current){
    const restored=rows.findIndex(row=>row.id===restore.current);
    setIndex(Math.max(0,restored));
    if(restored>=0)list.current.querySelectorAll('.paper-picker-row')[restored]?.scrollIntoView({block:'nearest'});
    restore.current=undefined;
   }
  }
 },[page,loading]);
 const remember=(i:number)=>{session.current={query,all,topic,index:i,limit,id:rows[i]?.id,scroll:list.current?.scrollTop??0};};
 const open=(r:Resource,i:number)=>{
  remember(i);
  if(/\.pdf$/i.test(r.name))onSelect(r,r.searchMatch?.page);
  else onBrowse(query,topic,r.id);
 };
 return <>
  <div className="paper-picker-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget&&!detail)onClose();}}>
   <section ref={panel} tabIndex={-1} className="paper-picker-card ep-find" role="dialog" aria-modal="true" aria-label="查找本地资料" inert={!!detail} onKeyDown={e=>{
    if(e.nativeEvent.isComposing||e.keyCode===229||detail||stale||!rows.length)return;
    if(e.target!==input.current&&!(e.target as HTMLElement).closest('.paper-picker-item'))return;
    if(e.key==='Enter'&&e.target===input.current){e.preventDefault();open(rows[selected],selected);}
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
     e.preventDefault();
     const i=(selected+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length;
     setIndex(i);
     const item=list.current?.querySelectorAll<HTMLElement>('.paper-picker-item')[i];
     if(e.target!==input.current)item?.focus({preventScroll:true});
     item?.closest('.paper-picker-row')?.scrollIntoView({block:'nearest'});
    }
   }}>
    <div className="ep-find-input">{loading?<LoaderCircle className="spin" size={19}/>:<Search size={19}/>}<input ref={input} {...composition} aria-controls={resultsId} aria-label="搜索本地资料" placeholder={all?'文件名、笔记或文献…':'标题、作者、原文或译文…'} value={query} maxLength={1000} onChange={e=>{reset();setQuery(e.target.value);}}/>
     {query&&<button onClick={()=>{reset();setQuery('');input.current?.focus();}} aria-label="清空搜索"><X size={15}/></button>}
     <button onClick={onClose} aria-label="关闭搜索"><kbd>Esc</kbd></button>
    </div>
    <div className="ep-find-scope">
     <button aria-pressed={!all} onClick={()=>{reset();setAll(false);}}>本地文献</button>
     <button aria-pressed={all} onClick={()=>{reset();setAll(true);}}>全部资料</button>
     {topicId&&<label><input type="checkbox" checked={!!topic} onChange={e=>{reset();setTopic(e.target.checked?topicId:undefined);}}/>仅限 {topicTitle||'当前课题'}</label>}
    </div>
    <div ref={list} id={resultsId} className="paper-picker-list" aria-busy={loading} inert={stale}>
     {rows.map((r,i)=>{
      const pdf=/\.pdf$/i.test(r.name);
      const venue=publication(r);
      return <div key={r.id}>
       {i===0&&recent.length>0&&<div className="paper-picker-group-label">已打开</div>}
       {i===recent.length&&<div className="paper-picker-group-label">{stale?'上次结果':query.trim()?'匹配结果':'资料库'} · {page?.total}</div>}
       <div className={'paper-picker-row'+(i===selected?' is-current':'')}>
        <button className="paper-picker-item" tabIndex={i===selected?0:-1} onClick={()=>open(r,i)} onFocus={()=>setIndex(i)}>
         <FileText size={15}/><span className="paper-picker-item-body"><strong>{pdf?paperTitle(r):r.title||r.name}</strong>
         <span className="ep-find-meta">{pdf&&<PublicationBadge value={venue}/>}<span>{r.titleZh||r.keywords?.slice(0,3).join(' · ')||r.path}</span></span>
         {r.searchMatch&&<SearchExcerpt match={r.searchMatch}/>}</span>
         {query.trim()&&tabs.some(t=>t.resource.id===r.id)&&<small>已打开</small>}
        </button>
        {pdf&&<button className="ep-card-link" tabIndex={i===selected?0:-1} aria-label={`查看 ${paperTitle(r)} 的文献卡`} onClick={()=>{setIndex(i);setDetail(r);}}><BookMarked size={14}/>文献卡</button>}
       </div>
      </div>;
     })}
     {error?<div className="paper-picker-empty is-error" role="alert">{error}<button onClick={retry}>重试</button></div>:
      !rows.length&&<div className="paper-picker-empty" role="status">{page?.indexing?'正在建立文件索引…':loading?'正在查找…':`没有匹配的${all?'资料':'文献'}。${topic?'可取消课题限制。':'可尝试更短的关键词。'}`}</div>}
     {more&&<button className="ep-more" aria-disabled={loading} onClick={()=>{
      if(loading)return;
      remember(selected);setLimit(n=>Math.min(1000,n+40));
     }}>{loading?'正在加载…':'显示更多'}</button>}
    </div>
    <footer><span aria-live="polite">{loading&&rows.length>0?'正在查找…':'↑ ↓ 选择　↵ 打开'}</span><button onClick={()=>onBrowse(query,topic)}>在资料库查看全部资料 →</button></footer>
   </section>
  </div>
  {detail&&<PaperCardModal resource={detail} onClose={()=>setDetail(undefined)} onOpenReader={(r,page)=>{remember(selected);onSelect(r,page);}}/>}
 </>;
}

export interface HeaderReadingTabsProps {
 state:WorkbenchReadingState;
 contextLabel:string;
 inPaperRoute:boolean;
 onFocusContext:()=>void;
 onFocusTab:(id:string)=>void;
 onCloseTab:(id:string)=>Promise<boolean>;
 onCycle:(dir:1|-1)=>void;
}

/** Compact single-row workspace switcher embedded inside .academic-global-header without extra chrome layers. */
export function HeaderReadingTabs({
 state,
 contextLabel,
 inPaperRoute,
 onFocusContext,
 onFocusTab,
 onCloseTab,
 onCycle,
}:HeaderReadingTabsProps){
 const strip=useRef<HTMLDivElement>(null);
 useLayoutEffect(()=>{
  const row=strip.current;
  if(!row)return;
  const reveal=()=>{
   const active=row.querySelector<HTMLElement>('.hdr-tab-wrap.is-active');
   if(!active)return;
   const bounds=row.getBoundingClientRect(),tab=active.getBoundingClientRect();
   if(tab.left<bounds.left)row.scrollLeft+=tab.left-bounds.left;
   else if(tab.right>bounds.right)row.scrollLeft+=tab.right-bounds.right;
  };
  reveal();
  const resize=new ResizeObserver(reveal);
  resize.observe(row);
  return()=>resize.disconnect();
 },[state.activeTabId,state.dockOpen,state.tabs.length]);
 async function closeTab(id:string,index:number){
  const fallback=strip.current?.closest('header')?.querySelector<HTMLElement>('.ep-find-launch');
  if(!await onCloseTab(id))return;
  requestAnimationFrame(()=>{
   const tabs=strip.current?.querySelectorAll<HTMLElement>('[data-switch-tab]');
   (tabs?.[index]??tabs?.[index-1]??fallback)?.focus();
  });
 }
 const dockActive=state.dockOpen&&state.tabs.length>0;
 return (
  <div className="hdr-reading-bar" role="navigation" aria-label="写作与文献切换">
    {dockActive?<button type="button" className="hdr-context-tab" onClick={onFocusContext}
     title={`返回${inPaperRoute?'论文写作':contextLabel}（Alt+\` 快速切换阅读与写作）`}>
     <ArrowLeft size={13}/><span>{inPaperRoute?`写作 · ${contextLabel}`:'返回'+contextLabel}</span>
    </button>:inPaperRoute&&<span className="hdr-context-tab is-active" title={contextLabel}>
     <PenLine size={13}/><span>写作 · {contextLabel}</span>
    </span>}

    {state.tabs.length>0&&<div ref={strip} className="hdr-tab-scroll" role="group" aria-label="已打开的文献" onKeyDown={moveTabFocus}>
    {state.tabs.map((tab,index)=>{
     const id=tab.resource.id;
     const isActive=dockActive&&state.activeTabId===id;
     const label=paperTitle(tab.resource);
     const meta=[label,tab.resource.venue,tab.resource.year?String(tab.resource.year):''].filter(Boolean).join(' · ');
     return (
      <div key={id} className={`hdr-tab-wrap ${isActive?'is-active':''}`}>
       <button
        type="button"
        data-switch-tab
        tabIndex={(state.activeTabId??state.tabs[0].resource.id)===id?0:-1}
        aria-keyshortcuts="Delete"
        onKeyDown={e=>{
         if(e.key==='Delete'&&!e.nativeEvent.isComposing){e.preventDefault();void closeTab(id,index);}
        }}
        aria-pressed={isActive}
        className="hdr-tab-btn"
        onClick={()=>onFocusTab(id)}
        title={meta}
       >
        <FileText size={12}/>
        <span className="hdr-tab-label">{label}</span>
       </button>
       <button
        type="button"
        className="hdr-tab-close"
        aria-label={`关闭 ${label}`}
        title="关闭文献标签（Delete）"
        tabIndex={isActive?0:-1}
        onClick={()=>void closeTab(id,index)}
       >
        <X size={11}/>
       </button>
      </div>
     );
    })}

   </div>}
   {dockActive&&state.tabs.length>1&&<div className="ep-cycle">
    <button aria-label="上一篇文献" title="上一篇文献（Alt+[）" onClick={()=>onCycle(-1)}><ChevronLeft size={15}/></button>
    <button aria-label="下一篇文献" title="下一篇文献（Alt+]）" onClick={()=>onCycle(1)}><ChevronRight size={15}/></button>
   </div>}
  </div>
 );
}

export interface GlobalReaderDockProps {
 jumpId:number;
 state:WorkbenchReadingState;
 topicId?:string;
 onMinimize:()=>void;
 onPickPrimary:(resource:Resource,page?:number)=>void;
 onGuardChange:(guard:(()=>Promise<boolean>)|undefined)=>void;
}

const READER_RAIL_KEY='echopaper:reader-library-rail';
function readRailPref():boolean{
 try{
  const saved=localStorage.getItem(READER_RAIL_KEY);
  if(saved==='0')return false;
  if(saved==='1')return true;
 }catch{/* Optional preference */}
 return typeof window==='undefined'?true:window.innerWidth>=1024;
}

/** Left sibling-paper list inside the reader for rapid topic/library switching and quick card inspection. */
function ReaderLibraryRail({
 visible,activeId,overlay,
 openTabIds,
 topicId,
 onSelect,
 onInspect,
 onCollapse,
}:{
 visible:boolean;
 overlay:boolean;
 activeId:string;
 openTabIds:ReadonlySet<string>;
 topicId?:string;
 onSelect:(resource:Resource,page?:number)=>void;
 onInspect:(resource:Resource)=>void;
 onCollapse:()=>void;
}){
 const [scope,setScope]=useState<'topic'|'library'>(topicId?'topic':'library');
 const [query,setQuery]=useState('');
 const [limit,setLimit]=useState(200);
 const [onlyStars,setOnlyStars]=useState(false);
 const {items,page,loading,error,retry,stale,composition,more}=useReaderSearch({
  visible,query,limit,topic:scope==='topic'?topicId:undefined,favorites:onlyStars?'only':'show',
 });
 const marks=page?.readingList,total=page?.total??0;
 const {snapshot}=useReadingProcessing(visible?items.map(item=>item.id):[]);
 const panel=useDialogFocus<HTMLElement>(onCollapse,overlay&&visible,'input[type="search"]');
 const listRef=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  if(!visible)return;
  window.addEventListener('focus',retry);
  window.addEventListener('echopaper-stars',retry);
  return()=>{window.removeEventListener('focus',retry);window.removeEventListener('echopaper-stars',retry);};
 },[visible,retry]);
 useEffect(()=>{setScope(topicId?'topic':'library');},[topicId]);
 useEffect(()=>{
  setLimit(200);
  if(listRef.current)listRef.current.scrollTop=0;
 },[query,scope,topicId,onlyStars]);
 const hasActive=items.some(item=>item.id===activeId);
 useLayoutEffect(()=>{
  if(!visible||!hasActive||query.trim())return;
  listRef.current?.querySelector<HTMLElement>('[data-active-paper="true"]')?.scrollIntoView({block:'nearest'});
 },[activeId,hasActive,visible,scope,query]);

 return (
  <aside className="reader-library-rail" ref={panel} role={overlay?'dialog':undefined} aria-modal={overlay||undefined} aria-label="同课题与资料库文献列表">
   <header className="reader-rail-head">
    <div className="reader-rail-scope" role="tablist" onKeyDown={moveTabFocus} aria-label="文献列表范围">
     {topicId&&(
      <button type="button" role="tab" tabIndex={scope==='topic'?0:-1} aria-selected={scope==='topic'} onClick={()=>setScope('topic')}>当前课题</button>
     )}
     <button type="button" role="tab" tabIndex={scope==='library'||!topicId?0:-1} aria-selected={scope==='library'||!topicId} onClick={()=>setScope('library')}>资料库</button>
    </div>
    <span className="reader-rail-count" role="status">{loading?'筛选中…':error?'':total+' 篇'}</span>
    <button type="button" className="reader-rail-collapse" onClick={onCollapse} title="收起左侧文献列表" aria-label="收起左侧文献列表">
     <PanelLeftClose size={14}/>
    </button>
   </header>

   <div className="reader-rail-search">
    <Search size={13}/>
    <input
     type="search"
     {...composition}
     value={query}
     onChange={e=>setQuery(e.target.value)}
     placeholder="筛选标题、原文或译文…"
     aria-label="在左侧列表中搜索文献"
    />
    {query&&<button type="button" aria-label="清空筛选" onClick={()=>setQuery('')}><X size={12}/></button>}
   </div>

   <div className="reader-rail-favorites">
    <button type="button" aria-pressed={onlyStars} onClick={()=>setOnlyStars(v=>!v)}
     title={scope==='topic'?'当前课题的重点文献':'资料库收藏，含课题重点文献'}>
     <Star size={13} fill={onlyStars?'currentColor':'none'}/>只看收藏
    </button>
    <span>{scope==='topic'?'当前课题':'资料库'}</span>
   </div>
   {page?.priorityUnavailable&&<small role="status">部分收藏记录暂不可用</small>}
   <div className="reader-rail-list" ref={listRef} aria-busy={loading} inert={stale}>
    {loading&&items.length===0?(
     <div className="reader-rail-empty"><LoaderCircle size={14} className="spin"/>正在加载文献…</div>
    ):error?(
     <div className="reader-rail-empty is-error" role="alert">{error}<button onClick={retry}>重试</button></div>
    ):items.length===0?(
     <div className="reader-rail-empty">{page?.indexing?'正在建立文件索引…':query.trim()?'未找到匹配文献':onlyStars?'当前范围暂无可读的收藏文献':'当前范围暂无 PDF 文献'}</div>
    ):(
     items.map((item,idx)=>{
      const status=snapshot?.statuses[item.id];
      const isCurrent=item.id===activeId;
      const isOpen=openTabIds.has(item.id);
      const keywords=(item.keywords?.length?item.keywords:item.tags).slice(0,3).join(' · ').replace(/&amp;/g,'&');
      const venue=publication(item);
      return (
       <div key={item.id} className={`reader-rail-row ${isCurrent?'is-active':''}`} data-active-paper={isCurrent?'true':undefined}>
        <button
         type="button"
         className="reader-rail-item"
         aria-current={isCurrent?'page':undefined}
         onClick={()=>onSelect(item,item.searchMatch?.page)}
         title={[paperTitle(item),item.titleZh,venue.full,keywords].filter(Boolean).join('\n')}
        >
         <span className="reader-rail-index">
          <span className={`reader-rail-num${status?.stage==='complete'?' is-cached':''}`} title={status?readingStatusText(status,snapshot?.settings.enabled):undefined}>{marks?.[item.id]?.number??idx+1}</span>
          {marks?.[item.id]?.starred&&<Star size={12} fill="currentColor" role="img" aria-label="已收藏"/>}
         </span>
         <span className="reader-rail-body">
          <strong>{paperTitle(item)}</strong>
          {item.titleZh&&<span className="reader-rail-zh">{item.titleZh}</span>}
          <span className="reader-rail-meta">
           <PublicationBadge value={venue}/>
           {keywords&&<span className="reader-rail-keywords">{keywords}</span>}
           {item.searchMatch?.page&&<span className="reader-rail-tag">p.{item.searchMatch.page}</span>}
           {!isCurrent&&isOpen&&<span className="reader-rail-tag">已打开</span>}
          </span>
          {item.searchMatch&&<SearchExcerpt match={item.searchMatch}/>}
         </span>
        </button>
        <button
         type="button"
         className="reader-rail-card-btn"
         title="查看文献卡（框架图与中文摘要）"
         aria-label={`查看 ${paperTitle(item)} 的文献卡`}
         onClick={e=>{e.stopPropagation();onInspect(item);}}
        >
         <BookMarked size={13}/>
        </button>
       </div>
      );
     })
    )}
    {more&&<button className="ep-rail-more" aria-disabled={loading}
     onClick={()=>{if(!loading)setLimit(n=>Math.min(1000,n+200));}}>{loading?'正在加载…':`显示更多文献（${items.length} / ${total}）`}</button>}
   </div>
  </aside>
 );
}

export function GlobalReaderDock({
 jumpId,state,
 topicId,
 onMinimize,
 onPickPrimary,
 onGuardChange,
}:GlobalReaderDockProps){
 const compact=useMediaQuery('(max-width: 900px)');
 const [railPref,setRailPref]=useState(readRailPref);
 const [overlay,setOverlay]=useState(false);
 const railOpen=compact?overlay:railPref;
 const opener=useRef<HTMLButtonElement>(null);
 const [inspected,setInspected]=useState<Resource>();
 const [everOpened,setEverOpened]=useState(state.dockOpen);
 useEffect(()=>{if(state.dockOpen)setEverOpened(true);},[state.dockOpen]);
 useEffect(()=>{
  if(!compact||!state.dockOpen)setOverlay(false);
 },[compact,state.dockOpen]);
 function toggleRail(){
  if(compact){
   setOverlay(!overlay);
   if(overlay)requestAnimationFrame(()=>opener.current?.focus());
   return;
  }
  setRailPref(!railPref);
  try{localStorage.setItem(READER_RAIL_KEY,railPref?'0':'1');}catch{/* Optional preference */}
 }
 function choosePaper(resource:Resource,page?:number){
  setOverlay(false);
  onPickPrimary(resource,page);
 }
 const openTabIds=useMemo(()=>new Set(state.tabs.map(t=>t.resource.id)),[state.tabs]);
 const leftGuardRef=useRef<(()=>Promise<boolean>)|undefined>(undefined);
 const guardCallbackRef=useRef(onGuardChange);
 guardCallbackRef.current=onGuardChange;

 const activeTab=useMemo(
  ()=>state.tabs.find(tab=>tab.resource.id===state.activeTabId)||state.tabs[0],
  [state.tabs,state.activeTabId],
 );
 useEffect(()=>{
  if(!state.dockOpen||!activeTab){
   guardCallbackRef.current(undefined);
   return;
  }
  guardCallbackRef.current(async()=>{
   if(leftGuardRef.current&&!(await leftGuardRef.current()))return false;
   return true;
  });
  return()=>guardCallbackRef.current(undefined);
 },[state.dockOpen,activeTab?.resource.id]);

 if(!activeTab||(!state.dockOpen&&!everOpened))return null;

 const setLeftGuard=(guard:(()=>Promise<boolean>)|undefined)=>{leftGuardRef.current=guard;};

  return (
   <section className="global-reader-dock" hidden={!state.dockOpen} aria-label={`阅读 · ${paperTitle(activeTab.resource)}`}>
    <div className="dock-reader-layout">
     {compact&&railOpen&&<button type="button" className="reader-rail-backdrop" aria-hidden="true" tabIndex={-1} onClick={toggleRail}/>}
     {railOpen&&(
      <ReaderLibraryRail
       visible={state.dockOpen}
       overlay={compact}
       activeId={activeTab.resource.id}
       openTabIds={openTabIds}
       topicId={topicId}
       onSelect={choosePaper}
       onInspect={setInspected}
       onCollapse={toggleRail}
      />
     )}
     <div className="dock-reader-main" inert={compact&&railOpen}>
      <ResourceReader
       key={`${activeTab.resource.id}:${activeTab.initialPage||activeTab.excerptId?jumpId:'default'}`}
       resource={activeTab.resource}
       visible={state.dockOpen}
       initialPage={activeTab.initialPage}
       excerptId={activeTab.excerptId}
       embedded
       docked
       onClose={onMinimize}
       onGuardChange={setLeftGuard}
       leftActions={!railOpen?(
        <button
         type="button"
         className="reader-icon"
         ref={opener}
         onClick={toggleRail}
         title="展开左侧同课题 / 资料库文献列表"
         aria-label="展开左侧文献列表"
        >
         <PanelLeftOpen size={16}/>
        </button>
       ):undefined}
      />
     </div>
    </div>
    {inspected&&(
     <PaperCardModal
      resource={inspected}
      onClose={()=>setInspected(undefined)}
      onOpenReader={(res,page)=>{setInspected(undefined);choosePaper(res,page);}}
     />
    )}
   </section>
  );
 }
