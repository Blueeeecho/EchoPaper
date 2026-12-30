import { workspaceLocal as localStorage } from '../workspaceScope';
import {moveTabFocus} from './tabFocus';
import {readList,useListMemory} from './directoryVisit';
import {ProcessingControls,useReadingProcessing} from './ReadingProcessing';
import {libraryPathInput} from './libraryPathInput';
import {PaperCardModal,ReadingNotes} from './ReadingPanels';
import {usePdfImport,PdfImportButton,PdfImportFeedback,PdfImportOverlay} from './PdfImport';
import {BatchEnrichButton,BatchEnrichProgress,useBatchEnrich} from './BatchEnrichBar';
import ReferenceList,{type ReferenceListProps} from './ReferenceList';
import {useTopicNotebook} from './useTopicNotebook';
import {lazy,Suspense,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {Check,ChevronLeft,ChevronRight,Download,File,FilePlus,Folder,FolderOpen,FolderPlus,Link,LoaderCircle,Pencil,Plus,Presentation,RefreshCw,RotateCcw,Search,Settings2,Tag,Trash2,X} from 'lucide-react';
import type {FileOperation,ResearchTopic,Resource,ResourcePage,SourceRoot,WorkspaceOverview} from '../../shared/workspace-types';
import {api,json,prettyDate} from '../api';
import HubDialog from './HubDialog';
import {isResourceGroup,resourceGroup,RESOURCE_GROUP_LABELS,type ResourceGroup} from '../../shared/resource-kind';
import './TopicWorkspace.css';
import './Library.css';

const LiteratureSearchPane=lazy(()=>import('./LiteratureSearchPane'));
const pageSize=60;
const noResources:Resource[]=[];
const libraryViews=[['files','本地资料'],['notes','阅读摘录与笔记'],['search','在线检索与导入']] as const;
const libraryGroups=[['paper','本地文献'],['note',RESOURCE_GROUP_LABELS.note],['summary',RESOURCE_GROUP_LABELS.summary],['other',RESOURCE_GROUP_LABELS.other],['','全部文件']] as const;
type LibraryView=typeof libraryViews[number][0];

const bytes=(n:number)=>n<1024?`${n} B`:n<1024**2?`${(n/1024).toFixed(1)} KB`:n<1024**3?`${(n/1024**2).toFixed(1)} MB`:`${(n/1024**3).toFixed(1)} GB`;
// Papers and text open straight into the reader; other files show their details.
const readable=(r:Resource)=>r.kind==='file'&&!r.missing&&/\.(pdf|txt|md|tex|bib)$/i.test(r.name);
const parentPath=(p:string)=>p.includes('/')?p.slice(0,p.lastIndexOf('/')):'';
interface LibraryProps {
 directoryRevision?:number;
 overview?:WorkspaceOverview;
 initialQuery?:string;
 initialResourceId?:string;
 topicId?:string;
 onCreatePresentation:(files:Resource[])=>void;
 onRefresh:()=>Promise<void>;
 onError:(message:string)=>void;
 registerGuard:(guard:(()=>Promise<boolean>)|undefined)=>void;
 onOpenReader:(resource:Resource,initialPage?:number,excerptId?:string)=>void;
}

export default function Library(props:LibraryProps){
 // The hub checks the outgoing editor guard first. A new scope must never
 // inherit the previous topic's page, selected file or presentation sources.
 return <LibraryScope key={props.topicId??''} {...props}/>;
}

function LibraryScope({directoryRevision,overview,initialQuery='',initialResourceId,topicId,onCreatePresentation,onRefresh,onError,registerGuard,onOpenReader}:LibraryProps) {
 const list=useRef<HTMLElement>(null);
 const [previous]=useState(()=>{
  const old=readList('library');
  return old&&old.topicId===topicId&&old.search===(initialQuery||undefined)&&!initialResourceId?old:undefined;
 });
 const importTopic=overview?.topics.find(topic=>topic.id===topicId&&!topic.archived);
 const scopeReady=!topicId||!!importTopic;
 const chooser=typeof window==='undefined'?undefined:(window as Window & {echoPaperDesktop?:{chooseLibraryDirectory:()=>Promise<string|null>}}).echoPaperDesktop?.chooseLibraryDirectory;
 const windows=typeof navigator!=='undefined'&&/Windows/i.test(navigator.userAgent);
 const [roots,setRoots]=useState<SourceRoot[]>(overview?.roots||[]),[rootId,setRootId]=useState(previous?.rootId??''),[folder,setFolder]=useState(previous?.folder??''),[query,setQuery]=useState(previous?.query??initialQuery),[page,setPage]=useState<ResourcePage>(),[offset,setOffset]=useState(previous?.offset??0),[loading,setLoading]=useState(true),[selected,setSelected]=useState<Resource>(),[tags,setTags]=useState(''),[displayTitle,setDisplayTitle]=useState(''),[topicLinks,setTopicLinks]=useState<string[]>([]),[text,setText]=useState('');
 const [pageIdentity,setPageIdentity]=useState<{criteria:string;offset:number;countScope:string}>();
 const [failure,setFailure]=useState<{criteria:string;offset:number;message:string}>();
 const [dialog,setDialog]=useState<'connect'|'root'|'mkdir'|'create-file'|'rename'|'move'|'trash'|'relink'|undefined>(),[label,setLabel]=useState(''),[path,setPath]=useState(''),[newContent,setNewContent]=useState(''),[permission,setPermission]=useState<'read'|'write'>('write'),[destinationRootId,setDestinationRootId]=useState(''),[busy,setBusy]=useState(false),[operations,setOperations]=useState<FileOperation[]>(overview?.operations||[]),[showHistory,setShowHistory]=useState(false);
 const [pptSelection,setPptSelection]=useState<Map<string,Resource>>();
 function togglePptSource(file:Resource){
  if(!pptSelection)return;
  if(!pptSelection.has(file.id)&&pptSelection.size>=200){onError('每份汇报最多可选 200 份材料。');return;}
  const next=new Map(pptSelection);
  if(next.has(file.id))next.delete(file.id);else next.set(file.id,file);
  setPptSelection(next);
 }
 const [dialogError,setDialogError]=useState('');
 const [selectionLoading,setSelectionLoading]=useState(false),[selectionTopics,setSelectionTopics]=useState<ResearchTopic[]>([]),[selectionError,setSelectionError]=useState(''),[linkError,setLinkError]=useState(''),[metadataConflict,setMetadataConflict]=useState<{resource:Resource;topics:ResearchTopic[]}>();
 const [group,setGroup]=useState<ResourceGroup|''>(()=>{
  if(previous)return previous.group;
  if(initialQuery.trim())return '';
  try{const value=localStorage.getItem('echopaper:library-section');return isResourceGroup(value)?value:value==='all'?'':'paper';}catch{return 'paper';}
 });
 const [locationsOpen,setLocationsOpen]=useState(false);
 const [libraryView,setLibraryView]=useState<LibraryView>(()=>{if(previous)return previous.view;try{return !initialQuery.trim()&&!initialResourceId&&localStorage.getItem('echopaper:library-section')==='reading'?'notes':'files';}catch{return 'files';}});
 const [onlineOpened,setOnlineOpened]=useState(libraryView==='search');
 const chooseView=(v:LibraryView)=>{setLibraryView(v);if(v==='search')setOnlineOpened(true);else try{localStorage.setItem('echopaper:library-section',v==='notes'?'reading':group||'all');}catch{}};
 const [compositionBase,setCompositionBase]=useState<string>();
 const queryTerm=compositionBase??query.trim();
 const requestPath=!queryTerm&&rootId&&!group?folder:undefined;
 const countScope=JSON.stringify([topicId,rootId,requestPath,queryTerm]);
 const criteria=JSON.stringify([countScope,group]);
 const matchingPage=pageIdentity?.criteria===criteria?page:undefined;
 const currentPage=pageIdentity?.offset===offset?matchingPage:undefined;
 const groupCounts=pageIdentity?.countScope===countScope?page?.groupCounts:undefined;
 const error=failure?.criteria===criteria&&failure.offset===offset?failure.message:undefined;
 const pendingPage=!currentPage&&!error;
 // Keep the last successful page only within the same folder and filter.
 const visibleOffset=pageIdentity?.criteria===criteria?pageIdentity.offset:offset;
 const loadId=useRef(0),selectionId=useRef(0),listRequest=useRef<AbortController|undefined>(undefined);
 const selectionRequest=useRef<AbortController|undefined>(undefined);
 const currentSelection=useRef<Resource|undefined>(undefined);
 const typing=useRef(false),searchTimer=useRef<number|undefined>(undefined);
 const cancelSelection=useCallback(()=>{
  selectionId.current++;selectionRequest.current?.abort();selectionRequest.current=undefined;
 },[]);
 useEffect(()=>cancelSelection,[cancelSelection]);
 const clearSelection=()=>{
  cancelSelection();currentSelection.current=undefined;setSelected(undefined);
 };
 const chooseGroup=(value:ResourceGroup|'')=>{
  clearSelection();setFolder('');setOffset(0);setGroup(value);
  try{localStorage.setItem('echopaper:library-section',value||'all');}catch{}
 };
 const [fileBase,setFileBase]=useState<Resource>();
 const fileEdited=!!fileBase&&fileBase.id===selected?.id&&(
  displayTitle!==(fileBase.title||'')||tags!==fileBase.tags.join('，')
 );
 const fileEditedRef=useRef(false);
 useLayoutEffect(()=>{currentSelection.current=selected;fileEditedRef.current=fileEdited;},[selected,fileEdited]);
 function acceptResource(next:Resource,sequence?:number){
  const current=currentSelection.current;
  if(!current||current.id!==next.id||next.revision<current.revision||
     (sequence!==undefined&&selectionId.current!==sequence))return;
  currentSelection.current=next;
  setSelected(next);
  if(!fileEditedRef.current){
   setFileBase(next);setDisplayTitle(next.title||'');setTags(next.tags.join('，'));
  }
 }
 const root=roots.find(r=>r.id===rootId),selectedRoot=roots.find(r=>r.id===selected?.rootId);
 const load=useCallback(async()=>{
  if(!scopeReady)return;
  clearTimeout(searchTimer.current);searchTimer.current=undefined;
  listRequest.current?.abort();
  const controller=new AbortController(),seq=++loadId.current;
  listRequest.current=controller;
  setLoading(true);
  setFailure(undefined);
  try{
   const params=new URLSearchParams({offset:String(offset),limit:String(pageSize),deduplicate:'true'});
   if(rootId)params.set('rootId',rootId);
   if(queryTerm)params.set('q',queryTerm);
   if(requestPath!==undefined)params.set('path',requestPath);
   if(topicId)params.set('topicId',topicId);
   if(group)params.set('group',group);
   if(group==='paper'||!group)params.set('favorites','show');
   if(group==='note'||group==='summary')params.set('sort','recent');
   const result=await api<ResourcePage>(`/api/workspace/resources?${params}`,{signal:controller.signal,timeoutMs:30000});
   if(seq!==loadId.current)return;
   if(offset>0&&offset>=result.total){
    setOffset(Math.max(0,Math.floor((result.total-1)/pageSize)*pageSize));
    return;
   }
   setPage(result);setPageIdentity({criteria,offset,countScope});setRoots(result.roots);
  }catch(error){
   if(seq===loadId.current&&!controller.signal.aborted){
    setFailure({criteria,offset,message:(error as Error).message});
   }
  }
  finally{
   if(listRequest.current===controller)listRequest.current=undefined;
   if(seq===loadId.current)setLoading(false);
  }
 },[rootId,requestPath,queryTerm,offset,topicId,group,scopeReady,criteria,countScope]);
 const currentLoad=useRef(load);currentLoad.current=load;
 useListMemory('library',{topicId,search:initialQuery||undefined,query,group,rootId,folder,offset,view:libraryView},
  scopeReady&&(libraryView!=='files'||!!currentPage),list,libraryView==='files'?'.reference-rows':undefined);
 useEffect(()=>{
  if(!scopeReady){setPage(undefined);setPageIdentity(undefined);setPptSelection(undefined);return;}
  if(libraryView!=='files')return;
  if(typing.current&&queryTerm)searchTimer.current=window.setTimeout(()=>void load(),200);
  else void load();
  typing.current=false;
  return()=>{
   clearTimeout(searchTimer.current);searchTimer.current=undefined;
   loadId.current++;listRequest.current?.abort();
  };
 },[load,libraryView,scopeReady,queryTerm,directoryRevision]);
 const scanning=roots.some(r=>r.status==='scanning')||!!page?.indexing;
 useEffect(()=>{
  if(!scopeReady||libraryView!=='files')return;
  const reload=()=>{if(!document.hidden&&!listRequest.current&&searchTimer.current===undefined)void load();};
  const timer=scanning?setInterval(reload,5000):undefined;
  const reloadStars=()=>{if(group==='paper'||!group)void load();};
  window.addEventListener('echopaper-stars',reloadStars);
  window.addEventListener('focus',reload);
  document.addEventListener('visibilitychange',reload);
  return()=>{clearInterval(timer);window.removeEventListener('echopaper-stars',reloadStars);window.removeEventListener('focus',reload);document.removeEventListener('visibilitychange',reload);};
 },[load,libraryView,scanning,scopeReady]);
 useEffect(()=>{if(overview){setRoots(overview.roots);setOperations(overview.operations);}},[overview]);
 async function select(resource:Resource,known=false){
  if(!known){
   if(selected?.id===resource.id&&!selectionError)return;
   if(!await checkCard())return;
  }
  cancelSelection();
  const seq=selectionId.current,controller=new AbortController();
  selectionRequest.current=controller;
  const options={signal:controller.signal,timeoutMs:30000};
  let ready=false;
  setSelectionLoading(true);setSelectionError('');setMetadataConflict(undefined);setFileBase(undefined);
  setSelected(resource);setTags('');setDisplayTitle('');setText('');
  setSelectionTopics(overview?.topics||[]);
  setTopicLinks((overview?.topics||[]).filter(t=>t.resourceIds.includes(resource.id)).map(t=>t.id));
  try{
   const url=`/api/workspace/resources/${encodeURIComponent(resource.id)}`;
   const value=known?resource:await api<Resource>(url,options);
   if(seq!==selectionId.current)return;
   const latest=currentSelection.current;
   const fresh=latest?.id===value.id&&latest.revision>value.revision?latest:value;
   setSelected(fresh);setFileBase(fresh);setTags(fresh.tags.join('，'));setDisplayTitle(fresh.title||'');ready=true;setSelectionLoading(false);
   if(value.kind==='file'&&!value.missing&&/\.(txt|md|tex|bib|csv|json|yaml|yml|py|r)$/i.test(value.name)){
    const doc=await api<{content:string}>(url+'/text',options);
    if(seq===selectionId.current)setText(doc.content);
   }
  }
  catch(e:any){if(seq===selectionId.current){if(!ready)setSelectionError(e.message);onError(e.message);}}
  finally{if(seq===selectionId.current){selectionRequest.current=undefined;setSelectionLoading(false);}}
 }
 useEffect(()=>{
  if(!initialResourceId||!overview||!scopeReady)return;
  clearSelection();
  const controller=new AbortController(),sequence=selectionId.current;
  setLinkError('');
  if(topicId&&!overview.topics.find(t=>t.id===topicId&&!t.archived)?.resourceIds.includes(initialResourceId)){
   setLinkError('指定资料已不属于当前课题。');return;
  }
  void api<Resource>(`/api/workspace/resources/${encodeURIComponent(initialResourceId)}`,{signal:controller.signal,timeoutMs:30000}).then(value=>{
   if(controller.signal.aborted||sequence!==selectionId.current)return;
   const nextGroup=value.kind==='file'?resourceGroup(value.name):'';
   chooseView('files');setOffset(0);setGroup(nextGroup);void select(value,true);
  }).catch((error:Error)=>{if(!controller.signal.aborted&&sequence===selectionId.current)setLinkError(error.message);});
  return()=>controller.abort();
 },[initialResourceId,topicId,!!overview,scopeReady]);
 async function refresh(){await currentLoad.current();const result=await api<{operations:FileOperation[]}>('/api/workspace/operations');setOperations(result.operations);await onRefresh();}
 const locationToggle=useRef<HTMLButtonElement>(null);
 const locationsClose=useRef<HTMLButtonElement>(null);
 const detailClose=useRef<HTMLButtonElement>(null);
 const detailTrigger=useRef<HTMLElement>(null);
 const closeLocations=()=>{setLocationsOpen(false);locationToggle.current?.focus();};
 useEffect(()=>{if(locationsOpen)locationsClose.current?.focus();},[locationsOpen]);
 const chooseLocation=async(id:string,nextFolder='',keepQuery=false)=>{
  if(id===rootId&&folder===nextFolder&&(!query||keepQuery)){if(locationsOpen)closeLocations();return;}
  if(!await checkCard())return;
  if(locationsOpen)closeLocations();
  clearSelection();setRootId(id);setFolder(nextFolder);if(!keepQuery)setQuery('');setOffset(0);
 };
 async function chooseDirectory(){
  if(!chooser)return;
  try{const selectedPath=await chooser();if(selectedPath)setPath(selectedPath);}
  catch{setDialogError('无法打开文件夹选择窗口，请粘贴文件夹路径。');}
 }
 async function openDialog(kind:typeof dialog){
  if(!await checkCard())return;
  setDialogError('');setPath(kind==='rename'?selected?.name||'':kind==='move'?selected?.path||'':kind==='create-file'?`${folder?folder+'/':''}new-note.md`:kind==='mkdir'?`${folder?folder+'/':''}`:kind==='root'?root?.path||'':'');setDestinationRootId(selected?.rootId||rootId||roots[0]?.id||'');setLabel(kind==='root'?root?.label||'':'');setPermission(kind==='root'?root?.permission||'write':'write');setNewContent('');setDialog(kind);}
 const selectingSourcePath=dialog==='connect'||dialog==='root'&&root?.needsRelink;
 async function submit(e:React.FormEvent){e.preventDefault();setDialogError('');setBusy(true);try{
  const inputPath=libraryPathInput(path,!!selectingSourcePath,windows);
  if(dialog==='rename'&&inputPath.includes('/'))throw new Error('重命名只需输入文件名。要更换目录，请使用“移动”。');
  if(dialog==='connect'){const value=await api<SourceRoot>('/api/workspace/roots',json('POST',{path:inputPath,...(label.trim()?{label:label.trim()}:{}),permission}));clearSelection();setRootId(value.id);setFolder('');setOffset(0);}
  else if(dialog==='root'&&root)await api(`/api/workspace/roots/${root.id}`,json('PATCH',{label:label.trim(),permission,expectedRevision:root.revision,...(root.needsRelink?{path:inputPath}:{})}));
  else if(dialog==='relink'&&selected){await api(`/api/workspace/resources/${selected.id}/relink`,json('POST',{rootId:destinationRootId,path:inputPath,expectedRevision:selected.revision}));clearSelection();}
  else {
   let current=selected;if(current&&!current.hash)current=await api<Resource>(`/api/workspace/resources/${current.id}`);
   const request=dialog==='create-file'?{kind:'create-file',rootId,path:inputPath,content:newContent,expectedHash:null}:dialog==='mkdir'?{kind:'mkdir',rootId,path:inputPath}:dialog==='trash'?{kind:'trash',rootId:current?.rootId,resourceId:current?.id,expectedRevision:current?.revision,expectedHash:current?.hash}:{kind:'move',rootId:current?.rootId,resourceId:current?.id,destinationRootId:dialog==='rename'?current?.rootId:destinationRootId,destinationPath:dialog==='rename'?`${parentPath(current?.path||'')?parentPath(current?.path||'')+'/':''}${inputPath}`:inputPath,expectedRevision:current?.revision,expectedHash:current?.hash};
   await api('/api/workspace/operations',json('POST',request));clearSelection();
  }
  setDialog(undefined);await refresh().catch(e=>onError(e.message));
 }catch(e:any){setDialogError(e.message);}finally{setBusy(false);}}
 async function undo(operation:FileOperation){if(!await checkCard())return;setBusy(true);try{await api(`/api/workspace/operations/${operation.id}/undo`,json('POST',{}));clearSelection();await refresh();}catch(e:any){onError(e.message);}finally{setBusy(false);}}
 async function saveMetadata(){
  if(!selected||!fileBase||fileBase.id!==selected.id||busy||selectionLoading||selectionError||metadataConflict)return false;
  setBusy(true);let tagsSaved=false;
  const sequence=selectionId.current;
  try{
   if(fileEdited){
    const value=await api<Resource>(`/api/workspace/resources/${selected.id}`,json('PATCH',{
     ...(displayTitle!==(fileBase.title||'')?{title:displayTitle.trim()||null}:{}),
     ...(tags!==fileBase.tags.join('，')?{tags:tags.split(/[,，]/).map(s=>s.trim()).filter(Boolean)}:{}),
     expectedRevision:fileBase.revision,
    }));
    if(sequence!==selectionId.current)return false;
    const current=currentSelection.current;
    const latest=current?.id===value.id&&current.revision>value.revision?current:value;
    currentSelection.current=latest;
    setSelected(latest);setFileBase(latest);setTags(latest.tags.join('，'));setDisplayTitle(latest.title||'');
   }
   tagsSaved=true;
   const nextTopics=[...selectionTopics];
   for(const topic of selectionTopics){const has=topic.resourceIds.includes(selected.id),next=topicLinks.includes(topic.id);if(has!==next){const updated=await api<ResearchTopic>(`/api/workspace/topics/${topic.id}`,json('PATCH',{resourceIds:next?[...topic.resourceIds,selected.id]:topic.resourceIds.filter(id=>id!==selected.id),expectedRevision:topic.revision}));nextTopics[nextTopics.findIndex(t=>t.id===topic.id)]=updated;if(sequence===selectionId.current)setSelectionTopics([...nextTopics]);}}
   await refresh();return sequence===selectionId.current;
  }catch(e:any){
   onError(`${tagsSaved?'标题与标签已保存，部分课题关联尚未保存。':''}${e.message}`);
   if(e.status===409&&sequence===selectionId.current){try{const [resource,result]=await Promise.all([api<Resource>(`/api/workspace/resources/${selected.id}`),api<{topics:ResearchTopic[]}>('/api/workspace/topics')]);if(sequence===selectionId.current)setMetadataConflict({resource,topics:result.topics});}catch{ /* Keep the editing baseline when disk comparison is unavailable. */ }}
   await onRefresh().catch(()=>{});
  }finally{setBusy(false);}
 }
 function resolveMetadata(useDisk:boolean){
  if(!metadataConflict||!fileBase)return;
  const {resource,topics}=metadataConflict;
  const changedTopics=new Set(selectionTopics.filter(t=>t.resourceIds.includes(resource.id)!==topicLinks.includes(t.id)).map(t=>t.id));
  setSelected(resource);setFileBase(resource);setSelectionTopics(topics);
  if(useDisk||displayTitle===(fileBase.title||''))setDisplayTitle(resource.title||'');
  if(useDisk||tags===fileBase.tags.join('，'))setTags(resource.tags.join('，'));
  setTopicLinks(topics.filter(t=>!useDisk&&changedTopics.has(t.id)?topicLinks.includes(t.id):t.resourceIds.includes(resource.id)).map(t=>t.id));
  setMetadataConflict(undefined);
 }
 async function scan(){if(!rootId)return;try{await api(`/api/workspace/roots/${rootId}/scan`,json('POST',{}));await refresh();}catch(e:any){onError(e.message);}}
 function openResource(resource:Resource){
  if(busy)return;
  if(resource.kind==='directory'&&!resource.missing)void chooseLocation(resource.rootId,resource.path);
  else if(readable(resource))onOpenReader(resource,resource.searchMatch?.page);
  else{detailTrigger.current=document.activeElement as HTMLElement;void select(resource);}
 }
 const libraryPapers=useMemo(()=>(matchingPage?.resources||noResources).filter(resource=>resource.kind==='file'&&/\.pdf$/i.test(resource.name)),[matchingPage?.resources]);
 const processingIds=useMemo(()=>libraryPapers.map(resource=>resource.id),[libraryPapers]);
 const processing=useReadingProcessing(libraryView==='files'&&group==='paper'?processingIds:[]);
 const batchEnrich=useBatchEnrich(libraryPapers,{
  onPaperUpdated:next=>{
   setPage(prev=>prev?{...prev,resources:prev.resources.map(r=>r.id===next.id?next:r)}:prev);
   acceptResource(next);
  },
  onFinished:async()=>{await refresh().catch(()=>{});},
  onError,
 });
 const selectedIsPdf=!!selected&&selected.kind==='file'&&/\.pdf$/i.test(selected.name);
 const detailId=selected&&!selectedIsPdf?selected.id:undefined;
 useEffect(()=>{
  if(detailId&&window.matchMedia('(max-width: 860px)').matches)detailClose.current?.focus();
 },[detailId]);
 async function closeDetails(){
  if(!await mayLeave.current())return;
  clearSelection();
  const trigger=detailTrigger.current;
  requestAnimationFrame(()=>{
   if(trigger?.isConnected)trigger.focus();
   else list.current?.querySelector<HTMLElement>('.reference-search input')?.focus();
  });
 }
 const changeQuery=(value:string)=>{
  if(value===query)return;
  setQuery(value);
  if(compositionBase!==undefined||value.trim()===queryTerm)return;
  typing.current=true;loadId.current++;setOffset(0);
 };
 const [savingStar,setSavingStar]=useState(false);
 async function toggleLibraryStar(file:Resource){
  const mark=matchingPage?.readingList?.[file.id];
  if(pendingPage||savingStar||!mark)return;
  setSavingStar(true);
  try{
   await api('/api/workspace/resources/'+encodeURIComponent(file.id)+'/library-star',
    json('PATCH',{expectedRevision:file.revision,expectedStar:mark.libraryStar??null,starred:!mark.starred}));
   window.dispatchEvent(new Event('echopaper-stars'));
  }catch(error){
   onError((error as Error).message);
   await currentLoad.current();
  }finally{setSavingStar(false);}
 }
 const presentationSelection=useMemo(()=>pptSelection?new Set(pptSelection.keys()):undefined,[pptSelection]);
 const referenceProps:ReferenceListProps={roots,
  ...(!topicId&&(group==='paper'||!group)?{onToggleStar:toggleLibraryStar,starDisabled:loading||pendingPage||savingStar||!matchingPage?.readingList}:{}),
  readingList:matchingPage?.readingList,presentationSelection,onSelectPresentationSource:togglePptSource,
  files:matchingPage?.resources||noResources,variant:group==='paper'?'papers':group==='note'||group==='summary'?'notes':'files',
  processing,onOpen:openResource,onDetails:resource=>{detailTrigger.current=document.activeElement as HTMLElement;void select(resource);},selectedId:selected?.id,
  search:{value:query,onChange:changeQuery,loading:pendingPage,offset:visibleOffset,total:matchingPage?.total??0},
 };
 const importFolder=group?'':folder;
 const rootPath=root?.path.replace(/\\/g,'/')||'';
 const referencesSuffix=`/materials/${importTopic?.id}/参考文献`;
 const topicReferences=!!importTopic&&!importFolder&&(windows?rootPath.toLowerCase().endsWith(referencesSuffix.toLowerCase()):rootPath.endsWith(referencesSuffix));
 const importBlocked=topicId&&!importTopic?'正在读取当前课题…':importTopic?.archived?'恢复课题后可导入 PDF。':rootId&&!root?'正在读取目标目录…':root?.status==='offline'?'目标目录离线，请选择可用目录。':root?.permission==='read'&&!topicReferences?'当前文件位置为只读，请切换到可整理目录或全部位置后导入。':undefined;
 const importer=usePdfImport({
  dropDisabled:!scopeReady||busy||!!dialog||selectedIsPdf||libraryView!=='files',
  target:{...(importTopic?{topicId:importTopic.id,expectedRevision:importTopic.revision}:{}),...(root?{rootId:root.id,directory:importFolder}:{})},
  destination:root?`${root.label}${importFolder?` / ${importFolder}`:''}`:importTopic?`${importTopic.title} / 参考文献`:'资料库 / 参考文献',blocked:importBlocked,
  onImported:async results=>{
   if(results.length&&await checkCard()){
    chooseView('files');if(group&&group!=='paper')chooseGroup('paper');setQuery('');setOffset(0);
    if(rootId&&results.some(result=>result.resource.rootId!==rootId)){clearSelection();setRootId('');setFolder('');}
   }
   await refresh();
  },
 });
 const [pendingClose,setPendingClose]=useState(false);
 const closeResolver=useRef<((leave:boolean)=>void)|undefined>(undefined);
 const cardGuard=useRef<(()=>Promise<boolean>)|undefined>(undefined);
 const registerCardGuard=useCallback((guard:(()=>Promise<boolean>)|undefined)=>{cardGuard.current=guard;},[]);
 const changed=!!selected&&!selectionLoading&&!selectionError&&(
  fileEdited||selectionTopics.some(topic=>topic.resourceIds.includes(selected.id)!==topicLinks.includes(topic.id))
 );
 const mayLeave=useRef<()=>Promise<boolean>>(async()=>true);
 useLayoutEffect(()=>{
  mayLeave.current=async()=>{
   if(busy||dialog||closeResolver.current)return false;
   if(!changed)return true;
   return new Promise<boolean>(resolve=>{closeResolver.current=resolve;setPendingClose(true);});
  };
 },[busy,dialog,changed]);
 const finishClose=(leave:boolean)=>{
  const resolve=closeResolver.current;
  closeResolver.current=undefined;setPendingClose(false);resolve?.(leave);
 };
 const checkCard=useCallback(async()=>{
  if(closeResolver.current)return false;
  if(cardGuard.current&&!await cardGuard.current())return false;
  return mayLeave.current();
 },[]);
 async function switchView(view:typeof libraryView,nextGroup?:typeof group){
  if(view===libraryView&&(nextGroup===undefined||nextGroup===group))return;
  if(!await checkCard())return;
  setLocationsOpen(false);
  chooseView(view);
  if(nextGroup!==undefined)chooseGroup(nextGroup);
  else clearSelection();
 }
 async function startPresentation(){
  if(!await checkCard())return;
  setPptSelection(new Map());
  if(group!=='paper')chooseGroup('paper');
 }
 useEffect(()=>{
  registerGuard(async()=>await importer.waitForIdle()&&await checkCard());
  return()=>registerGuard(undefined);
 },[registerGuard,importer.waitForIdle,checkCard]);
 useEffect(()=>()=>{closeResolver.current?.(false);closeResolver.current=undefined;},[]);
 const cardSequence=selectionId.current;
 useEffect(()=>{
  if(!changed)return;
  const block=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=true;};
  window.addEventListener('beforeunload',block);
  return()=>window.removeEventListener('beforeunload',block);
 },[changed]);
 const libraryTools=<div className="academic-file-toolbar"><button type="button" ref={locationToggle} className="academic-secondary library-locations-toggle" aria-expanded={locationsOpen} aria-controls="library-locations" title={root?.label} onClick={()=>locationsOpen?closeLocations():setLocationsOpen(true)}><FolderOpen size={14}/><span>{root?.label||'文件位置'}</span></button>{group==='paper'&&libraryPapers.length>0&&<BatchEnrichButton enrich={batchEnrich} disabled={importer.busy||pendingPage}/>}<button className="academic-icon" aria-label="刷新资料库" title="刷新" onClick={()=>void refresh().catch(e=>onError(e.message))}><RefreshCw size={16}/></button><button className={`academic-icon ${showHistory?'active':''}`} aria-label="文件操作记录" title="整理与撤销记录" onClick={()=>setShowHistory(!showHistory)}><RotateCcw size={16}/></button>{root&&<><button className="academic-icon" aria-label="重新扫描目录" title="重新扫描目录" disabled={root.needsRelink} onClick={()=>void scan()}><Search size={16}/></button>{root.needsRelink?<button className="academic-secondary" onClick={()=>openDialog('root')}><FolderOpen size={15}/>重新定位来源</button>:<button className="academic-icon" aria-label="连接目录设置" title="目录设置" onClick={()=>openDialog('root')}><Settings2 size={16}/></button>}{root.permission==='write'&&<><button className="academic-secondary" disabled={root.status==='offline'} onClick={()=>openDialog('create-file')}><FilePlus size={15}/>新建文件</button><button className="academic-secondary" disabled={root.status==='offline'} onClick={()=>openDialog('mkdir')}><FolderPlus size={15}/>新建目录</button></>}</>}</div>;
 const unavailable=!scopeReady&&<>
  <div className="academic-page-heading"><h1>资料库</h1></div>
  {overview?<div role="alert" className="academic-inline-error">当前课题不存在或已归档。请切换课题，或选择全部课题查看资料库。
   <button onClick={()=>void onRefresh().catch(e=>onError(e.message))}>重新读取</button>
  </div>:<p role="status">正在读取当前课题…</p>}
 </>;
 const raw=selected?`/api/workspace/resources/${selected.id}/raw`:'';
 const requestedPage=Math.floor(offset/pageSize)+1;
 const pageNumber=pendingPage?requestedPage:Math.floor(visibleOffset/pageSize)+1;
 const resultTotal=matchingPage?.total??0;
 const totalPages=Math.ceil(resultTotal/pageSize);
 const goToPage=(next:number)=>{
  if(pendingPage||!Number.isInteger(next)||next<1||next>totalPages||next===pageNumber)return;
  if(error&&next===requestedPage)void load();
  else setOffset((next-1)*pageSize);
 };
 const empty=!!currentPage&&!currentPage.resources.length&&!error;
 return <section ref={list} className="academic-page academic-library-page topic-workspace-page">
 {unavailable||<><PdfImportOverlay importer={importer}/><div className="academic-page-heading"><div className="library-title">
  <h1>资料库</h1>
  {libraryView==='files'&&<p className="library-destination">{importer.blocked||`可拖入 PDF · 归档到 ${importer.destination}`}</p>}
 </div><div className="library-heading-actions">{libraryView==='files'&&(pptSelection?<><button className="academic-secondary" onClick={()=>setPptSelection(undefined)}>取消选择</button><button className="academic-primary" disabled={!pptSelection.size} onClick={()=>onCreatePresentation([...pptSelection.values()])}><Presentation size={16}/>制作 PPT（{pptSelection.size} 篇）</button></>:<button className="academic-secondary" onClick={()=>void startPresentation()}><Presentation size={16}/>制作 PPT</button>)}<button className="academic-secondary" onClick={()=>openDialog('connect')}><Plus size={16}/>连接文件夹</button><PdfImportButton importer={importer} primary/></div></div>
 <PdfImportFeedback importer={importer} showDestination={false}/>
 <div className="library-view-tabs" role="tablist" aria-label="资料库视图" onKeyDown={moveTabFocus}>
  {libraryViews.map(([view,label])=><button key={view} id={`library-tab-${view}`} type="button" role="tab"
   aria-controls={`library-panel-${view}`} aria-selected={libraryView===view} tabIndex={libraryView===view?0:-1}
   onClick={()=>void switchView(view)}>{label}</button>)}
 </div>
 <div id="library-panel-notes" role="tabpanel" aria-labelledby="library-tab-notes" hidden={libraryView!=='notes'}>
  {libraryView==='notes'&&<ReadingNotes directoryRevision={directoryRevision} topicResourceIds={topicId?importTopic?.resourceIds??[]:undefined} onError={onError} onOpenReader={onOpenReader} onClose={()=>chooseView('files')}/>}
 </div>
 <div id="library-panel-search" role="tabpanel" aria-labelledby="library-tab-search" className="topic-literature ep-online" hidden={libraryView!=='search'}>
  {onlineOpened&&<Suspense fallback={<p className="library-panel-message" role="status">正在打开在线检索…</p>}>
   <LiteratureSearchPane key={importTopic?.id??'all'} onOpen={openResource} topic={importTopic} disabled={importer.busy} onImported={refresh} onError={onError}/>
  </Suspense>}
 </div>
 {linkError&&<p role="alert" className="academic-inline-error">{linkError}</p>}
 <div id="library-panel-files" role="tabpanel" aria-labelledby="library-tab-files" className="library-files-panel" hidden={libraryView!=='files'}>
 <div className="library-document-head">
  <div className="library-group-buttons" role="group" aria-label="文件分类">
   {libraryGroups.map(([value,label])=><button key={value||'all'} type="button" aria-pressed={group===value}
    onClick={()=>void switchView('files',value)}>{label}{value&&groupCounts&&<small>{groupCounts[value]}</small>}</button>)}
  </div>
  <label className="library-group-select">类别 <select value={group} onChange={event=>void switchView('files',event.target.value as typeof group)}>
   {libraryGroups.map(([value,label])=><option key={value||'all'} value={value}>{label}{value&&groupCounts?`（${groupCounts[value]}）`:''}</option>)}
  </select></label>
  {libraryTools}
 </div>
 <div className="academic-library-layout">
 <aside id="library-locations" className="academic-locations" hidden={!locationsOpen} aria-labelledby="library-locations-heading"
  onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();closeLocations();}}}>
  <header><h2 id="library-locations-heading">文件位置</h2><button type="button" ref={locationsClose} aria-label="关闭文件位置" onClick={closeLocations}><X size={16}/></button></header>
  <button type="button" className={!rootId?'active':''} aria-pressed={!rootId} onClick={()=>void chooseLocation('','',true)}><FolderOpen size={16}/>全部位置</button>
  {roots.map(r=><button type="button" key={r.id} className={rootId===r.id?'active':''} aria-pressed={rootId===r.id}
   onClick={()=>void chooseLocation(r.id,'',true)} title={r.path}><Folder size={16}/>
   <span>{r.label}<small>{r.status==='scanning'?'正在建立索引…':r.needsRelink?'需要重新定位':r.status==='offline'?'目录离线':r.status==='error'?'索引失败':`${r.scannedFiles} 项 · ${r.permission==='write'?'可整理':'只读'}`}</small></span>
  </button>)}
  {!roots.length&&<p>连接文件夹后即可检索文件。</p>}
  <p className="academic-location-note">外部目录的原文件不会随工作台备份。</p>
 </aside>
 <div className="academic-file-browser library-reference-browser" data-list-error={!!error&&!matchingPage||undefined}
  onCompositionStart={event=>{
   if((event.target as HTMLElement).matches('.reference-search input'))setCompositionBase(queryTerm);
  }} onCompositionEnd={event=>{
   if(compositionBase===undefined||!(event.target as HTMLElement).matches('.reference-search input'))return;
   const value=(event.target as HTMLInputElement).value;
   setCompositionBase(undefined);setQuery(value);
   if(value.trim()!==compositionBase){typing.current=true;loadId.current++;setOffset(0);}
  }}>
 {group==='paper'&&<BatchEnrichProgress enrich={batchEnrich}/>}
 {!group&&rootId&&!queryTerm&&<div className="academic-file-breadcrumb"><button onClick={()=>void chooseLocation(rootId)}>{root?.label||'全部位置'}</button>{folder.split('/').filter(Boolean).map((part,i,all)=><span key={i}><ChevronRight size={12}/><button onClick={()=>void chooseLocation(rootId,all.slice(0,i+1).join('/'))}>{part}</button></span>)}{scanning&&<small><LoaderCircle size={12} className="spin"/>索引更新中</small>}</div>}
 {(error||root?.error)&&<div className="academic-inline-error" role="alert">{error&&pageNumber!==requestedPage&&`第 ${requestedPage} 页未载入，仍显示第 ${pageNumber} 页。`}{error||root?.error}<button onClick={()=>void load()}>重试</button></div>}
 {showHistory&&<div className="academic-operation-history"><h3>最近整理记录</h3>{operations.length?operations.slice(0,12).map(o=><div key={o.id}><span><strong>{o.kind==='create-file'?'新建文件':o.kind==='mkdir'?'新建目录':o.kind==='move'?'移动 / 重命名':'移至回收站'}</strong><small>{o.source?.path||o.destination?.path||o.label} {o.destination&&o.source?`→ ${o.destination.path}`:''}</small><small>{prettyDate(o.createdAt)} · {o.status==='undone'?'已撤销':o.status==='failed'?'失败':o.status==='interrupted'?'待恢复':'已完成'}</small></span>{o.undoable&&o.status==='applied'&&<button disabled={busy} onClick={()=>void undo(o)}><RotateCcw size={13}/>撤销</button>}{o.recovery&&o.status==='undone'&&<a href={`/api/workspace/operations/${o.id}/recovery`} download><Download size={13}/>下载恢复副本</a>}{o.error&&<small>{o.error}</small>}</div>):<p>尚无文件整理操作。</p>}</div>}
 {libraryView==='files'&&((group==='paper'||!group)&&topicId?<TopicLibraryReferences key={topicId} {...referenceProps} topicId={topicId} onError={onError}/>:<ReferenceList {...referenceProps}/>)}
 {empty&&<div className="library-empty">
  <p role="status">{queryTerm?'没有找到匹配资料':scanning?'正在建立文件索引':root?.status==='offline'?'文件位置离线':!roots.length?'资料库还没有文件':'当前位置没有这一类资料'}</p>
  {queryTerm?<button type="button" className="academic-secondary" onClick={()=>{
   changeQuery('');list.current?.querySelector<HTMLElement>('.reference-search input')?.focus();
  }}>清空搜索</button>:!roots.length&&!scanning&&<button type="button" className="academic-secondary" onClick={()=>void openDialog('connect')}>连接文件夹</button>}
 </div>}
 {group==='paper'&&matchingPage&&matchingPage.resources.length>0&&<ProcessingControls processing={processing} resourceIds={processingIds} pageOnly inactive={pendingPage}/>}
 {totalPages>1&&<nav className="academic-pagination" aria-label="资料分页">
  <button type="button" className="library-page-step" aria-label="上一页" aria-disabled={pendingPage||pageNumber<=1} onClick={()=>goToPage(pageNumber-1)}><ChevronLeft size={16}/><span>上一页</span></button>
  <span role="status">{pendingPage?`正在读取第 ${pageNumber} 页`:`${visibleOffset+1}–${Math.min(visibleOffset+pageSize,resultTotal)} / ${resultTotal}`}</span>
  <button type="button" className="library-page-step" aria-label="下一页" aria-disabled={pendingPage||pageNumber>=totalPages} onClick={()=>goToPage(pageNumber+1)}><span>下一页</span><ChevronRight size={16}/></button>
  {totalPages>2&&<details className="library-page-jump" onKeyDown={event=>{
   if(event.key!=='Escape')return;
   event.currentTarget.open=false;event.currentTarget.querySelector('summary')?.focus();
  }}><summary>跳页</summary><form onSubmit={event=>{
   event.preventDefault();if(pendingPage)return;
   goToPage(Number(new FormData(event.currentTarget).get('page')));
   const details=event.currentTarget.closest('details');
   if(details){details.open=false;details.querySelector('summary')?.focus();}
  }}><label>第 <input key={pageNumber} name="page" aria-label={`页码，共 ${totalPages} 页`} type="number" min={1} max={totalPages} defaultValue={pageNumber} required/> / {totalPages} 页</label>
   <button aria-disabled={pendingPage} type="submit">跳转</button>
  </form></details>}
 </nav>}
 </div>
 {selected&&!selectedIsPdf&&<aside className="academic-resource-detail" aria-labelledby="library-details-heading" onKeyDown={event=>{
  if(event.key==='Escape'&&!event.nativeEvent.isComposing){event.stopPropagation();void closeDetails();}
 }}><header><h2 id="library-details-heading">文件详情</h2><button ref={detailClose} aria-label="关闭文件详情" onClick={()=>void closeDetails()}><X size={17}/></button></header><div className="academic-resource-name">{selected.kind==='directory'?<Folder size={28}/>:<File size={28}/>}<h3>{selected.title||selected.name}</h3>{selected.titleZh&&<p>{selected.titleZh}</p>}<p>{[selected.venue,selected.year].filter(Boolean).join(' ')}{selected.venue||selected.year?' · ':''}{selected.path}</p><small>{selectedRoot?.label} · {bytes(selected.size)}</small></div>{selected.missing?<div className="academic-inline-error">原文件已失联，标签与关联仍保留。<button onClick={()=>openDialog('relink')}>重新定位</button></div>:selected.kind==='file'&&<div className="academic-resource-preview">{/\.(png|jpe?g|webp|gif)$/i.test(selected.name)?<img src={raw} alt={selected.name}/>:text?<pre>{text}</pre>:<p>此格式可下载后使用对应应用查看。</p>}</div>}
 <div className="academic-resource-actions">{selected.kind==='file'&&<button className="academic-primary" disabled={busy} onClick={()=>onOpenReader(selected,selected.searchMatch?.page)}>{selected.missing?'查看与编辑已有笔记':'阅读与笔记'}</button>}{!selected.missing&&<><a className="academic-secondary" href={raw} download={selected.name}><Download size={14}/>下载</a><button className="academic-secondary" onClick={()=>void api(`/api/workspace/resources/${selected.id}/reveal`,json('POST',{})).catch(e=>onError(e.message))}><FolderOpen size={14}/>{typeof navigator!=='undefined'&&/Win/i.test(navigator.userAgent)?'资源管理器':'Finder'}</button></>}{selectedRoot?.permission==='write'&&!selected.missing&&<><button className="academic-secondary" onClick={()=>openDialog('rename')}><Pencil size={14}/>重命名</button><button className="academic-secondary" onClick={()=>openDialog('move')}><Folder size={14}/>移动</button><button className="academic-secondary danger" onClick={()=>openDialog('trash')}><Trash2 size={14}/>移至回收站</button></>}</div>
 {selectionError&&<div className="academic-inline-error" role="alert">详情读取失败：{selectionError}<button onClick={()=>void select(selected)}>重新读取详情</button></div>}
 {metadataConflict&&<div className="academic-metadata-conflict" role="alert"><strong>标题、标签或课题关联已在其他窗口更新</strong><p>当前编辑的标题：{displayTitle||'尚未填写'}</p><p>磁盘标题：{metadataConflict.resource.title||'尚未填写'}</p><p>当前编辑的标签：{tags||'无'}</p><p>磁盘标签：{metadataConflict.resource.tags.join('，')||'无'}</p><p>磁盘关联课题：{metadataConflict.topics.filter(t=>t.resourceIds.includes(selected.id)).map(t=>t.title).join('、')||'无'}</p><div><button className="academic-secondary" onClick={()=>resolveMetadata(true)}>载入磁盘版本</button><button className="academic-secondary" onClick={()=>resolveMetadata(false)}>已比较，继续编辑</button></div></div>}
 <label className="academic-detail-label">显示标题<input maxLength={1000} disabled={selectionLoading||busy||!!selectionError||!!metadataConflict} value={displayTitle} onChange={e=>setDisplayTitle(e.target.value)} placeholder="填写论文原题"/></label>
 <label className="academic-detail-label"><Tag size={14}/>标签<input disabled={selectionLoading||busy||!!selectionError||!!metadataConflict} value={tags} onChange={e=>setTags(e.target.value)} placeholder="用逗号分隔"/></label><fieldset disabled={selectionLoading||busy||!!selectionError||!!metadataConflict} className="academic-topic-links"><legend><Link size={14}/>关联课题</legend>{selectionTopics.filter(t=>!t.archived).map(t=><label className="academic-checkbox" key={t.id}><input type="checkbox" checked={topicLinks.includes(t.id)} onChange={()=>setTopicLinks(values=>values.includes(t.id)?values.filter(id=>id!==t.id):[...values,t.id])}/>{t.title}</label>)}{!selectionTopics.length&&<small>可在“研究课题”中建立课题。</small>}</fieldset><button className="academic-primary" disabled={!changed||busy||selectionLoading||!!selectionError||!!metadataConflict} onClick={()=>void saveMetadata()}>{selectionLoading?<LoaderCircle size={14} className="spin"/>:<Check size={14}/>}{busy?'保存中…':changed?'保存修改':'已保存'}</button>
 </aside>}
 </div>
 </div>
 </>}
 {pendingClose&&<HubDialog title={selectedIsPdf?"保存文献卡修改？":"保存文件信息修改？"} closeDisabled={busy} onClose={()=>finishClose(false)}>
  <p>标题、标签或课题关联有未保存的修改。</p>
  <footer>
   <button disabled={busy} onClick={()=>finishClose(false)}>继续编辑</button>
   <button disabled={busy} onClick={()=>finishClose(true)}>放弃修改</button>
   <button className="academic-primary" disabled={busy||!!metadataConflict} onClick={async()=>finishClose(!!await saveMetadata())}>保存并离开</button>
  </footer>
 </HubDialog>}
 {selected&&selectedIsPdf&&<PaperCardModal
  key={selected.id}
  resource={selected}
  registerGuard={registerCardGuard}
  onClose={async()=>{
   if(!await mayLeave.current()||cardSequence!==selectionId.current)return false;
   const latest=currentSelection.current;
   clearSelection();
   return latest??selected;
  }}
  onOpenReader={onOpenReader}
  onUpdated={next=>{
   if(cardSequence!==selectionId.current||next.id!==currentSelection.current?.id)return;
   acceptResource(next,cardSequence);
   setPage(prev=>prev?{...prev,resources:prev.resources.map(r=>r.id===next.id&&r.revision<=next.revision?next:r)}:prev);
   void refresh().catch(e=>onError(e.message));
  }}
  onError={onError}
  fileTabContent={<div className="paper-card-file-panel">
   <div className="paper-card-file-meta">
    <strong>{selected.name}</strong>
    <small>{selectedRoot?.label} · {selected.path} · {bytes(selected.size)}</small>
   </div>
   {selected.missing&&<div className="academic-inline-error">原文件已失联，标签与关联仍保留。<button onClick={()=>openDialog('relink')}>重新定位</button></div>}
   <div className="academic-resource-actions">
    {!selected.missing&&<button className="academic-secondary" onClick={()=>onCreatePresentation([selected])}><Presentation size={14}/>制作 PPT</button>}
    {!selected.missing&&<><a className="academic-secondary" href={raw} download={selected.name}><Download size={14}/>下载</a><button className="academic-secondary" onClick={()=>void api(`/api/workspace/resources/${selected.id}/reveal`,json('POST',{})).catch(e=>onError(e.message))}><FolderOpen size={14}/>{typeof navigator!=='undefined'&&/Win/i.test(navigator.userAgent)?'资源管理器':'Finder'}</button></>}
    {selectedRoot?.permission==='write'&&!selected.missing&&<><button className="academic-secondary" onClick={()=>openDialog('rename')}><Pencil size={14}/>重命名</button><button className="academic-secondary" onClick={()=>openDialog('move')}><Folder size={14}/>移动</button><button className="academic-secondary danger" onClick={()=>openDialog('trash')}><Trash2 size={14}/>移至回收站</button></>}
   </div>
   {selectionError&&<div className="academic-inline-error" role="alert">详情读取失败：{selectionError}<button onClick={()=>void select(selected)}>重新读取详情</button></div>}
   {metadataConflict&&<div className="academic-metadata-conflict" role="alert"><strong>标题、标签或课题关联已在其他窗口更新</strong><p>当前编辑的标题：{displayTitle||'尚未填写'}</p><p>磁盘标题：{metadataConflict.resource.title||'尚未填写'}</p><p>当前编辑的标签：{tags||'无'}</p><p>磁盘标签：{metadataConflict.resource.tags.join('，')||'无'}</p><p>磁盘关联课题：{metadataConflict.topics.filter(t=>t.resourceIds.includes(selected.id)).map(t=>t.title).join('、')||'无'}</p><div><button className="academic-secondary" onClick={()=>resolveMetadata(true)}>载入磁盘版本</button><button className="academic-secondary" onClick={()=>resolveMetadata(false)}>已比较，继续编辑</button></div></div>}
   <div className="paper-card-file-form">
    <label className="academic-detail-label">显示标题<input maxLength={1000} disabled={selectionLoading||busy||!!selectionError||!!metadataConflict} value={displayTitle} onChange={e=>setDisplayTitle(e.target.value)} placeholder="填写论文原题"/></label>
    <label className="academic-detail-label"><Tag size={14}/>标签<input disabled={selectionLoading||busy||!!selectionError||!!metadataConflict} value={tags} onChange={e=>setTags(e.target.value)} placeholder="用逗号分隔"/></label>
    <fieldset disabled={selectionLoading||busy||!!selectionError||!!metadataConflict} className="academic-topic-links"><legend><Link size={14}/>关联课题</legend>{selectionTopics.filter(t=>!t.archived).map(t=><label className="academic-checkbox" key={t.id}><input type="checkbox" checked={topicLinks.includes(t.id)} onChange={()=>setTopicLinks(values=>values.includes(t.id)?values.filter(id=>id!==t.id):[...values,t.id])}/>{t.title}</label>)}{!selectionTopics.length&&<small>可在“研究课题”中建立课题。</small>}</fieldset>
    <button className="academic-primary" disabled={!changed||busy||selectionLoading||!!selectionError||!!metadataConflict} onClick={()=>void saveMetadata()}>{selectionLoading?<LoaderCircle size={14} className="spin"/>:<Check size={14}/>}{busy?'保存中…':changed?'保存修改':'已保存'}</button>
   </div>
  </div>}
 />}
 {dialog&&<HubDialog title={{connect:'连接学术文件夹',root:root?.needsRelink?'重新定位资料来源':'连接目录设置',mkdir:'新建目录','create-file':'新建文本文件',rename:'重命名原文件',move:'移动原文件',trash:'移至可恢复回收站',relink:'重新定位文件'}[dialog]} onClose={()=>{if(!busy)setDialog(undefined);}}><form onSubmit={submit} className="academic-form">{dialogError&&<p role="alert" className="academic-inline-error">{dialogError}</p>}{['connect','root'].includes(dialog)?<><label>名称<input value={label} onChange={e=>setLabel(e.target.value)} placeholder="例如：论文阅读资料"/></label><label>本机完整路径<input required value={path} disabled={!selectingSourcePath} onChange={e=>setPath(e.target.value)} placeholder={windows?'例如：D:\\文献资料':'例如：/Users/用户名/Documents/文献资料'}/></label>{selectingSourcePath&&chooser&&<button type="button" className="academic-secondary" onClick={()=>void chooseDirectory()}><FolderOpen size={15}/>选择文件夹…</button>}<label>访问权限<select value={permission} onChange={e=>setPermission(e.target.value as 'read'|'write')}><option value="write">读取与整理 · 允许移动、重命名、可恢复删除</option><option value="read">只读 · 仅索引与预览</option></select></label><p className="academic-help">{dialog==='root'&&root?.needsRelink?'请选择原资料文件夹在本机的新位置。已有资料编号和项目关联会保留。':'连接后可以检索和预览所选文件夹中的原文件。'}</p></>:dialog==='trash'?<><p>将“{selected?.name}”移至该目录的工作台回收站。</p><p className="academic-help">可以从整理记录中恢复。恢复时原位置被占用会保留双方文件。</p></>:<>{(dialog==='move'||dialog==='relink')&&<label>目标位置<select required value={destinationRootId} onChange={e=>setDestinationRootId(e.target.value)}>{roots.filter(r=>r.permission==='write'||dialog==='relink').map(r=><option key={r.id} value={r.id}>{r.label}</option>)}</select></label>}<label>{dialog==='rename'?'新名称':'相对于所选目录的路径'}<input required value={path} onChange={e=>setPath(e.target.value)} placeholder={dialog==='mkdir'?'输入新目录名称':'例如：reading/paper.pdf'}/></label>{dialog==='create-file'&&<><label>文件内容<textarea rows={7} value={newContent} onChange={e=>setNewContent(e.target.value)} placeholder="可留空，使用 UTF-8 保存"/></label><p className="academic-help">在所选目录创建原文件。重名不会覆盖，建议使用 .md 或 .txt 扩展名。</p></>}{dialog==='move'&&<p className="academic-help">原位置：{selected?.path}。关联随文件更新，同名文件不会被覆盖。</p>}</>}<footer><button type="button" className="academic-secondary" disabled={busy} onClick={()=>setDialog(undefined)}>取消</button><button className="academic-primary" disabled={busy}>{busy?'操作中…':dialog==='trash'?'移至回收站':'确认'}</button></footer></form></HubDialog>}
 </section>;
}


