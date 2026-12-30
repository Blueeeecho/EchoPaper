import {portableWorkspace} from '../workspaceScope';
import {pluginMode} from '../workbenchMode';
import {lazy,Suspense,useCallback,useEffect,useTransition,useRef,useState,type MouseEvent} from 'react';
import {ArrowUpRight,FolderOpen,BookOpen,ChevronRight,Files,FolderKanban,Home,LoaderCircle,Presentation,Search,Settings2,ShieldCheck,X,Archive,RefreshCw,FlaskConical,NotebookPen,PanelLeftClose,PanelLeftOpen} from 'lucide-react';
import {modelSettingsTarget,type ModelSettingsTarget} from '../modelSettings';
import {projectDisplayTitle,type Project} from '../../shared/types';
import type {Resource,WorkspaceOverview} from '../../shared/workspace-types';
import type {PresentationSummary} from '../../shared/presentation-types';
import {api,ApiError} from '../api';
import {useToasts} from '../useToasts';
import {academicPath,academicRoute,type AcademicRoute} from './navigation';
import {nextLists,readList} from './directoryVisit';
import {GlobalReaderDock,HeaderReadingTabs,PaperQuickPicker} from './WorkbenchDock';
import {closePaperTab,cyclePaperTab,focusPaperTab,openPaperTab,readWorkbenchReadingState,writeWorkbenchReadingState,type WorkbenchReadingState} from './workspaceTabs';
import HubDialog from './HubDialog';
import {useDialogFocus} from './useDialogFocus';
import {useMediaQuery} from '../useMediaQuery';
import HostTaskDialog from './HostTaskDialog';
import ResearchLaunch from './ResearchLaunch';
import ViewBoundary from './ViewBoundary';
import {readSession,writeSession} from '../workspaceSession';
import {type PaperTopic,researchContextKey,currentResearchTopic,hasResearchScope,hubDataSources,withResearchScope} from './researchContext';
import './academic.css';
import './workflow-shell.css';

const loadNotebook=()=>import('./ResearchNotebook');
const loadDirectory=()=>import('./PaperDirectoryPage');
const loadWriting=()=>import('../App');
const sectionModules={
 home:undefined,
 topics:()=>import('./Topics'),
 experiments:loadNotebook,
 progress:loadNotebook,
 library:()=>import('./Library'),
 presentations:()=>import('./PresentationWorkspace'),
 papers:loadDirectory,
};
const PaperDirectoryPage=lazy(loadDirectory);
const PaperWorkspace=lazy(loadWriting);
const Topics=lazy(sectionModules.topics);
const Library=lazy(sectionModules.library);
const Presentations=lazy(sectionModules.presentations);
const ResearchNotebook=lazy(loadNotebook);
const settingsLabel=pluginMode?'翻译与 OCR':'设置与模型';
const ModelSettings=lazy(()=>import('../components/ModelSettings'));
const Backups=lazy(()=>import('../components/Backups'));
const compactNavigationQuery='(max-width: 1120px)';
const overlayNavigationQuery='(max-width: 720px)';

const items=[['home','研究总览',Home],['topics','问题与选题',FolderKanban],['experiments','实验与结果',FlaskConical],['papers','论文写作',BookOpen],['library','资料库',Files],['progress','工作日历',NotebookPen],['presentations','汇报演示',Presentation]] as const;
const sourceLabels = { overview: '课题与资料', papers: '论文列表', presentations: '汇报列表' };
type HubSource = keyof typeof sourceLabels;
function hubSources(route:AcademicRoute){
 const sources=hubDataSources(route);
 if(portableWorkspace&&route.section==='presentations'&&!route.presentationId)sources.overview=true;
 return sources;
}

