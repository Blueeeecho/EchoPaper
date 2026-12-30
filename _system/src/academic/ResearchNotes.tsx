import { workspaceSession as sessionStorage } from '../workspaceScope';
import {useCallback,useEffect,useId,useRef,useState,type ReactNode} from 'react';
import {useMediaQuery} from '../useMediaQuery';
import {createPortal} from 'react-dom';
import {BookMarked,Check,Download,FileText,LoaderCircle,MoreHorizontal,PanelLeftClose,PanelLeftOpen,Pencil,Pin,PinOff,Plus,RefreshCw,RotateCcw,Search,Trash2} from 'lucide-react';
import {orderNotes,type ResearchNoteDocument,type ResearchNoteSummary,type ResearchNoteSection,type ResearchNoteTrashEntry} from '../../shared/research-notes';
import {api,downloadText,json,prettyDate} from '../api';
import AiMarkdown from '../components/StyledMarkdown';
import {chooseNote,draftKey,evidenceSource,noteEndpoint,noteSections,readNotebook,readTrash,recordKey,rememberNote,sameRecord,sectionKey,sectionName,type Located,type RecordRef,type RecordSummary,type TrashItem} from './notebookRecords';
import type {EvidenceSeed} from './ResearchEntries';
import type {NoteTextSelection} from './NoteAssistant';
import ResearchTextEditor from './ResearchTextEditor';
import './research-notes.css';

type SaveGuard=()=>Promise<boolean>;
interface PendingDelete {section:ResearchNoteSection;noteId:string;expectedHash:string;requestId:string}
export interface ResearchNoteAppend {id:string;noteId:string;text:string}
type NoteChange={title:string|null}|{pinned:boolean};
const noteName=(note:Pick<ResearchNoteSummary,'name'|'customTitle'>)=>note.customTitle||note.name.replace(/\.md$/i,'');