/** Uses the topic notebook as the shared priority source for both workspaces. */
function TopicLibraryReferences({topicId,onError,...props}:ReferenceListProps&{topicId:string;onError:(message:string)=>void}){
 const {notebook,loaded,saving,loadFailed,update,refresh}=useTopicNotebook(topicId,onError);
 useEffect(()=>{
  if(saving)return;
  const reload=()=>{if(!document.hidden)void refresh().catch(()=>{});};
  window.addEventListener('focus',reload);document.addEventListener('visibilitychange',reload);
  return()=>{window.removeEventListener('focus',reload);document.removeEventListener('visibilitychange',reload);};
 },[refresh,saving]);
 const starred=new Set(notebook.keyRefs.map(reference=>reference.resourceId));
 const toggle=(file:Resource)=>{
  if(!loaded||saving)return;
  void update(current=>({...current,keyRefs:current.keyRefs.some(reference=>reference.resourceId===file.id)?current.keyRefs.filter(reference=>reference.resourceId!==file.id):[...current.keyRefs,{resourceId:file.id,note:'',addedAt:new Date().toISOString()}]}));
 };
 return <>{loadFailed&&<div className="academic-inline-error" role="status">重点文献标记暂不可用。<button onClick={()=>void refresh().catch((error:Error)=>onError(error.message))}>重新读取</button></div>}<ReferenceList {...props} starred={starred} onToggleStar={toggle} starDisabled={!loaded||saving||loadFailed}/></>;
}