export default function AcademicHub(){
 const [route,setRoute]=useState<AcademicRoute>(()=>academicRoute(location.hash)),[overview,setOverview]=useState<WorkspaceOverview>(),[papers,setPapers]=useState<Project[]>([]),[decks,setDecks]=useState<PresentationSummary[]>([]),[settings,setSettings]=useState(false),[settingsTarget,setSettingsTarget]=useState<ModelSettingsTarget>({tab:'assistant'}),[backups,setBackups]=useState(()=>new URLSearchParams(location.search).get('restore')==='1'),[navigationExpanded,setNavigationExpanded]=useState(false);
 const presentationSelection=useRef<Resource[]>([]);
 const [loadErrors, setLoadErrors] = useState<Partial<Record<HubSource, string>>>({});
 const [refreshing,setRefreshing]=useState(false);
 const [papersReady,setPapersReady]=useState(false);
 const [directoryRevision,setDirectoryRevision]=useState(0);
 const [switching,startSwitch]=useTransition();
 const refreshController=useRef<AbortController|undefined>(undefined);
 const [backupBusy,setBackupBusy]=useState(false),[backupGuardPending,setBackupGuardPending]=useState(false);
 const narrowViewport=useMediaQuery(compactNavigationQuery);
 const overlayViewport=useMediaQuery(overlayNavigationQuery);
 const navigationOverlay=navigationExpanded&&overlayViewport;
 const navigationToggle=useRef<HTMLButtonElement>(null);
 const navigationSidebar=useDialogFocus<HTMLElement>(closeNavigation,navigationOverlay&&!settings&&!backups,'[aria-current="page"]');
 const {toasts:messages,notify:report,dismiss:dismissToast}=useToasts();
 const [rememberedTopicId,setRememberedTopicId]=useState<string|undefined>(()=>readSession<{topicId?:string}>(researchContextKey)?.topicId);
 const [paperTopics,setPaperTopics]=useState<PaperTopic[]>();
 useEffect(()=>{if(route.section!=='papers')setPaperTopics(undefined);},[route.section]);
 const syncPaperList=useCallback((items:Project[],links?:PaperTopic[],paperId?:string)=>{
  if(paperId){
   const selected=items.find(p=>p.id===paperId);
   if(selected)setPapers(previous=>previous.some(p=>p.id===paperId)
    ?previous.map(p=>p.id===paperId?selected:p)
    :[...previous,selected]);
  }else{
   setPapers(items);
   setPapersReady(true);
  }
  if(links)setPaperTopics(links);
 },[]);
 const topicIndex=route.section==='papers'&&paperTopics?paperTopics:overview?.topics||[];
 const paperVisit=route.section==='papers'?readList('papers'):undefined;
 const contextId=paperVisit?paperVisit.topicId:rememberedTopicId;
 const activeTopic=currentResearchTopic(route,hasResearchScope(route)?undefined:contextId,topicIndex);
 const effectiveTopicId=route.topicId||activeTopic?.id;
 // With a single live topic, topic-scoped pages open it directly instead of asking the user to pick it.
 const soleTopic=(overview?.topics||[]).filter(t=>!t.archived);
 const scopedTopicId=effectiveTopicId||(!route.allTopics&&soleTopic.length===1?soleTopic[0].id:undefined);
 const routeRef=useRef(route),guard=useRef<(()=>Promise<boolean>)|undefined>(undefined),dockGuard=useRef<(()=>Promise<boolean>)|undefined>(undefined),navigationPending=useRef(false),historyIndex=useRef(0);
 // The URL changes immediately. Keep the previous page painted while the new module loads.
 const showRoute=useCallback((next:AcademicRoute)=>{
  routeRef.current=next;
  startSwitch(()=>setRoute(next));
 },[]);
 const [readingState,setReadingState]=useState<WorkbenchReadingState>(()=>readWorkbenchReadingState());
 const [jumpId,setJumpId]=useState(0);
 const searchSession=useRef<import('./WorkbenchDock').SearchSession>({query:'',all:false,scroll:0,index:0});
 const [pickerOpen,setPickerOpen]=useState(false);
 const readingStateRef=useRef(readingState);readingStateRef.current=readingState;
 const wasReading=useRef(readingState.dockOpen);
 useEffect(()=>{
  writeWorkbenchReadingState(readingState);
  if(wasReading.current&&!readingState.dockOpen)window.dispatchEvent(new Event('echopaper:reader-return'));
  wasReading.current=readingState.dockOpen;
 },[readingState]);
 const registerGuard=useCallback((fn:(()=>Promise<boolean>)|undefined)=>{guard.current=fn;},[]);
 const setDockGuard=useCallback((fn:(()=>Promise<boolean>)|undefined)=>{dockGuard.current=fn;},[]);
 const checkAllGuards=useCallback(async()=>!(guard.current&&!await guard.current())&&!(dockGuard.current&&!await dockGuard.current()),[]);
 const collapseDock=useCallback(()=>setReadingState(s=>s.dockOpen?{...s,dockOpen:false}:s),[]);
 const commitRoute=useCallback((next:AcademicRoute,replace=false)=>{
  const path=academicPath(next);
  if(academicPath(routeRef.current)===path)return;
  const reuse=replace||history.state?.readerOpen===true;
  const index=historyIndex.current+(reuse?0:1);
  const lists=nextLists(routeRef.current,next,history.state?.echopaperLists);
  history[reuse?'replaceState':'pushState']({
   ...history.state,echopaperLists:lists,readerOpen:false,echopaperIndex:index,
  },'',`#${path}`);
  historyIndex.current=index;
  showRoute(next);
 },[showRoute]);
 const restoreHistory=useCallback(()=>{
  const incoming=history.state?.echopaperIndex;
  if(Number.isInteger(incoming)&&incoming!==historyIndex.current)history.go(historyIndex.current-incoming);
  else history.replaceState({...history.state,readerOpen:false,echopaperIndex:historyIndex.current},'',`#${academicPath(routeRef.current)}`);
 },[]);
 const navigate=useCallback(async(path?:string,onApproved?:()=>void)=>{
  if(navigationPending.current)return;
  const requested=academicRoute(path??location.hash);
  const previous=academicPath(routeRef.current);
  const same=academicPath(requested)===previous;
  const historyChanged=()=>academicPath(academicRoute(location.hash))!==previous;
  if(path===undefined&&same)return;
  navigationPending.current=true;
  try{
   const allowed=same
    ? !readingStateRef.current.dockOpen||!dockGuard.current||await dockGuard.current()
    : await checkAllGuards();
   if(!allowed){
    if(historyChanged())restoreHistory();
    return;
   }
   // A second Back or Forward may have moved the browser while a draft was saving.
   if(path===undefined||historyChanged()){
    if(same&&guard.current&&!await guard.current()){restoreHistory();return;}
    const latest=academicRoute(location.hash);
    historyIndex.current=Number.isInteger(history.state?.echopaperIndex)?history.state.echopaperIndex:historyIndex.current+1;
    history.replaceState({...history.state,echopaperIndex:historyIndex.current},'');
    if(academicPath(latest)!==previous){collapseDock();showRoute(latest);}
    return;
   }
   collapseDock();
   onApproved?.();
   if(!same)commitRoute(requested);
  }catch(e:any){
   if(historyChanged())restoreHistory();
   report(e.message);
  }finally{navigationPending.current=false;}
 },[checkAllGuards,collapseDock,commitRoute,report,restoreHistory,showRoute]);
 const paperNavigate=useCallback((path:string,replace=false)=>commitRoute(academicRoute(path),replace),[commitRoute]);
 const sources=hubSources(route);
 const includeResources=route.section==='topics'&&!!route.topicId;
 const refresh = useCallback(async (requireOverview = false) => {
  const sources=hubSources(routeRef.current);
  const directory=routeRef.current.section==='papers'&&!routeRef.current.paperId;
  refreshController.current?.abort();
  if(!Object.values(sources).some(Boolean)){setRefreshing(false);return;}
  const controller=new AbortController();
  refreshController.current=controller;
  setRefreshing(true);
  const load = async <T,>(source: HubSource, url: string, apply: (value: T) => void) => {
   if(!sources[source])return;
   try {
    const value=await api<T>(url,{signal:controller.signal,timeoutMs:12000});
    if(!controller.signal.aborted) {
     apply(value);
     setLoadErrors(errors => errors[source]?{ ...errors, [source]: undefined }:errors);
    }
   } catch (cause) {
    if(controller.signal.aborted)return;
    const error = cause instanceof ApiError&&cause.status===408 ? new Error('读取超时，请重试。')
     : cause instanceof Error ? cause : new Error(String(cause));
    setLoadErrors(errors => ({ ...errors, [source]: error.message }));
    return error;
   }
  };

  const overviewRequest=load<WorkspaceOverview>('overview',includeResources?'/api/workspace/overview':'/api/workspace/overview?resources=0',setOverview);
  void Promise.all([
   overviewRequest,
   load<{projects:Project[];paperTopics?:PaperTopic[]}>('papers',directory?'/api/projects?withTopics=1':'/api/projects',result=>{
    if(directory&&!Array.isArray(result.paperTopics))throw new Error('本地服务未提供论文索引。请重启 EchoPaper 后重试。');
    syncPaperList(result.projects,result.paperTopics);
   }),
   load<{presentations:PresentationSummary[]}>('presentations','/api/presentations',result=>setDecks(result.presentations)),
  ]).then(()=>{if(!controller.signal.aborted)setRefreshing(false);});
  const overviewError=await overviewRequest;
  if(requireOverview&&overviewError)throw overviewError;
 }, [syncPaperList,includeResources]);
 const missingPaper=useCallback((id:string)=>{
  if(routeRef.current.section!=='papers'||routeRef.current.paperId!==id)return;
  report('这篇论文不存在或已移入回收站，已返回论文列表。',true);
  paperNavigate('/papers',true);
 },[paperNavigate,report]);
 const refreshAfterEdit=useCallback(()=>refresh(true),[refresh]);
 useEffect(()=>{const open=(event:Event)=>{setSettingsTarget(modelSettingsTarget(event));setSettings(true);};window.addEventListener('echopaper:open-model-settings',open);return()=>window.removeEventListener('echopaper:open-model-settings',open);},[]);
 useEffect(()=>{void refresh();return()=>refreshController.current?.abort();},[sources.overview,sources.papers,sources.presentations,refresh]);
 useEffect(()=>{
  historyIndex.current=Number.isInteger(history.state?.echopaperIndex)?history.state.echopaperIndex:0;
  history.replaceState({...history.state,echopaperIndex:historyIndex.current},'');
  const changed=()=>void navigate();
  window.addEventListener('hashchange',changed);
  return()=>window.removeEventListener('hashchange',changed);
 },[navigate]);
 // One history step for the whole reading session, independent of tab changes.
 useEffect(()=>{
  if(readingState.dockOpen&&!history.state?.readerOpen){
   history.pushState({...history.state,readerOpen:true,echopaperIndex:++historyIndex.current},'');
  }else if(!readingState.dockOpen&&history.state?.readerOpen)history.back();
 },[readingState.dockOpen]);
 useEffect(()=>{
  const pop=async()=>{
   if(academicPath(academicRoute(location.hash))!==academicPath(routeRef.current))return;
   const open=!!history.state?.readerOpen;
   const state=readingStateRef.current;
   if(!open&&state.dockOpen&&dockGuard.current&&!await dockGuard.current()){history.forward();return;}
   historyIndex.current=history.state?.echopaperIndex??historyIndex.current;
   if(open!==state.dockOpen&&state.tabs.length)setReadingState(s=>({...s,dockOpen:open}));
  };
  window.addEventListener('popstate',pop);
  return()=>window.removeEventListener('popstate',pop);
 },[]);
 const scopedPath=(path:string)=>{
  if(path==='/presentations'&&route.presentationId&&route.sourcePaperId)
   return academicPath({section:'presentations',sourcePaperId:route.sourcePaperId});
  if(path==='/library'&&route.sourceResourceIds?.length){
   const from=readList('library');
   if(from)return academicPath({section:'library',topicId:from.topicId,search:from.search});
  }
  return academicPath(withResearchScope(academicRoute(path),activeTopic?.id));
 };
 const sidebarPath=(path:string)=>{
  if(path==='/topics'&&route.section==='topics')return '/topics';
  if(path==='/'+sidebarSection&&!focus)return academicPath(route);
  return scopedPath(path);
 };
 const navigateTo=(path:string)=>{void navigate(scopedPath(path));};
 const homeNavigate=(path:string)=>{
  const next=academicRoute(path);
  if(!next.topicId&&!next.paperId&&['topics','progress','papers'].includes(next.section)){
   void navigate(academicPath(next),()=>{setRememberedTopicId(undefined);writeSession(researchContextKey,{});});
   return;
  }
  navigateTo(path);
 };
 useEffect(()=>{
  if(hasResearchScope(route)&&!route.topicId){setRememberedTopicId(undefined);writeSession(researchContextKey,{});return;}
  if(route.section==='papers'){
   // The editor uses the actual paper's topic. A list visit retains the user's
   // original scope, including a deliberate choice to browse across topics.
   if(!paperTopics||(!paperVisit&&!route.paperId))return;
   const topicId=paperVisit?paperVisit.topicId:activeTopic?.id;
   setRememberedTopicId(topicId);
   writeSession(researchContextKey,{topicId});
   return;
  }
  if(!route.topicId||!activeTopic)return;setRememberedTopicId(activeTopic.id);writeSession(researchContextKey,{topicId:activeTopic.id});},[activeTopic?.id,route.topicId,route.section,route.paperId,paperTopics,paperVisit?.topicId]);
 async function chooseTopic(id:string){
  const current=routeRef.current;
  const next:AcademicRoute={
   ...current,topicId:id||undefined,
   allTopics:!id&&['experiments','results'].includes(current.section)?true:undefined,
   noteId:undefined,researchEntryId:undefined,entryRevision:undefined,resourceId:undefined,
  };
  await navigate(academicPath(next),()=>{setRememberedTopicId(id||undefined);writeSession(researchContextKey,{topicId:id||undefined});});
 }
 async function openBackups(){
  if(backupGuardPending)return;
  setBackupGuardPending(true);
  try{if(await checkAllGuards())setBackups(true);}catch(error:any){report(error.message);}finally{setBackupGuardPending(false);}
 }
 const guardBackup=async()=>{
  setBackupGuardPending(true);
  try{return await checkAllGuards();}finally{setBackupGuardPending(false);}
 };
 const activePapers=papers.filter(p=>!p.trashed&&!p.archived);
 const dockVisible=readingState.dockOpen&&readingState.tabs.length>0;
 const focus=route.section==='papers'&&!!route.paperId||route.section==='presentations'&&!!route.presentationId;
 const compactNavigation=(focus||dockVisible||narrowViewport)&&!navigationExpanded;
 const sidebarSection=route.section==='results'?'experiments':route.section;
 const title=items.find(([id])=>id===sidebarSection)?.[1]||'研究总览';
 const loadError = (Object.keys(sources) as HubSource[]).filter(source => sources[source]&&loadErrors[source])
  .map(source => `${sourceLabels[source]}：${loadErrors[source]}`).join('；');
 const needsTopicData=!overview&&sources.overview&&route.section!=='home'&&route.section!=='library';
 const scopeControl=hasResearchScope(route)&&overview&&<div className="research-scope-control"><label>{portableWorkspace?'当前项目':'当前课题'}<select aria-label="切换研究课题范围" value={(route.section==='topics'?route.topicId:['experiments','results'].includes(route.section)?scopedTopicId:effectiveTopicId)||''} onChange={e=>void chooseTopic(e.target.value)}><option value="">{portableWorkspace?'全部项目':'全部课题'}</option>{route.topicId&&!activeTopic&&<option value={route.topicId}>当前课题不可用</option>}{overview.topics.filter(t=>!t.archived).map(t=><option key={t.id} value={t.id}>{t.title}</option>)}</select></label>{portableWorkspace&&activeTopic&&<button type="button" className="academic-icon" title="打开当前项目文件夹" aria-label="打开当前项目文件夹" onClick={()=>void api('/api/workspace/topics/'+encodeURIComponent(activeTopic.id)+'/reveal',{method:'POST'}).catch(error=>report(error.message,true))}><FolderOpen size={16}/></button>}{activeTopic&&route.section!=='topics' &&<button type="button" className="academic-icon" aria-label="查看当前课题" title="查看当前课题" onClick={()=>navigateTo(`/topics?topic=${activeTopic.id}`)}><ArrowUpRight size={16}/></button>}</div>;

 function closeNavigation(){
  setNavigationExpanded(false);
  requestAnimationFrame(()=>navigationToggle.current?.focus());
 }
 function navigateFromSidebar(event:MouseEvent<HTMLAnchorElement>,path:string){
  if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  event.preventDefault();
  void navigate(sidebarPath(path),()=>{
   if(navigationOverlay)closeNavigation();
  });
 }
 function refreshPage(){
  // A directory refresh keeps the editor, scroll position and selection mounted.
  if(route.section==='library'||route.section==='presentations'){
   setDirectoryRevision(value=>value+1);
  }
  void refresh();
 }
 async function reloadPage(){
  try{if(await checkAllGuards())location.reload();}
  catch(error){report(error instanceof Error?error.message:'页面暂时无法刷新。',true);}
 }
 const openReaderTab=useCallback(async(resource:Resource,initialPage?:number,excerptId?:string)=>{
  const current=readingStateRef.current;
  if(current.dockOpen&&current.activeTabId===resource.id&&initialPage===undefined&&!excerptId&&current.tabs.find(t=>t.resource.id===resource.id)?.resource.hash===resource.hash)return;
  if(current.dockOpen&&dockGuard.current&&!await dockGuard.current())return;
  if(initialPage||excerptId)setJumpId(id=>id+1);
  setReadingState(s=>openPaperTab(s,resource,{initialPage,excerptId}));
 },[]);
 const rememberReaderTab=useCallback((resource:Resource)=>{
  setReadingState(s=>openPaperTab(s,resource,{activate:false,openDock:s.dockOpen}));
 },[]);
 const focusWritingOrWork=useCallback(async()=>{
  if(!readingStateRef.current.dockOpen)return;
  if(dockGuard.current&&!await dockGuard.current())return;
  setReadingState(s=>({...s,dockOpen:false}));
 },[]);
 const focusDockTab=useCallback(async(id:string)=>{
  const current=readingStateRef.current;
  if(current.dockOpen&&current.activeTabId===id)return;
  if(current.dockOpen&&dockGuard.current&&!await dockGuard.current())return;
  setReadingState(s=>focusPaperTab(s,id,{openDock:true}));
 },[]);
 const closeDockTab=useCallback(async(id:string)=>{
  const current=readingStateRef.current;
  if(current.dockOpen&&current.activeTabId===id&&dockGuard.current&&!await dockGuard.current())return false;
  setReadingState(s=>closePaperTab(s,id));
  return true;
 },[]);
 const cycle=useCallback(async(dir:1|-1)=>{
  if(dockGuard.current&&!await dockGuard.current())return;
  setReadingState(s=>cyclePaperTab(s,dir));
 },[]);
 useEffect(()=>{
  const onKey=(event:KeyboardEvent)=>{
   if(navigationOverlay||event.isComposing||event.defaultPrevented||document.querySelector('.paper-card-backdrop,.academic-dialog-backdrop,dialog[open],.reader-library-rail[role="dialog"]'))return;
   if(!event.altKey||event.ctrlKey||event.metaKey)return;
   if(pickerOpen&&event.code!=='KeyK')return;
   if(event.code==='KeyK'){
    event.preventDefault();
    setPickerOpen(v=>!v);
    return;
   }
   if(event.code==='Backquote'){
    event.preventDefault();
    const current=readingStateRef.current;
    if(current.dockOpen){void focusWritingOrWork();}
    else if(current.tabs.length>0){setReadingState(s=>({...s,dockOpen:true,activeTabId:s.activeTabId||s.tabs[0].resource.id}));}
    else{setPickerOpen(true);}
    return;
   }
   if(readingStateRef.current.dockOpen&&(event.code==='BracketLeft'||event.code==='BracketRight')){
    if(readingStateRef.current.tabs.length<2)return;
    event.preventDefault();
    const dir=event.code==='BracketRight'?1:-1;
    void cycle(dir);
   }
  };
  window.addEventListener('keydown',onKey);
  return()=>window.removeEventListener('keydown',onKey);
 },[focusWritingOrWork,cycle,pickerOpen,navigationOverlay]);
 const inPaperRoute=route.section==='papers'&&!!route.paperId;
 const writingPaper=papers.find(p=>p.id===route.paperId);
 const writingTitle=inPaperRoute?(writingPaper?projectDisplayTitle(writingPaper):route.paperId!):title;
 useEffect(()=>{document.title=`${dockVisible?'文献阅读':title} · EchoPaper`;},[title,dockVisible]);
 const pageLoading=<p className="academic-page academic-route-loading" role="status"><LoaderCircle className="spin" size={17}/>正在打开{title}…</p>;

 return <div className={`academic-app ${focus?'academic-focus':''} ${compactNavigation?'academic-compact-nav':''}`}>
 {navigationOverlay&&<button type="button" className="academic-nav-backdrop" tabIndex={-1} aria-hidden="true" onClick={closeNavigation}/>}
 <aside className="academic-sidebar" id="academic-navigation" ref={navigationSidebar} role={navigationOverlay?'dialog':undefined} aria-modal={navigationOverlay||undefined} aria-label="研究导航">
  <a href="#/home" className="academic-brand" aria-label="EchoPaper 研究总览" onClick={event=>navigateFromSidebar(event,'/home')}>
   <span className="academic-brand-symbol"><BookOpen size={22}/></span><span><strong>EchoPaper</strong><small>个人学术工作台</small></span>
  </a>
  <div className="academic-nav-label">研究工作空间{navigationOverlay&&<button type="button" className="academic-icon" aria-label="收起研究导航" onClick={closeNavigation}><PanelLeftClose size={17}/></button>}</div>
  <nav aria-label="学术工作台导航">{items.map(([id,name,Icon])=>{
   const count=id==='papers'&&papersReady?activePapers.length:id==='topics'?soleTopic.length:0;
   const prepare=()=>{if(sidebarSection!==id)void sectionModules[id]?.().catch(()=>{});};
   return <a href={`#${sidebarPath('/'+id)}`} key={id} title={name} aria-label={name} aria-current={sidebarSection===id?'page':undefined}
    className={sidebarSection===id?'active':''} onPointerEnter={prepare} onFocus={prepare} onClick={event=>navigateFromSidebar(event,'/'+id)}>
    <Icon size={18}/><span>{name}</span>{count>0&&<small>{count}</small>}
   </a>;
  })}</nav>
  <footer>
   <button type="button" disabled={backupGuardPending} onClick={()=>void openBackups()} aria-label="备份与恢复" title="备份与恢复"><Archive size={17}/><span>备份与恢复</span></button>
   <button type="button" onClick={()=>setSettings(true)} aria-label={settingsLabel} title={settingsLabel}><Settings2 size={17}/><span>{settingsLabel}</span></button>
   <div><i className={loadError?'offline':''}/>{loadError?'部分数据读取失败':'本地工作空间'}<ShieldCheck size={13}/></div>
  </footer>
 </aside>
 <main className="academic-main" inert={navigationOverlay}>
 <header className={`academic-global-header ${dockVisible?'reading-active':''} ${focus?'academic-editor-header':''}`}>
 <div className="academic-location">
 {(focus||dockVisible||narrowViewport)&&<button ref={navigationToggle} type="button" className="academic-icon" aria-label={compactNavigation?'展开研究导航':'收起研究导航'} aria-controls="academic-navigation" aria-expanded={!compactNavigation} onClick={()=>setNavigationExpanded(value=>!value)}>{compactNavigation?<PanelLeftOpen size={17}/>:<PanelLeftClose size={17}/>}</button>}
 {focus?<button type="button" className="academic-hdr-home" onClick={()=>navigateTo(route.section==='papers'?'/papers':'/presentations')} title={`返回${title}列表`}>{title}</button>:dockVisible?null:readingState.tabs.length>0?<strong>{title}</strong>:<div className="academic-breadcrumb"><button onClick={()=>navigateTo('/home')}>研究工作空间</button><ChevronRight size={12}/><strong>{title}</strong></div>}
 </div>
 {!focus&&!dockVisible&&scopeControl}
 {(focus||readingState.tabs.length>0)&&<>
  <HeaderReadingTabs
   state={readingState}
   contextLabel={writingTitle}
   inPaperRoute={inPaperRoute}
   onFocusContext={()=>void focusWritingOrWork()}
   onFocusTab={id=>void focusDockTab(id)}
   onCloseTab={closeDockTab}
   onCycle={dir=>void cycle(dir)}
  />
  {!dockVisible&&route.section==='papers'&&route.paperId&&<button className="academic-paper-to-ppt" aria-label="制作汇报" title="制作汇报" onClick={()=>navigateTo(`/presentations?paper=${encodeURIComponent(route.paperId!)}`)}><Presentation size={15}/><span>制作汇报</span><ArrowUpRight size={13}/></button>}
 </>}
 <button type="button" className="ep-find-launch" aria-label="查找文献和资料" aria-haspopup="dialog" onClick={()=>setPickerOpen(true)} title="查找本地文献、笔记和其他资料（Alt+K）"><Search size={15}/><span>查找文献和资料</span><kbd>{navigator.platform.includes("Mac")?"⌥ K":"Alt K"}</kbd></button>
  {!focus&&!dockVisible&&<button className="academic-icon" aria-label="刷新工作台" title="刷新工作台" disabled={refreshing} onClick={refreshPage}>{refreshing?<LoaderCircle className="spin" size={15}/>:<RefreshCw size={15}/>}</button>}
 </header>
 <div className="academic-content-host">
 <div className="academic-route-host" hidden={dockVisible} inert={switching} aria-busy={switching||undefined}>
 {loadError&&<div className="academic-service-error" role="alert">{loadError}<button disabled={refreshing} onClick={()=>void refresh()}>{refreshing?'读取中…':'重试读取'}</button></div>}
 <ViewBoundary viewKey={academicPath(route)} fallback={<div className="academic-service-error" role="alert">页面未能打开。<button onClick={()=>void reloadPage()}>重新加载页面</button></div>}>
 <Suspense fallback={pageLoading}>
 {needsTopicData?(refreshing||!loadErrors.overview?pageLoading:null):<>
 {route.section==='home'&&<ResearchLaunch overview={overview} papers={papers} loading={(!overview&&!loadErrors.overview)||(!papersReady&&!loadErrors.papers)} onNavigate={homeNavigate} onOpenReader={resource=>void openReaderTab(resource)}/>}
 {(['experiments','results','progress'] as const).includes(route.section as 'experiments'|'results'|'progress')&&<ResearchNotebook key={route.section==='progress'?route.section:
   (route.notebookView==='evidence'||(route.section==='results'&&route.researchEntryId))?'evidence-'+scopedTopicId:academicPath(route)} notebookView={route.notebookView} noteId={route.noteId} section={route.section as 'experiments'|'results'|'progress'} topicId={route.section==='progress'?effectiveTopicId:scopedTopicId} day={route.day} entryId={route.researchEntryId} entryRevision={route.entryRevision} overview={overview} onNavigate={navigateTo} onRefresh={refreshAfterEdit} onError={report} registerGuard={registerGuard}/>}
 {route.section==='topics'&&<Topics initialTopicId={route.topicId} onClearTopic={()=>void chooseTopic('')} overview={overview} papers={papers} decks={decks} onRefresh={refresh} onNavigate={navigateTo} onError={report} registerGuard={registerGuard} onOpenReader={(resource,page)=>void openReaderTab(resource,page)} onRememberPaper={rememberReaderTab}/>}
 {route.section==='library'&&<Library directoryRevision={directoryRevision} key={academicPath(route)} onCreatePresentation={files=>{presentationSelection.current=files;navigateTo(academicPath({section:'presentations',sourceResourceIds:files.map(file=>file.id)}));}} registerGuard={registerGuard} overview={overview} initialQuery={route.search} initialResourceId={route.resourceId} topicId={effectiveTopicId} onRefresh={refresh} onError={report} onOpenReader={(resource,page,excerptId)=>void openReaderTab(resource,page,excerptId)}/>}
 {route.section==='papers'&&<div className="academic-paper-host">
  {!route.paperId
   ? (papersReady&&paperTopics||!loadErrors.papers)&&<PaperDirectoryPage projects={papers} topics={papersReady?paperTopics:undefined} fallback={pageLoading}
      activeTopicId={paperVisit?.topicId??activeTopic?.id}
      onNavigate={navigateTo} onRefresh={refresh} notify={report}
      onPatched={updated=>setPapers(items=>items.map(item=>item.id===updated.id?updated:item))}/>
   : <PaperWorkspace hub={{active:!dockVisible&&!switching&&!navigationOverlay,onMissing:missingPaper,backToDirectory:()=>navigateTo('/papers'),currentTopic:portableWorkspace?activeTopic?.id:undefined,route:{paperId:route.paperId,paperView:route.paperView,paperFile:route.paperFile,paperEvidence:route.paperEvidence,reviewId:route.reviewId},navigate:paperNavigate,registerGuard,onProjectsChange:syncPaperList}}/>}
 </div>}
 {route.section==='presentations'&&<Presentations directoryRevision={directoryRevision} key={route.sourcePaperId??''} sourceResourceIds={route.sourceResourceIds} selectedResources={presentationSelection.current} presentationId={route.presentationId} paperId={route.sourcePaperId} topic={portableWorkspace&&!route.sourcePaperId?activeTopic:undefined} initialStyleId={route.styleId} initialStyleVersion={route.styleVersion} onNavigate={navigateTo} onDirtyGuard={registerGuard} onError={report}/>}
 </>}
 </Suspense>
 </ViewBoundary>
 </div>
 <ViewBoundary viewKey={readingState.activeTabId??''} fallback={<div className="academic-service-error" role="alert">阅读面板未能打开。<button onClick={()=>void focusWritingOrWork()}>返回工作区</button></div>}>
  <GlobalReaderDock jumpId={jumpId} state={readingState} topicId={effectiveTopicId} onMinimize={()=>void focusWritingOrWork()} onPickPrimary={(resource,page)=>void openReaderTab(resource,page)} onGuardChange={setDockGuard}/>
 </ViewBoundary>
 </div>
 </main>
 {pickerOpen&&<PaperQuickPicker session={searchSession} topicTitle={activeTopic?.title} onBrowse={(query,topic,id)=>{
  const path=academicPath({section:'library',search:query.trim()||undefined,topicId:topic,resourceId:id});
  void navigate(path,()=>{setPickerOpen(false);setRememberedTopicId(topic);writeSession(researchContextKey,{topicId:topic});});
 }} tabs={readingState.tabs} topicId={effectiveTopicId} onSelect={(resource,page)=>{setPickerOpen(false);void openReaderTab(resource,page);}} onClose={()=>setPickerOpen(false)}/>}
 {pluginMode&&<HostTaskDialog/>}
 {settings&&<ViewBoundary fallback={<HubDialog title={settingsLabel} onClose={()=>setSettings(false)}><p className="academic-form" role="alert">设置暂时无法打开，请刷新工作台后重试。</p></HubDialog>}>
  <Suspense fallback={<HubDialog title={settingsLabel} onClose={()=>setSettings(false)}><p className="academic-form" role="status">正在打开设置…</p></HubDialog>}>
   <ModelSettings initialTab={settingsTarget.tab} initialOcrEngine={settingsTarget.ocrEngine} onClose={()=>setSettings(false)}/>
  </Suspense>
 </ViewBoundary>}
 {backups&&<HubDialog title="备份与恢复" onClose={()=>{if(!backupBusy)setBackups(false);}} closeDisabled={backupBusy} suspended={backupGuardPending} wide><div className="academic-backups">
  <ViewBoundary fallback={<p role="alert">备份页面暂时无法打开，请刷新工作台后重试。</p>}>
   <Suspense fallback={<p role="status">正在打开备份…</p>}><Backups showHeading={false} onBusyChange={setBackupBusy} beforeBackup={guardBackup} beforeRestore={guardBackup}/></Suspense>
  </ViewBoundary>
 </div></HubDialog>}
 <div className="academic-toast-stack" aria-live="polite">{messages.map(m=><div key={m.id} role="alert"><span>{m.message}</span><button aria-label="关闭通知" onClick={()=>dismissToast(m.id)}><X size={16}/></button></div>)}</div>
 </div>;
}