export default function ResearchNotes({emptyActions,topicId,section,onGuardChange,onRefresh,onDocumentChange,compact=false,appendRequest,onAppendConsumed,onBusyChange,openRequest,onEvidence,initialNoteId}:{initialNoteId?:string;onEvidence?:(seed:EvidenceSeed)=>void;emptyActions?:HTMLDivElement|null;topicId:string;section:ResearchNoteSection;onGuardChange:(guard:SaveGuard|undefined)=>void;onRefresh:()=>Promise<void>;onDocumentChange?:(document:ResearchNoteDocument|undefined)=>void;compact?:boolean;appendRequest?:ResearchNoteAppend;onAppendConsumed?:(id:string)=>void;onBusyChange?:(busy:boolean)=>void;openRequest?:{id:string;noteId:string}}){
 type Note=Located<ResearchNoteDocument>;
 const isTopicNote=section==='ideation';
 const createSection=isTopicNote?'ideation':'experiments';
 const pendingKey=sectionKey(topicId,createSection)+':pending-create';
 const [notes,setNotes]=useState<RecordSummary[]>([]),[unavailable,setUnavailable]=useState<string[]>([]);
 const noteNames=useRef(new Map<string,string>());noteNames.current=new Map(notes.map(note=>[recordKey(note),note.name]));
 const [document,setDocument]=useState<Note>();
 const documentRef=useRef<Note|undefined>(undefined);
 function showDocument(value:Note|undefined){documentRef.current=value;setDocument(value);}
 const [deleting,setDeleting]=useState(false),[restoring,setRestoring]=useState(false),[trashOpen,setTrashOpen]=useState(false),[trash,setTrash]=useState<TrashItem[]>([]);
 const [pendingDelete,setPendingDelete]=useState<PendingDelete|undefined>(()=>firstPendingDelete()),[lastDeleted,setLastDeleted]=useState<TrashItem>(),[comparison,setComparison]=useState<ResearchNoteDocument>();
 const pendingDeleteRef=useRef<PendingDelete|undefined>(pendingDelete);
 const narrow=useMediaQuery('(max-width: 650px)');
 const [listCollapsed,setListCollapsed]=useState(compact||narrow);
 const label=isTopicNote?'笔记':'记录';
 const listId=useId(),trashId=useId();
 const openList=useRef<HTMLButtonElement>(null),closeList=useRef<HTMLButtonElement>(null);
 const [topicTools,setTopicTools]=useState<HTMLDivElement|null>(null);
 useEffect(()=>{setListCollapsed(compact||narrow);},[compact,narrow]);
 useEffect(()=>{onDocumentChange?.(document);},[document,onDocumentChange]);
 const [notice,setNotice]=useState('');
 const [loading,setLoading]=useState(true),[creating,setCreating]=useState(false),[error,setError]=useState(''),[query,setQuery]=useState('');
 const [organizing,setOrganizing]=useState(false);
 const working=creating||deleting||restoring||organizing;
 useEffect(()=>{onBusyChange?.(working||!!pendingDelete);},[working,pendingDelete,onBusyChange]);
 const editorGuard=useRef<SaveGuard|undefined>(undefined),request=useRef(0),listRequest=useRef(0),alive=useRef(true),actionInFlight=useRef(false);
 const pendingCreate=useRef<{requestId:string;day?:string}|undefined>(undefined);
 const selected=useRef<RecordRef|undefined>(undefined);
 const setEditorGuard=useCallback((guard:SaveGuard|undefined)=>{editorGuard.current=guard;},[]);
 useEffect(()=>{alive.current=true;onGuardChange(async()=>!actionInFlight.current&&!pendingDeleteRef.current&&(!editorGuard.current||await editorGuard.current()));return()=>{alive.current=false;request.current++;listRequest.current++;onGuardChange(undefined);};},[onGuardChange]);
 function remember(note:RecordRef){selected.current=note;rememberNote(topicId,note);}
 async function loadNote(note:RecordRef,preserveError=false){
  const sequence=++request.current;setLoading(true);if(!preserveError)setError('');showDocument(undefined);
  try{
   const value=await api<ResearchNoteDocument>(noteEndpoint(topicId,note.section)+'/'+encodeURIComponent(note.id),{timeoutMs:30000});
   if(alive.current&&sequence===request.current){remember(note);showDocument({...value,section:note.section});}
  }catch(e:any){if(alive.current&&sequence===request.current)setError(e.message);}
  finally{if(alive.current&&sequence===request.current)setLoading(false);}
 }
 async function loadList(){
  const sequence=++listRequest.current;
  let noteSequence=request.current;
  const current=()=>alive.current&&sequence===listRequest.current;
  setLoading(true);setError('');
  try{
   const lists=readNotebook(topicId,section);
   void readTrash(topicId,section).then(entries=>{if(current())setTrash(entries);}).catch(()=>{/* Opening the recycle bin retries this read. */});
   const {notes,loaded,unavailable,errors}=await lists;
   if(!current())return;
   setUnavailable(unavailable);
   let recovered:RecordRef|undefined;
   let available=notes;
   // Creation and deletion were journalled per section before the UI was combined.
   for(const source of loaded){
    const key=sectionKey(topicId,source)+':pending-create';
    try{
     const raw=sessionStorage.getItem(key),pending=raw?JSON.parse(raw):undefined;
     if(pending&&typeof pending.requestId==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(pending.requestId)){
      const value=await api<ResearchNoteDocument>(noteEndpoint(topicId,source),{...json('POST',{requestId:pending.requestId,...(typeof pending.day==='string'?{day:pending.day}:{}),expectedHash:null}),timeoutMs:30000});
      if(!current())return;
      sessionStorage.removeItem(key);
      if(source===createSection)pendingCreate.current=undefined;
      const note={...value,section:source};
      recovered=note;
      available=[note,...available.filter(n=>!sameRecord(n,note))];setNotice('已恢复上次创建的笔记。');
      void onRefresh().catch(()=>{if(alive.current)setError('笔记已恢复，工作台索引暂未刷新。');});
     }
    }catch(e:any){if(!current())return;errors.push('上次新建结果仍待核对。'+e.message);}
    try{
     const pending=readPendingDelete(source);
     if(pending){
      pendingDeleteRef.current=pending;setPendingDelete(pending);
      const entry=await deleteRequest(pending);if(!current())return;
      acknowledgeDelete(entry);noteSequence=++request.current;
      const removed={section:source,id:entry.noteId};
      if(sameRecord(removed,documentRef.current))showDocument(undefined);
      available=available.filter(n=>!sameRecord(n,removed));
     }
    }catch(error:any){if(!current())return;deleteFailed(error);errors.push(error.message);break;}
   }
   setNotes(available);
   if(errors.length)setError(errors.join(' '));
   if(noteSequence!==request.current)return;
   const requested=initialNoteId&&!selected.current?{section,id:initialNoteId}:undefined;
   const next=requested?available.find(n=>sameRecord(n,requested)):chooseNote(topicId,section,sorted(available),recovered||selected.current);
   if(requested&&!next)setError([...errors,'指定记录暂不可用，请在列表中选择其他记录或检查回收站。'].join(' '));
   if(next)await loadNote(next,!!errors.length);else{showDocument(undefined);setLoading(false);}
  }catch(e:any){if(current()){setError(e.message);if(noteSequence===request.current)setLoading(false);}}
 }
 useEffect(()=>{void loadList();},[topicId,section,initialNoteId]);
 useEffect(()=>{if(openRequest)void select({section,id:openRequest.noteId});},[openRequest]);
 async function select(note:RecordRef){
  if(actionInFlight.current||pendingDeleteRef.current||sameRecord(note,document))return;
  if(editorGuard.current&&!await editorGuard.current())return;
  await loadNote(note);
 }
 async function create(){
  if(loading||actionInFlight.current||pendingDeleteRef.current)return;
  actionInFlight.current=true;setCreating(true);setError('');setNotice('');
  try{
   if(editorGuard.current&&!await editorGuard.current())return;
   if(!pendingCreate.current){
    try{const raw=sessionStorage.getItem(pendingKey),saved=raw?JSON.parse(raw):undefined;if(saved&&typeof saved.requestId==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(saved.requestId))pendingCreate.current={requestId:saved.requestId,...(typeof saved.day==='string'?{day:saved.day}:{})};}catch{/* A new request remains protected for this mounted editor. */}
   }
   const input=pendingCreate.current||{requestId:crypto.randomUUID()};pendingCreate.current=input;
   try{sessionStorage.setItem(pendingKey,JSON.stringify(input));}catch{setError('新建请求暂存不可用，请在当前窗口核对创建结果。');}
   const created=await api<ResearchNoteDocument>(noteEndpoint(topicId,createSection),{...json('POST',{...input,expectedHash:null}),timeoutMs:30000});
   pendingCreate.current=undefined;try{sessionStorage.removeItem(pendingKey);}catch{/* The confirmed document is available in the list. */}if(!alive.current)return;
   const note:Note={...created,section:createSection};
   request.current++;listRequest.current++;remember(note);setQuery('');
   setNotes(previous=>[note,...previous.filter(item=>!sameRecord(item,note))]);showDocument(note);setLoading(false);
   void onRefresh().catch(()=>{if(alive.current)setError('记录已创建，工作台索引暂未刷新。');});
  }catch(e:any){if(alive.current)setError(`${e.message} 再次点击新建会核对同一次请求。`);}
  finally{actionInFlight.current=false;if(alive.current)setCreating(false);}
 }
 function firstPendingDelete(){
  for(const source of noteSections(section)){
   try{const pending=readPendingDelete(source);if(pending)return pending;}catch{/* loadList reports unreadable requests. */}
  }
 }
 function clearPendingDelete(){
  const pending=pendingDeleteRef.current;
  if(pending)try{sessionStorage.removeItem(sectionKey(topicId,pending.section)+':pending-delete');}catch{/* Replays are idempotent. */}
  const next=firstPendingDelete();
  pendingDeleteRef.current=next;setPendingDelete(next);
 }
 function readPendingDelete(source:ResearchNoteSection):PendingDelete|undefined{
  const raw=sessionStorage.getItem(sectionKey(topicId,source)+':pending-delete');
  if(!raw)return undefined;
  const value=JSON.parse(raw);
  if(typeof value?.noteId!=='string'||!value.noteId||typeof value.requestId!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(value.requestId)||typeof value.expectedHash!=='string'||!/^[a-f0-9]{64}$/.test(value.expectedHash))throw Error('删除请求暂存无法读取，请在回收站核对原笔记。');
  return {...value,section:source};
 }
 async function refreshTrash(){const entries=await readTrash(topicId,section);if(alive.current)setTrash(entries);return entries;}
 async function deleteRequest(input:PendingDelete):Promise<TrashItem>{
  try{
   const {deletion}=await api<{deletion:ResearchNoteTrashEntry}>(noteEndpoint(topicId,input.section)+'/'+encodeURIComponent(input.noteId),{...json('DELETE',{expectedHash:input.expectedHash,requestId:input.requestId}),timeoutMs:30000});
   return {...deletion,section:input.section};
  }catch(error:any){
   try{const entries=await refreshTrash(),entry=entries.find(item=>item.section===input.section&&item.id===input.requestId);if(entry?.status==='applied')return entry;if(entry)error.deletion=entry;}catch{/* Preserve the confirmed intent until its outcome is known. */}
   throw error;
  }
 }
 function deleteFailed(error:any){
  const entry:ResearchNoteTrashEntry|undefined=error.deletion||error.data?.deletion;
  if(entry?.status==='failed'||entry?.status==='undone'||!entry&&error.status>=400&&error.status<500&&error.status!==408&&!error.data?.uncertain)clearPendingDelete();
  if(error.data?.current)setComparison(error.data.current);
  setError(`${error.message}${pendingDeleteRef.current?' 删除结果仍待核对，点击“重新读取”继续核对。':''}`);
 }
 function acknowledgeDelete(entry:TrashItem){
  clearPendingDelete();
  // Restoring the original also makes any older or unreadable window draft available again.
  setTrash(previous=>[entry,...previous.filter(item=>!sameRecord(item,entry))]);setLastDeleted(entry);setNotice('已移至回收站。');
 }
 async function remove(note:RecordSummary){
  if(loading||actionInFlight.current||pendingDeleteRef.current)return;
  actionInFlight.current=true;setDeleting(true);setError('');setComparison(undefined);
  try{
   if(editorGuard.current&&!await editorGuard.current())return;
   const current=sameRecord(note,documentRef.current)?documentRef.current!:await api<ResearchNoteDocument>(noteEndpoint(topicId,note.section)+'/'+encodeURIComponent(note.id),{timeoutMs:30000});
   if(!window.confirm(`将“${noteName(current)}”移至回收站？\n可以在回收站中恢复。`))return;
   const input:PendingDelete={section:note.section,noteId:current.id,expectedHash:current.hash,requestId:crypto.randomUUID()};
   pendingDeleteRef.current=input;setPendingDelete(input);try{sessionStorage.setItem(sectionKey(topicId,note.section)+':pending-delete',JSON.stringify(input));}catch{setError('删除请求暂存不可用，请在当前窗口核对操作结果。');}
   const entry=await deleteRequest(input);if(!alive.current)return;
   acknowledgeDelete(entry);request.current++;listRequest.current++;
   const remaining=sorted(notes.filter(item=>!sameRecord(item,note)));setNotes(remaining);
   if(sameRecord(note,documentRef.current)){
    showDocument(undefined);
    if(remaining[0])await loadNote(remaining[0]);else{setLoading(false);setListCollapsed(false);}
   }
   void onRefresh().catch(()=>{if(alive.current)setError('记录已移至回收站，工作台索引暂未刷新。');});
  }catch(error:any){if(alive.current)deleteFailed(error);}
  finally{actionInFlight.current=false;if(alive.current)setDeleting(false);}
 }
 async function restore(entry:TrashItem){
  if(actionInFlight.current||pendingDeleteRef.current)return;
  actionInFlight.current=true;setRestoring(true);setError('');setComparison(undefined);
  try{
   if(editorGuard.current&&!await editorGuard.current())return;
   const endpoint=noteEndpoint(topicId,entry.section);
   let value:ResearchNoteDocument;
   try{value=await api<ResearchNoteDocument>(`${endpoint}/trash/${encodeURIComponent(entry.id)}/restore`,{...json('POST',{expectedHash:entry.hash}),timeoutMs:30000});}
   catch(error){const entries=await refreshTrash();if(entries.find(item=>sameRecord(item,entry))?.status!=='undone')throw error;value=await api<ResearchNoteDocument>(`${endpoint}/${encodeURIComponent(entry.noteId)}`,{timeoutMs:30000});}
   if(!alive.current)return;
   const note={...value,section:entry.section};
   request.current++;listRequest.current++;remember(note);setQuery('');
   setNotes(previous=>[note,...previous.filter(item=>!sameRecord(item,note))]);showDocument(note);setLoading(false);
   setTrash(previous=>previous.map(item=>sameRecord(item,entry)?{...item,status:'undone',undoable:false}:item));setLastDeleted(previous=>sameRecord(entry,previous)?undefined:previous);setNotice('笔记已恢复。');
   void onRefresh().catch(()=>{if(alive.current)setError('笔记已恢复，工作台索引暂未刷新。');});
  }catch(error:any){if(alive.current)setError(`恢复结果需要核对。${error.message}`);}
  finally{actionInFlight.current=false;if(alive.current)setRestoring(false);}
 }
 async function downloadDeleted(entry:TrashItem){
  const endpoint=noteEndpoint(topicId,entry.section);
  try{const value=await api<{content:string;filename:string}>(`${endpoint}/trash/${encodeURIComponent(entry.id)}`,{timeoutMs:30000});downloadText(value.filename,value.content);}catch(error:any){setError(error.message);}
 }

 const activeSection=document?.section;
 const saved=useCallback((value:ResearchNoteDocument)=>{
  if(!activeSection)return;
  const note={...value,section:activeSection},titleChanged=noteNames.current.get(recordKey(note))!==note.name;
  setNotes(previous=>previous.map(item=>sameRecord(item,note)?note:item));
  if(sameRecord(note,documentRef.current))showDocument(note);
  if(value.legacy||titleChanged)void onRefresh().catch(()=>{if(alive.current)setError('记录已保存，课题状态暂未刷新。');});
 },[onRefresh,activeSection]);
 const recycled=trash.filter(item=>item.status==='applied'||item.status==='interrupted');
 async function organize(note:RecordSummary,change:NoteChange){
  if(loading||actionInFlight.current||pendingDeleteRef.current)return false;
  actionInFlight.current=true;setOrganizing(true);setError('');setComparison(undefined);
  try{
   if(editorGuard.current&&!await editorGuard.current())return false;
   const current=sameRecord(note,documentRef.current)?documentRef.current!:note;
   const updated=await api<ResearchNoteDocument>(noteEndpoint(topicId,note.section)+'/'+encodeURIComponent(note.id),{
    ...json('PATCH',{...change,expectedHash:current.hash,expectedMetadataRevision:note.metadataRevision}),timeoutMs:30000,
   });
   if(!alive.current)return false;
   const value={...updated,section:note.section};
   setNotes(previous=>previous.map(item=>sameRecord(item,value)?value:item));
   if(sameRecord(value,documentRef.current))showDocument(value);
   void onRefresh().catch(()=>{if(alive.current)setError('笔记已更新，工作台索引暂未刷新。');});
   return true;
  }catch(e:any){
   if(alive.current){
    setError(e.message);
    if(e.status===409&&e.data?.current)setComparison(e.data.current);
   }
   return false;
  }finally{actionInFlight.current=false;if(alive.current)setOrganizing(false);}
 }
 function sorted(records:RecordSummary[]){
  return orderNotes(records,section);
 }
 const ordered=sorted(notes);
 const filtered=ordered.filter(note=>[note.name,note.filename].some(value=>value?.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())));
 const duplicateTitles=new Set<string>(),seenTitles=new Set<string>();
 for(const note of notes){const title=noteName(note);if(seenTitles.has(title))duplicateTitles.add(title);seenTitles.add(title);}
 function displayName(note:RecordSummary){
  const title=noteName(note);
  return !isTopicNote&&duplicateTitles.has(title)?title+' · '+sectionName(note.section):title;
 }
 function trashName(entry:TrashItem){
  const title=noteName(entry);
  return !isTopicNote&&recycled.some(item=>item.section!==entry.section&&noteName(item)===title)?title+' · '+sectionName(entry.section):title;
 }
 function toggleList(){
  const next=!listCollapsed;
  setListCollapsed(next);
  requestAnimationFrame(()=>(next?openList:closeList).current?.focus());
 }
 function reloadList(){
  void (editorGuard.current?editorGuard.current():Promise.resolve(true)).then(ok=>{if(ok)void loadList();});
 }
 const compactToggle=listCollapsed&&<button ref={openList} type="button" className="academic-icon research-notes-list-toggle"
  title={`展开${label}列表`} aria-label={`展开${label}列表`} aria-expanded={false} aria-controls={listId} onClick={toggleList}><PanelLeftOpen size={17}/></button>;
 const picker=!isTopicNote&&listCollapsed&&notes.length>1&&<select aria-label="切换研究记录" value={document?recordKey(document):''}
  disabled={working||!!pendingDelete} onChange={event=>{const note=notes.find(n=>recordKey(n)===event.target.value);if(note)void select(note);}}>
  <option value="" disabled>选择{label}</option>
  {ordered.map(note=><option key={recordKey(note)} value={recordKey(note)}>{note.pinned?'置顶 · ':''}{displayName(note)}</option>)}
 </select>;
 const compactCreate=listCollapsed&&<button type="button" className="academic-icon" title={`新建${label}`} aria-label={`新建${label}`}
  disabled={loading||working||!!pendingDelete} onClick={()=>void create()}><Plus size={17}/></button>;
 const feedback=<>
   {notice&&<div role="status" className="research-notes-recovered">{notice}{lastDeleted&&<button type="button" className="academic-secondary" disabled={working||!!pendingDelete} onClick={()=>void restore(lastDeleted)}><RotateCcw size={13}/>撤销删除</button>}</div>}
   {unavailable.length>0&&<div role="status" className="research-notes-error"><p>{unavailable.length} 条记录暂不可读，原文件已保留。{unavailable.slice(0,3).join('、')}{unavailable.length>3?'等':''}</p><button type="button" className="academic-secondary" disabled={loading||working} onClick={reloadList}>重新读取</button></div>}
   {error&&<div className="research-notes-error" role="alert"><p>{error}</p><button type="button" className="academic-secondary" disabled={working} onClick={()=>void (editorGuard.current?editorGuard.current():Promise.resolve(true)).then(ok=>{if(ok)void loadList();})}><RefreshCw size={13}/>重新读取</button></div>}
   {comparison&&<details className="research-notes-conflict" open><summary>磁盘当前内容 · {noteName(comparison)}</summary><div className="research-note-markdown"><AiMarkdown noteHighlights text={comparison.content||'（空记录）'}/></div></details>}
   {trashOpen&&<section className="research-notes-trash" id={trashId} aria-label={`${label}回收站`}><header><strong>回收站</strong><button type="button" className="academic-secondary" onClick={()=>setTrashOpen(false)}>收起</button></header>{recycled.length?recycled.map(entry=><article key={recordKey(entry)}><div><strong>{trashName(entry)}</strong><small>{prettyDate(entry.deletedAt)}{entry.status==='interrupted'?' · 待核对':''}</small>{entry.error&&<p>{entry.error}</p>}</div><button type="button" className="academic-secondary" aria-label={`下载回收副本“${trashName(entry)}”`} onClick={()=>void downloadDeleted(entry)}>下载副本</button><button type="button" className="academic-secondary" aria-label={`恢复“${trashName(entry)}”`} disabled={working||!!pendingDelete||!entry.undoable} onClick={()=>void restore(entry)}><RotateCcw size={13}/>恢复</button></article>):<p>回收站为空。</p>}</section>}
 </>;
 if(isTopicNote&&!compact&&emptyActions&&!notes.length&&!document){
  return <>
   {createPortal(<>
    <button type="button" className="academic-icon" title="回收站" aria-label="课题笔记回收站" aria-expanded={trashOpen} aria-controls={trashId} disabled={working} onClick={()=>{
     setTrashOpen(value=>!value);void refreshTrash().catch(error=>setError(error.message));
    }}><Trash2 size={14}/></button>
    <button type="button" className="academic-secondary" disabled={loading||working||!!pendingDelete} onClick={()=>void create()}><Plus size={14}/>{creating?'新建中…':'新建笔记'}</button>
   </>,emptyActions)}
   {feedback}
  </>;
 }
 return <div className={`research-notes-workspace ${listCollapsed?'list-collapsed':''}`}>
  <aside className="research-notes-list" aria-label={`${label}列表`} hidden={listCollapsed&&!isTopicNote}>
   <header>
    {!listCollapsed&&<strong>{label} <small>{notes.length}</small></strong>}
    {isTopicNote&&listCollapsed&&<>{compactToggle}{compactCreate}</>}
    {isTopicNote&&<div className="topic-note-tools" ref={setTopicTools}/>}
    {!listCollapsed&&<button ref={closeList} type="button" className="academic-icon research-notes-list-toggle"
     title={`收起${label}列表`} aria-label={`收起${label}列表`} aria-expanded={true} aria-controls={listId} onClick={toggleList}><PanelLeftClose size={17}/></button>}
   </header>
   <div className="research-notes-list-body" id={listId} hidden={listCollapsed}>
    <div className="research-notes-list-actions">
     <button type="button" className="academic-secondary" disabled={loading||working||!!pendingDelete} onClick={()=>void create()}><Plus size={14}/>{creating?'新建中…':`新建${label}`}</button>
     <button type="button" className="academic-icon" title="刷新记录" aria-label="刷新记录" disabled={loading||working||!!pendingDelete} onClick={reloadList}><RefreshCw size={14}/></button>
    </div>
    {(notes.length>5||!!query)&&<label className="research-notes-search"><Search size={14}/><input aria-label="搜索研究记录" value={query} onChange={event=>setQuery(event.target.value)} placeholder="搜索记录…"/></label>}
    <nav aria-label={`选择${label}`}>{filtered.map(note=>
     <div className="research-note-item" key={recordKey(note)}>
      <button className="research-note-row" type="button" aria-current={sameRecord(note,document)?'page':undefined}
       title={displayName(note)} disabled={working||!!pendingDelete} onClick={()=>void select(note)}>
       <span><strong>{noteName(note)}</strong><small>{!isTopicNote&&duplicateTitles.has(noteName(note))&&sectionName(note.section)+' · '}{note.legacy?'原有内容':prettyDate(note.updatedAt)}</small></span>
      </button>
      <button className="academic-icon research-note-pin" type="button" aria-pressed={note.pinned}
       aria-label={(note.pinned?'取消置顶':'置顶')+'“'+displayName(note)+'”'} title={note.pinned?'取消置顶':'置顶'}
       disabled={loading||working||!!pendingDelete} onClick={()=>void organize(note,{pinned:!note.pinned})}>
       <Pin size={14} fill={note.pinned?'currentColor':'none'}/>
      </button>
     </div>
    )}</nav>
    {!loading&&!notes.length&&<p className="research-notes-list-empty">{section==='ideation'?'新建笔记，持续记录和整理研究思路。':'按日期记录每次方案、观察与结论。'}</p>}
    <footer><button type="button" aria-expanded={trashOpen} aria-controls={trashId} disabled={working} onClick={()=>{
     setTrashOpen(value=>!value);void refreshTrash().catch(error=>setError(error.message));
    }}><Trash2 size={14}/>回收站{recycled.length>0&&<small>{recycled.length}</small>}</button></footer>
   </div>
  </aside>
  <article className="research-notes-document">
   {feedback}
   {loading?<div className="research-notes-empty" role="status"><LoaderCircle size={20} className="spin"/>正在读取记录…</div>:document?<NoteEditor
    key={draftKey(topicId,document)} initial={document} endpoint={noteEndpoint(topicId,document.section)} draftKey={draftKey(topicId,document)}
    onEvidence={onEvidence&&((observation,sourceHash)=>{
     if(sameRecord(document,documentRef.current))onEvidence({title:displayName(document),observation,source:evidenceSource(document),sourceHash});
    })}
    onSaved={saved} onGuardChange={setEditorGuard} listToggle={compactToggle} picker={picker} createButton={isTopicNote?undefined:compactCreate}
    appendRequest={appendRequest} onAppendConsumed={onAppendConsumed} editorLabel={isTopicNote?'课题笔记内容':'Markdown 内容'}
    label={label} onMetadata={change=>organize(document,change)} sidebarTools={isTopicNote?topicTools:undefined} readOnly={working||!!pendingDelete} onDelete={()=>void remove(document)}/>:<>
    {!isTopicNote&&listCollapsed&&<header className="research-notes-document-head">{compactToggle}<strong>{label}</strong></header>}
    <div className="research-notes-empty"><FileText size={24}/><h2>{unavailable.length?'暂无可读取的记录':isTopicNote?'还没有课题笔记':'还没有研究记录'}</h2>
     {!isTopicNote&&listCollapsed&&<button type="button" className="academic-primary" disabled={working||!!pendingDelete} onClick={()=>void create()}><Plus size={15}/>新建{label}</button>}
    </div>
   </>}
  </article>
 </div>;
}

function NoteEditor({initial,onEvidence,endpoint,draftKey,onSaved,onGuardChange,listToggle,picker,createButton,appendRequest,onAppendConsumed,editorLabel,label,sidebarTools,readOnly,onDelete,onMetadata}:{initial:ResearchNoteDocument;onEvidence?:(observation:string,sourceHash:string)=>void;endpoint:string;draftKey:string;onSaved:(value:ResearchNoteDocument)=>void;onGuardChange:(guard:SaveGuard|undefined)=>void;listToggle:ReactNode;picker:ReactNode;createButton:ReactNode;appendRequest?:ResearchNoteAppend;onAppendConsumed?:(id:string)=>void;editorLabel:string;label:string;sidebarTools?:HTMLElement|null;readOnly:boolean;onDelete:()=>void;onMetadata:(change:NoteChange)=>Promise<boolean>}){
 const [content,setContent]=useState(initial.content),[base,setBase]=useState(initial);
 const [saving,setSaving]=useState(false),[error,setError]=useState(''),[draftWarning,setDraftWarning]=useState(''),[conflict,setConflict]=useState<ResearchNoteDocument>();
 const [initialized,setInitialized]=useState(false);
 const [damagedDraft,setDamagedDraft]=useState<string>();
 const [assistantToolbar,setAssistantToolbar]=useState<HTMLDivElement|null>(null);
 const actions=useRef<HTMLDetailsElement>(null);
 const selection=useRef<NoteTextSelection|null>(null);
 const [extractionWarning,setExtractionWarning]=useState('');
 const [newTitle,setNewTitle]=useState<string>();
 const startRename=()=>setNewTitle(noteName(initial));
 const finishRename=async(title:string|null)=>{
  if(title===noteName(initial)||await onMetadata({title}))setNewTitle(undefined);
 };
 useEffect(()=>{
  const closeOutside=(event:PointerEvent)=>{
   const menu=actions.current;
   if(menu?.open&&!menu.contains(event.target as Node))menu.open=false;
  };
  window.addEventListener('pointerdown',closeOutside);
  return()=>window.removeEventListener('pointerdown',closeOutside);
 },[]);
 const damaged=useRef<string|undefined>(undefined);
 const text=useRef(initial.content),baseline=useRef(initial),remote=useRef<ResearchNoteDocument|undefined>(undefined),inFlight=useRef<Promise<boolean>|undefined>(undefined),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined),alive=useRef(true);
 const endpointRef=useRef(`${endpoint}/${encodeURIComponent(initial.id)}`);
 const consumedAppend=useRef<string|undefined>(undefined);
 useEffect(()=>{
  if(!initialized||!appendRequest||appendRequest.noteId!==initial.id||consumedAppend.current===appendRequest.id)return;
  if(readOnly)return;
  consumedAppend.current=appendRequest.id;
  const content=[text.current.trimEnd(),appendRequest.text].filter(Boolean).join('\n\n')+'\n';
  if(content.length>100000)setError('笔记已达到当前编辑长度上限，请新建笔记继续记录。');else edit(content);
  onAppendConsumed?.(appendRequest.id);
 },[appendRequest,onAppendConsumed,initial.id,readOnly,initialized]);
 const dirty=content!==base.content;
 const draftTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const pendingDraft=useRef<{value:string;hash:string}|undefined>(undefined);
 const writeDraft=useCallback((value:string,hash:string)=>{
  if(damaged.current!==undefined)return;
  try{sessionStorage.setItem(draftKey,JSON.stringify({content:value,hash}));setDraftWarning('');}
  catch{setDraftWarning('窗口草稿暂存失败，请留意文件保存状态。');}
 },[draftKey]);
 const flushDraft=useCallback(()=>{
  clearTimeout(draftTimer.current);draftTimer.current=undefined;
  if(pendingDraft.current){
   const d=pendingDraft.current;pendingDraft.current=undefined;
   writeDraft(d.value,d.hash);
  }
 },[writeDraft]);
 const persistDraft=useCallback((value:string,hash:string)=>{
  if(damaged.current!==undefined)return;
  pendingDraft.current={value,hash};
  clearTimeout(draftTimer.current);
  draftTimer.current=setTimeout(()=>{
   draftTimer.current=undefined;
   if(pendingDraft.current){
    const d=pendingDraft.current;pendingDraft.current=undefined;
    writeDraft(d.value,d.hash);
   }
  },300);
 },[writeDraft]);
 const clearDraft=useCallback(()=>{
  clearTimeout(draftTimer.current);draftTimer.current=undefined;
  pendingDraft.current=undefined;
  if(damaged.current!==undefined)return;
  try{sessionStorage.removeItem(draftKey);}catch{setDraftWarning('文件已保存，窗口中的旧草稿未能清理。');}
 },[draftKey]);
 const flush=useCallback(async():Promise<boolean>=>{
  clearTimeout(timer.current);flushDraft();if(inFlight.current)return inFlight.current;if(remote.current)return false;
  const work=async()=>{
   while(text.current!==baseline.current.content){
    const snapshot=text.current,previous=baseline.current;
    if(alive.current){setSaving(true);setError('');}
    let value:ResearchNoteDocument;
    try{value=await api<ResearchNoteDocument>(endpointRef.current,{...json('PUT',{content:snapshot,expectedHash:previous.hash}),timeoutMs:30000});}
    catch(e:any){
     const reported=e.status===409?e.data?.current:undefined;
     let latest:ResearchNoteDocument|undefined=reported?.id===initial.id&&typeof reported.content==='string'&&typeof reported.hash==='string'?reported:undefined;
     if(!latest)try{latest=await api<ResearchNoteDocument>(endpointRef.current,{timeoutMs:30000});}catch{/* The local draft remains available while offline. */}
     if(latest?.content===snapshot)value=latest;
     else{
      if(alive.current){
       if(latest&&latest.hash!==previous.hash){remote.current=latest;setConflict(latest);setError('文件已在其他位置修改。请比较磁盘内容，合并后继续保存。');}
       else setError(`${e.message} 当前输入已保留，可重试保存。`);
      }
      return false;
     }
    }
    baseline.current=value;
    if(alive.current){setBase(value);onSaved(value);}
    if(text.current===value.content)clearDraft();else persistDraft(text.current,value.hash);
   }
   return true;
  };
  const promise=work().finally(()=>{inFlight.current=undefined;if(alive.current)setSaving(false);});inFlight.current=promise;return promise;
 },[draftKey,initial.id,onSaved]);
 useEffect(()=>{
  alive.current=true;onGuardChange(flush);
  let raw:string|null=null;
  try{
   raw=sessionStorage.getItem(draftKey);
   if(raw){
    const draft=JSON.parse(raw);
    if(typeof draft.content!=='string'||typeof draft.hash!=='string')throw Error('窗口草稿格式无法读取，请先保留此窗口。');
    if(draft.content===initial.content)clearDraft();
    else{text.current=draft.content;setContent(draft.content);if(draft.hash!==initial.hash){remote.current=initial;setConflict(initial);setError('已恢复窗口草稿，磁盘内容已有变化。请比较后合并。');}else timer.current=setTimeout(()=>void flush(),600);}
   }
  }catch(e:any){if(raw!==null){damaged.current=raw;setDamagedDraft(raw);setDraftWarning('窗口草稿无法读取，原始内容已保留，可下载核对。当前编辑仍会自动保存到文件。');}else setDraftWarning(e.message||'窗口草稿读取失败，请保留此窗口。');}
  setInitialized(true);
  const beforeUnload=(event:BeforeUnloadEvent)=>{flushDraft();if(text.current!==baseline.current.content||inFlight.current){event.preventDefault();event.returnValue='';}};
  const onPageHide=()=>{flushDraft();};
  window.addEventListener('beforeunload',beforeUnload);
  window.addEventListener('pagehide',onPageHide);
  return()=>{alive.current=false;clearTimeout(timer.current);flushDraft();onGuardChange(undefined);window.removeEventListener('beforeunload',beforeUnload);window.removeEventListener('pagehide',onPageHide);};
 },[clearDraft,draftKey,flush,flushDraft,initial.content,initial.hash,onGuardChange]);
 const handleEditorKeyDown=(event:React.KeyboardEvent)=>{
  if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='s'){
   event.preventDefault();
   event.stopPropagation();
   void flush();
  }
 };
 function edit(value:string){
  if(readOnly)return;
  text.current=value;setContent(value);persistDraft(value,baseline.current.hash);clearTimeout(timer.current);
  if(!remote.current)timer.current=setTimeout(()=>void flush(),600);
 }
 function merge(){if(!remote.current)return;baseline.current=remote.current;setBase(remote.current);remote.current=undefined;setConflict(undefined);persistDraft(text.current,baseline.current.hash);setError('');void flush();}
 function useDisk(){if(!remote.current||!window.confirm('使用磁盘版本会替换当前输入。请先下载需要保留的草稿。继续？'))return;const value=remote.current;baseline.current=value;text.current=value.content;setContent(value.content);setBase(value);remote.current=undefined;setConflict(undefined);setError('');clearDraft();onSaved(value);}
 const download=()=>downloadText(base.filename||`${base.name}.md`,text.current);
 function closeActions(){
  if(!actions.current)return;
  actions.current.open=false;
  actions.current.querySelector('summary')?.focus();
 }
 const inSidebar=sidebarTools!==undefined;
 const saveText=saving?'保存中…':error?'保存待处理':dirty?'编辑中':'已保存';
 const pinText=initial.pinned?'取消置顶':'置顶';
 const togglePin=()=>void onMetadata({pinned:!initial.pinned});
 async function linkEvidence(){
  setExtractionWarning('');
  const range=selection.current,snapshot=text.current;
  // CodeMirror counts each line break as one character. Keep the raw note hash for the source.
  const observation=range?snapshot.replace(/\r\n?/g,'\n').slice(range.selectionStart,range.selectionEnd):'';
  if(observation.length>50000){setExtractionWarning('所选内容超过 50000 字符，请缩小选区后再关联。');return;}
  if(!await flush()||!alive.current)return;
  if(snapshot!==text.current||snapshot!==baseline.current.content){
   setExtractionWarning('保存期间记录内容有变化，请重新选择要提取的文字。');
   return;
  }
  onEvidence?.(observation,baseline.current.hash);
 }
 const noteActions=<div className="research-notes-actions">
   <div className="note-assistant note-assistant-slot" ref={setAssistantToolbar}/>
   {onEvidence&&<button type="button" className="note-to-evidence" aria-label="提取证据" title="提取选中文字并附上记录来源，未选文字时仅附来源"
     disabled={readOnly||!content.trim()||!!conflict||saving} onMouseDown={event=>event.preventDefault()} onClick={()=>void linkEvidence()}>
     <BookMarked size={15} aria-hidden="true"/><span>提取证据</span>
   </button>}
   {createButton}
   <details ref={actions} className="research-note-menu" onKeyDown={event=>{
    if(event.key==='Escape'&&actions.current?.open){event.stopPropagation();closeActions();}
   }}>
    <summary className="academic-icon" title={`当前${label}操作`} aria-label={`当前${label}操作`}><MoreHorizontal size={18}/></summary>
    <div className="research-note-menu-panel">
     <button type="button" disabled={readOnly} onClick={()=>{closeActions();startRename();}}><Pencil size={15}/>修改标题</button>
     <button type="button" disabled={readOnly} onClick={()=>{closeActions();togglePin();}}>{initial.pinned?<PinOff size={15}/>:<Pin size={15}/>}{pinText}</button>
     <button type="button" onClick={()=>{closeActions();download();}}><Download size={15}/>下载 Markdown</button>
     <button type="button" className="research-note-delete" disabled={readOnly} onClick={()=>{closeActions();onDelete();}}><Trash2 size={15}/>移至回收站</button>
     <div className="research-note-file-meta">
      <strong title={base.path||undefined}>{base.filename||'原有汇总记录'}</strong>
      {inSidebar&&<span>{saveText}</span>}
      <span>{content.length.toLocaleString()} 字符 · {prettyDate(base.updatedAt)}</span>
     </div>
    </div>
   </details>
 </div>;
 return <>
  {inSidebar?<>
   <span className="sr-only" role="status">{saveText}</span>
   {sidebarTools&&createPortal(noteActions,sidebarTools)}
  </>:<header className="research-notes-document-head">
   {listToggle}
   <div className="research-notes-title">
    {picker}
    <button type="button" className="research-note-rename" title={noteName(initial)+' · 修改标题'} aria-label={'修改标题“'+noteName(initial)+'”'} disabled={readOnly} onClick={startRename}>
     {!picker&&<strong>{noteName(initial)}</strong>}<Pencil size={14}/>
    </button>
    <button type="button" className="academic-icon research-note-pin" title={pinText} aria-pressed={initial.pinned} aria-label={pinText+'当前'+label} disabled={readOnly} onClick={togglePin}><Pin size={15} fill={initial.pinned?'currentColor':'none'}/></button>
    <span role="status" className={error?'has-error':''}>{saving?<LoaderCircle size={12} className="spin"/>:!dirty&&!error?<Check size={12}/>:null}{saveText}</span>
   </div>
   {noteActions}
  </header>}
  {newTitle!==undefined&&<form className="research-note-rename-form" onSubmit={event=>{event.preventDefault();if(newTitle.trim()&&!readOnly)void finishRename(newTitle.trim());}}
   onKeyDown={event=>{if(event.key==='Escape'&&!event.nativeEvent.isComposing){event.stopPropagation();setNewTitle(undefined);}}}>
   <input autoFocus onFocus={event=>event.target.select()} maxLength={300} aria-label={label+'标题'} value={newTitle} disabled={readOnly} onChange={event=>setNewTitle(event.target.value)}/>
   <button type="submit" className="academic-primary" disabled={readOnly||!newTitle.trim()}>保存</button>
   <button type="button" className="academic-secondary" disabled={readOnly} onClick={()=>setNewTitle(undefined)}>取消</button>
   {initial.customTitle&&<button className="academic-link" type="button" disabled={readOnly} onClick={()=>void finishRename(null)}>恢复默认标题</button>}
  </form>}
  {error&&<div className="research-notes-error" role="alert"><p>{error}</p><button type="button" className="academic-secondary" onClick={download}>下载草稿</button>{conflict?<><button type="button" className="academic-secondary" onClick={useDisk}>使用磁盘版本</button><button type="button" className="academic-primary" onClick={merge}>保存合并内容</button></>:<button type="button" className="academic-primary" disabled={saving} onClick={()=>void flush()}>重试保存</button>}</div>}
  {draftWarning&&<div className="research-notes-warning" role="status">{draftWarning}{damagedDraft!==undefined&&<button type="button" className="academic-secondary" onClick={()=>downloadText('window-draft-recovery.json',damagedDraft)}>下载原始窗口草稿</button>}</div>}
  {extractionWarning&&<div className="research-notes-warning" role="alert">{extractionWarning}</div>}
  <div className="research-notes-editor" data-note-layout={draftKey} onKeyDown={handleEditorKeyDown}>
   {content&&!content.trim()&&<p className="research-notes-blank-hint" aria-hidden="true">直接开始记录…</p>}
   <ResearchTextEditor textSelectionRef={selection} highlight assistantToolbar={assistantToolbar} autoFocus={!initial.legacy&&!initial.content} aria-label={editorLabel} readOnly={readOnly} maxLength={100000} value={content} onChange={edit} placeholder="直接开始记录…"/>
  </div>
  {conflict&&<details className="research-notes-conflict" open><summary>磁盘当前内容 · {prettyDate(conflict.updatedAt)}</summary><div className="research-note-markdown"><AiMarkdown noteHighlights text={conflict.content||'（空记录）'}/></div></details>}
 </>;
}
