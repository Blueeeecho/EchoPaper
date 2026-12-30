import ResearchStageLabel from './ResearchStageLabel';
import {RESEARCH_BASIS_TEMPLATE} from '../../shared/research-basis';
import {lazy,Suspense,useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {readList,useListMemory} from './directoryVisit';
import {BookOpen,FolderKanban,Plus,Presentation,ArrowUpRight,Archive,ChevronRight,Pencil,ArrowLeft,Search,PenLine} from 'lucide-react';
import {RESEARCH_STAGES,RESEARCH_STAGE_OPTIONS,visibleResearchStage,type ResearchStage,type ResearchTopic,type Resource,type WorkspaceOverview} from '../../shared/workspace-types';
import type {PresentationSummary} from '../../shared/presentation-types';
import {projectDisplayTitle,type Project} from '../../shared/types';
import {api,json,prettyDate,downloadText} from '../api';
import HubDialog from './HubDialog';
import {usePdfImport,PdfImportOverlay} from './PdfImport';
import {IDEA_KIND_LABELS,type TopicNotebook} from '../../shared/topic-notebook';
import TopicEditComparison from './TopicEditComparison';
import {topicEditorPayload} from './topic-editor';
import './TopicWorkspace.css';
import './topic-directory.css';

const TopicMain=lazy(()=>import('./TopicMain'));
const ResearchMap=lazy(()=>import('./ResearchMap'));
const ResearchTextEditor=lazy(()=>import('./ResearchTextEditor'));

type TopicEditorSection='basis'|'papers'|'presentations';

export default function Topics({initialTopicId,overview,papers,decks,onRefresh,onNavigate,onError,onClearTopic,registerGuard,onOpenReader,onRememberPaper}:{initialTopicId?:string;overview?:WorkspaceOverview;papers:Project[];decks:PresentationSummary[];onRefresh:()=>Promise<void>;onNavigate:(path:string)=>void;onError:(error:string)=>void;onClearTopic:()=>void;registerGuard:(guard:(()=>Promise<boolean>)|undefined)=>void;onOpenReader:(resource:Resource,initialPage?:number)=>void;onRememberPaper?:(resource:Resource)=>void}) {
 const selected=initialTopicId||'';
 const [editing,setEditing]=useState<ResearchTopic|null|undefined>(),[busy,setBusy]=useState(false),[archived,setArchived]=useState(()=>readList('topics')?.archived??false);
 const [archiving,setArchiving]=useState(false);
 const [query,setQuery]=useState(()=>readList('topics')?.query??'');
 const page=useRef<HTMLElement>(null),lastTopic=useRef(''),search=useRef<HTMLInputElement>(null);
 const returnToList=onClearTopic;
 const [stage,setStage]=useState<ResearchStage|'未标注'>('ideation');
 const [mapPaper,setMapPaper]=useState('');
 const [researchBasis,setResearchBasis]=useState('');
 const [editorSection,setEditorSection]=useState<TopicEditorSection>();
 const [title,setTitle]=useState(''),[description,setDescription]=useState(''),[paperIds,setPaperIds]=useState<string[]>([]),[presentationIds,setPresentationIds]=useState<string[]>([]);
 const [editError,setEditError]=useState(''),[comparison,setComparison]=useState<ResearchTopic>();
 const topics=(overview?.topics||[]).filter(t=>t.archived===archived),topic=selected?overview?.topics.find(t=>t.id===selected):undefined;
 useEffect(()=>{const target=overview?.topics.find(t=>t.id===initialTopicId);if(target&&!readList('topics'))setArchived(target.archived);},[initialTopicId,overview]);
 const terms=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
 const paperTitles=new Map(papers.map(p=>[p.id,projectDisplayTitle(p)]));
 const matches=topics.filter(t=>{
  if(!terms.length)return true;
  const text=[t.title,t.description,t.id,...t.paperIds.flatMap(id=>[id,paperTitles.get(id)])].join(' ').toLowerCase();
  return terms.every(term=>text.includes(term));
 }).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
 useLayoutEffect(()=>{
  const host=page.current;
  if(!host)return;
  const previous=lastTopic.current;
  lastTopic.current=topic?.id||'';
  host.scrollTop=0;
  if(topic){
   host.querySelector<HTMLElement>('.topic-hero h1')?.focus({preventScroll:true});
  }else if(previous){
   const row=Array.from(host.querySelectorAll<HTMLButtonElement>('.topic-directory-row')).find(node=>node.dataset.topic===previous);
   (row||search.current)?.focus({preventScroll:true});
   row?.scrollIntoView({block:'nearest'});
  }
 },[topic?.id]);
 useListMemory('topics',{archived,query},!!overview&&!selected,page);
 const importer=usePdfImport({target:topic?{topicId:topic.id,expectedRevision:topic.revision}:undefined,destination:topic?`${topic.title} / 参考文献`:'课题参考文献',blocked:topic?(topic.archived?'恢复课题后可导入 PDF。':undefined):'进入具体课题后，可将 PDF 拖入本页。',onImported:async()=>{await onRefresh();}});
 const noteGuard=useRef<(()=>Promise<boolean>)|undefined>(undefined),readerGuard=useRef<(()=>Promise<boolean>)|undefined>(undefined),busyRef=useRef(busy);busyRef.current=busy;
 const setNoteGuard=useCallback((guard:(()=>Promise<boolean>)|undefined)=>{noteGuard.current=guard;},[]);
 const setReaderGuard=useCallback((guard:(()=>Promise<boolean>)|undefined)=>{readerGuard.current=guard;},[]);
 function startOperation(){
  if(busyRef.current)return false;
  busyRef.current=true;setBusy(true);
  return true;
 }
 function finishOperation(){busyRef.current=false;setBusy(false);}
 const dirtyRef=useRef(false);
 useEffect(()=>{registerGuard(async()=>!busyRef.current&&await importer.waitForIdle()&&(!noteGuard.current||await noteGuard.current())&&(!readerGuard.current||await readerGuard.current())&&(!dirtyRef.current||window.confirm('课题编辑尚未保存。放弃修改并离开？')));return()=>registerGuard(undefined);},[registerGuard,importer.waitForIdle]);
 const choose=(id:string)=>{onNavigate(`/topics?topic=${encodeURIComponent(id)}`);};
 const activity=topic?[
  {key:`topic-${topic.id}`,label:'更新课题信息与关联',name:topic.title,time:topic.updatedAt},
  ...papers.filter(p=>topic.paperIds.includes(p.id)).map(p=>({key:`paper-${p.id}`,label:'论文最近编辑',name:projectDisplayTitle(p),time:p.lastEditedAt||p.updatedAt})),
  ...decks.filter(p=>topic.presentationIds.includes(p.id)).map(p=>({key:`ppt-${p.id}`,label:'汇报最近编辑',name:p.title,time:p.updatedAt})),
  ...(overview?.resources||[]).filter(r=>topic.resourceIds.includes(r.id)).map(r=>({key:`file-${r.id}`,label:r.missing?'资料最近修改 · 当前失联':'资料最近修改',name:r.title||r.name,time:r.modifiedAt})),
  ...(overview?.operations||[]).filter(o=>o.resourceId&&topic.resourceIds.includes(o.resourceId)).map(o=>({key:`operation-${o.id}`,label:o.status==='undone'?'撤销文件整理':o.status==='failed'?'文件整理失败':'文件整理记录',name:o.source?.path||o.destination?.path||'',time:o.createdAt})),
 ].sort((a,b)=>b.time.localeCompare(a.time)).slice(0,6):[];
 const edit=(value:ResearchTopic|null,section?:TopicEditorSection)=>{
  setEditing(value?structuredClone(value):null);
  setEditorSection(section);
  setStage(value?.stage||(value?'未标注':'ideation'));
  setTitle(value?.title||'');
  setDescription(value?.description||'');
  setResearchBasis(value?.researchBasis||'');
  setPaperIds(value?.paperIds||[]);
  setPresentationIds(value?.presentationIds||[]);
  setEditError('');
  setComparison(undefined);
 };
 const draft={title,description,researchBasis,paperIds,presentationIds,...(stage!=='未标注'?{stage}:{})};
 const dirty=editing!==undefined&&JSON.stringify(topicEditorPayload(draft))!==JSON.stringify(topicEditorPayload(editing||{title:'',description:'',paperIds:[],presentationIds:[],stage:'ideation'}));
 dirtyRef.current=dirty;
 useEffect(()=>{setEditing(undefined);setMapPaper('');},[selected]);
 useEffect(()=>{
  if(!dirty&&!busy)return;
  const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
  window.addEventListener('beforeunload',warn);
  return()=>window.removeEventListener('beforeunload',warn);
 },[dirty,busy]);
 function closeEditor(){if(busy||dirty&&!window.confirm('课题编辑尚未保存。放弃本地修改并关闭？'))return;setEditing(undefined);setComparison(undefined);setEditError('');}
 function downloadDraft(){downloadText(`${editing?.id||'new-topic'}-local-draft.json`,JSON.stringify({topicId:editing?.id,baselineRevision:editing?.revision,...draft},null,2));}
 async function readComparison(){if(!editing||!startOperation())return;try{const result=await api<{topics:ResearchTopic[]}>('/api/workspace/topics');const latest=result.topics.find(t=>t.id===editing.id);setComparison(latest);if(!latest)setEditError('此课题已不存在或不可用。本地输入仍保留，请先下载草稿。');}catch(e:any){setEditError(e.message+' 本地输入仍保留。');}finally{finishOperation();}}
 function loadComparedVersion(){if(!comparison||!window.confirm('载入服务器版本将替换当前编辑内容。请先下载本地草稿，随后手动合并。继续载入？'))return;edit(comparison);}
 const check=(values:string[],id:string)=>values.includes(id)?values.filter(v=>v!==id):[...values,id];
 async function save(e:React.FormEvent){e.preventDefault();if(!title.trim()||comparison||!startOperation())return;setEditError('');let result:ResearchTopic;try{result=await api<ResearchTopic>(`/api/workspace/topics${editing?`/${editing.id}`:''}`,json(editing?'PATCH':'POST',topicEditorPayload(draft,editing)));}catch(e:any){setEditError(e.message+' 本地输入仍保留。'+(e.status===409?'请重读并比较当前版本；不会自动重试。':''));return;}finally{finishOperation();}dirtyRef.current=false;choose(result.id);setEditing(undefined);await onRefresh().catch((e:any)=>onError('课题已保存，但列表刷新失败：'+e.message));}
 async function toggleArchive(value:ResearchTopic){
  if(!startOperation())return;
  setArchiving(true);
  try{
   if(!await importer.waitForIdle()||noteGuard.current&&!await noteGuard.current()||readerGuard.current&&!await readerGuard.current())return;
   await api(`/api/workspace/topics/${value.id}`,json('PATCH',{archived:!value.archived,expectedRevision:value.revision}));
   await onRefresh();
  }catch(e:any){onError(e.message);}
  finally{setArchiving(false);finishOperation();}
 }
 const linkedPapers=topic?topic.paperIds.map(id=>({id,paper:papers.find(p=>p.id===id)})):[];
 const writable=linkedPapers.filter(({paper})=>paper&&!paper.trashed);
 const openWriting=(id:string)=>onNavigate(`/papers/${encodeURIComponent(id)}/writing`);
 const linkedDecks=topic?topic.presentationIds.map(id=>({id,deck:decks.find(p=>p.id===id)})):[];
 return <section ref={page} className="academic-page topic-workspace-page">
 <PdfImportOverlay importer={importer}/>
 {!topic&&<>
  <div className="academic-page-heading topic-directory-heading">
   <h1>问题与选题</h1>
   {(!overview||topics.length>0||archived||terms.length>0)&&<button className="academic-primary" onClick={()=>edit(null)}><Plus size={16}/>新建课题</button>}
  </div>
  {overview&&selected&&<p role="status" className="academic-inline-error">此课题不存在或已不可用，请从下方选择课题。<button onClick={returnToList}>返回课题列表</button></p>}
  {!overview?<p role="status">正在加载课题…</p>:<>
   <div className="topic-directory-tools">
    <div className="academic-tabs topic-archive-tabs">
     {[false,true].map(value=><button key={String(value)} aria-pressed={archived===value} className={archived===value?'active':''} onClick={()=>setArchived(value)}>
      {value?'已归档':'进行中'} <small>{overview.topics.filter(t=>t.archived===value).length}</small>
     </button>)}
    </div>
    <label className="topic-directory-search">
     <Search size={15} aria-hidden="true"/>
     <input ref={search} type="search" aria-label="筛选课题" value={query} placeholder="课题名称、研究问题或关联论文" onChange={event=>setQuery(event.target.value)}
      onKeyDown={event=>{
       if(event.nativeEvent.isComposing)return;
       if(event.key==='Enter'&&matches.length===1)choose(matches[0].id);
       if(event.key==='Escape')setQuery('');
      }}/>
    </label>
   </div>
   {terms.length>0&&<p className="topic-filter-result" role="status">{matches.length?'找到 '+matches.length+' 个课题':'当前列表没有匹配的课题'}<button onClick={()=>{setQuery('');search.current?.focus();}}>清除搜索</button></p>}
   {matches.length>0?<ul className="topic-directory" aria-label={archived?'已归档课题':'进行中的课题'}>
    {matches.map(t=><li key={t.id}><TopicRow topic={t} onOpen={()=>choose(t.id)}/></li>)}
   </ul>:!terms.length&&<div className="academic-empty"><FolderKanban size={28}/><h2>{archived?'暂无归档课题':'还没有研究课题'}</h2>{!archived&&<button className="academic-primary" onClick={()=>edit(null)}><Plus size={15}/>建立第一个课题</button>}</div>}
  </>}
 </>}
 {topic&&<>
 <div className="topic-detail-toolbar">
  <button className="topic-return-list" type="button" onClick={returnToList}><ArrowLeft size={15}/>返回课题列表</button>
  <div className="topic-hero-actions">
   <button className="topic-archive-action" disabled={busy} aria-busy={archiving} onClick={()=>void toggleArchive(topic)} title={topic.archived?'取消归档':'归档课题'}><Archive size={14}/>{archiving?'正在更新归档…':topic.archived?'取消归档':'归档'}</button>
   <button className="academic-secondary" disabled={busy} onClick={()=>edit(topic)}><Pencil size={14}/>编辑课题</button>
     {writable.length===1&&<button className="academic-primary" type="button" title={writable[0].paper&&projectDisplayTitle(writable[0].paper)} onClick={()=>openWriting(writable[0].id)}><PenLine size={15}/>进入写作</button>}
   {writable.length>1&&<select className="topic-writing-picker" aria-label="选择论文进入写作" value="" onChange={e=>{if(e.target.value)openWriting(e.target.value);}}>
    <option disabled value="">进入写作（{writable.length} 篇）</option>
    {writable.map(({id,paper})=><option key={id} value={id}>{paper?projectDisplayTitle(paper):id}</option>)}
   </select>}
   {!writable.length&&<button className="academic-primary" type="button" onClick={()=>edit(topic,'papers')}><Plus size={15}/>关联论文</button>}
  </div>
 </div>
 <header className="topic-hero">
  <div className="topic-hero-main">
   <div className="topic-hero-meta">
    <h1 tabIndex={-1}>{topic.title}</h1>
    {topic.stage&&<ResearchStageLabel stage={topic.stage}/>}
    {topic.archived&&<span className="topic-stage">已归档</span>}
   </div>
   {topic.description&&<TopicDescription key={topic.id} text={topic.description}/>}
  </div>
 </header>
 <div className="topic-workspace-grid">
  <div className="topic-workspace-main" id="topic-literature"><Suspense fallback={<p className="research-quiet-message" role="status">正在打开课题笔记和文献…</p>}><TopicMain importer={importer} key={topic.id} topic={topic} overview={overview} onRefresh={onRefresh} onError={onError} onGuardChange={setNoteGuard} onReaderGuard={setReaderGuard} onOpenReader={onOpenReader} onRememberPaper={onRememberPaper}/></Suspense></div>
  <aside className="topic-rail" aria-label="课题信息">
   <section className="topic-rail-section">
    <header>
     <h2>研究依据</h2>
     <button className="topic-rail-action" onClick={()=>edit(topic,'basis')}>{topic.researchBasis?.trim()?'编辑':'补充'}</button>
    </header>
    {topic.researchBasis?.trim()?<p className="topic-basis">{topic.researchBasis}</p>:<p className="topic-rail-empty">待填写前置文献、研究边界与验证依据。</p>}
   </section>
   <section className="topic-rail-section">
    <header>
     <h2>关联论文 {linkedPapers.length>0&&<small>{linkedPapers.length}</small>}</h2>
     <button className="topic-rail-action" aria-label="管理关联论文" onClick={()=>edit(topic,'papers')}>{linkedPapers.length?'管理':'关联'}</button>
    </header>
    {linkedPapers.length?<ul className="topic-rail-list">{linkedPapers.map(({id,paper})=><li key={id}>
     {paper&&!paper.trashed?<><button className="topic-rail-link" onClick={()=>openWriting(id)} title={`进入写作 · ${projectDisplayTitle(paper)}`}>
       <BookOpen size={15}/><span>{projectDisplayTitle(paper)}</span><ArrowUpRight size={13}/>
      </button><button className="topic-rail-sub" onClick={()=>setMapPaper(id)}>研究脉络与方案对照</button></>
      :<p className="topic-rail-empty">{paper?`${projectDisplayTitle(paper)} · 在回收站`:`${id} · 论文暂不可用`}</p>}
    </li>)}</ul>:<p className="topic-rail-empty">暂无关联论文。</p>}
   </section>
   {linkedDecks.length>0?<section className="topic-rail-section">
    <header><h2>关联汇报</h2><button className="topic-rail-action" aria-label="管理关联汇报" onClick={()=>edit(topic,'presentations')}>管理</button></header>
    <ul className="topic-rail-list">{linkedDecks.map(({id,deck})=><li key={id}>{deck?<button className="topic-rail-link" onClick={()=>onNavigate(`/presentations/${encodeURIComponent(id)}`)} title={deck.title}><Presentation size={15}/><span>{deck.title}</span><ArrowUpRight size={13}/></button>:<p className="topic-rail-empty">{id} · 汇报暂不可用</p>}</li>)}</ul>
   </section>:<div className="topic-rail-section">
    <button className="topic-rail-link" onClick={()=>decks.length?edit(topic,'presentations'):onNavigate('/presentations')}>
     <Presentation size={15}/><span>{decks.length?'关联汇报':'新建汇报'}</span><Plus size={13}/>
    </button>
   </div>}
   {activity.length>0&&<details className="topic-rail-section topic-rail-activity">
    <summary>最近活动 <small>{activity.length}</small></summary>
    <ul className="topic-activity">{activity.map(item=><li key={item.key}><span>{item.label}</span><strong title={item.name}>{item.name}</strong><time dateTime={item.time}>{prettyDate(item.time)}</time></li>)}</ul>
   </details>}
  </aside>
 </div></>}
 {topic&&mapPaper&&topic.paperIds.includes(mapPaper)&&<HubDialog wide title={`研究对照 · ${papers.find(p=>p.id===mapPaper)?.title||mapPaper}`} onClose={()=>setMapPaper('')}><div className="topic-map-dialog"><Suspense fallback={<p role="status">正在打开研究脉络…</p>}><ResearchMap key={`${topic.id}:${mapPaper}`} projectId={mapPaper}/></Suspense></div></HubDialog>}
 {editing!==undefined&&<HubDialog title={editing?'编辑研究课题':'新建研究课题'} onClose={closeEditor} wide initialFocus={editorSection?
  editorSection==='basis'?'[data-topic-editor="basis"] > summary':`[data-topic-editor="${editorSection}"]`:undefined}>
 <Suspense fallback={<p role="status" className="academic-form">正在打开课题编辑器…</p>}><form className="academic-form" onSubmit={save}><label>课题名称<input required maxLength={200} value={title} onChange={e=>setTitle(e.target.value)} placeholder="例如：推理过程中的偏好优化"/></label><label>当前研究阶段<select value={stage==='未标注'?stage:visibleResearchStage(stage)} onChange={e=>setStage(e.target.value as typeof stage)}><option value="未标注" disabled>尚未标注阶段</option>{RESEARCH_STAGE_OPTIONS.map(id=><option key={id} value={id}>{RESEARCH_STAGES[id]}</option>)}</select></label><label>研究问题、现有工作与可行性<ResearchTextEditor aria-label="研究问题、现有工作与可行性" maxLength={10000} rows={3} value={description} onChange={setDescription} placeholder="你正在解决什么问题？"/></label><details data-topic-editor="basis" open={editorSection==='basis'||!!researchBasis}><summary>研究依据</summary><label>具体前置文献、边界、承接与证据<ResearchTextEditor aria-label="研究依据" rows={12} value={researchBasis} onChange={setResearchBasis}/></label><button type="button" onClick={()=>setResearchBasis(v=>v||RESEARCH_BASIS_TEMPLATE)}>填入空白模板</button><small>内容非空不代表已验证；不自动同步到论文。</small></details><div className="academic-form-columns"><fieldset data-topic-editor="papers" tabIndex={-1}><legend>关联现有论文</legend>{papers.filter(p=>!p.trashed).map(p=><label className="academic-checkbox" key={p.id}><input type="checkbox" checked={paperIds.includes(p.id)} onChange={()=>setPaperIds(check(paperIds,p.id))}/><span>{projectDisplayTitle(p)}</span></label>)}{!papers.length&&<small>暂无论文</small>}</fieldset><fieldset data-topic-editor="presentations" tabIndex={-1}><legend>关联已有汇报</legend>{decks.map(p=><label className="academic-checkbox" key={p.id}><input type="checkbox" checked={presentationIds.includes(p.id)} onChange={()=>setPresentationIds(check(presentationIds,p.id))}/><span>{p.title}</span></label>)}{!decks.length&&<small>暂无汇报</small>}</fieldset></div><p className="academic-help">文件可在资料库中关联到课题。关联只记录关系，原文件保持原位。</p>{editError&&<p className="academic-inline-error" role="alert">{editError}</p>}{editError&&editing&&<button type="button" className="academic-secondary" disabled={busy} onClick={()=>void readComparison()}>重读课题以比较</button>}{editError&&!comparison&&<button type="button" className="academic-secondary" onClick={downloadDraft}>下载本地草稿</button>}{editing&&comparison&&<TopicEditComparison baseline={editing} latest={comparison} draft={draft} paperNames={Object.fromEntries(papers.map(p=>[p.id,projectDisplayTitle(p)]))} deckNames={Object.fromEntries(decks.map(p=>[p.id,p.title]))} onDownload={downloadDraft} onLoad={loadComparedVersion}/>}<footer><button type="button" className="academic-secondary" disabled={busy} onClick={closeEditor}>取消</button><button className="academic-primary" disabled={busy||!title.trim()||!!comparison}>{busy?'保存中…':'保存课题'}</button></footer></form></Suspense></HubDialog>}
 </section>;
}

function TopicDescription({text}:{text:string}){
 const [expanded,setExpanded]=useState(false);
 const long=text.length>160||text.split('\n').length>3;
 return <>
  <p className={'topic-question'+(long&&!expanded?' topic-question-preview':'')}>{text}</p>
  {long&&<button className="topic-description-toggle" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?'收起介绍':'展开课题介绍'}</button>}
 </>;
}

type TopicWithSummary = ResearchTopic & {
 latestIdea?: TopicNotebook['ideas'][0];
 openIdeaCount?: number;
 keyRefCount?: number;
};

/** Directory row for opening the topic and seeing its recent work. */
function TopicRow({topic,onOpen}:{topic:ResearchTopic;onOpen:()=>void}){
 const t = topic as TopicWithSummary;
 const hasSummary = t.latestIdea !== undefined || t.openIdeaCount !== undefined || t.keyRefCount !== undefined;
 const [notebook,setNotebook]=useState<TopicNotebook>();
 const [visible,setVisible]=useState(false);
 const buttonRef=useRef<HTMLButtonElement>(null);
 useEffect(()=>{
  if(hasSummary)return;
  const element=buttonRef.current;
  if(!element)return;
  const observer=new IntersectionObserver(([entry])=>{
   if(entry.isIntersecting){
    setVisible(true);
    observer.disconnect();
   }
  });
  observer.observe(element);
  return()=>observer.disconnect();
 },[hasSummary]);
 useEffect(()=>{
  if(hasSummary||!visible)return;
  let active=true;
  void api<{notebook:TopicNotebook}>(`/api/workspace/topics/${encodeURIComponent(topic.id)}/notebook`).then(({notebook})=>{if(active)setNotebook(notebook);}).catch(()=>{});
  return()=>{active=false;};
 },[topic.id,topic.revision,hasSummary,visible]);
 const latest=t.latestIdea??notebook?.ideas[0];
 const open=t.openIdeaCount??(notebook?.ideas.filter(idea=>(idea.kind==='question'||idea.kind==='hypothesis'||idea.kind==='todo')&&!idea.done).length||0);
 const keyRefs=t.keyRefCount??(notebook?.keyRefs.length||0);
 return <button ref={buttonRef} data-topic={topic.id} className="topic-directory-row" onClick={onOpen}>
  <span className="topic-directory-heading-row">
   <ResearchStageLabel stage={topic.stage}/>
   <time dateTime={topic.updatedAt}>{prettyDate(topic.updatedAt)}</time>
  </span>
  <span className="topic-directory-main">
   <strong title={topic.title}>{topic.title}</strong>
   {topic.description&&<span className="topic-directory-description">{topic.description}</span>}
   {latest&&<span className="topic-directory-idea"><b>{IDEA_KIND_LABELS[latest.kind]}</b> {latest.text.replace(/[#*_`>]/g,'').slice(0,120)}</span>}
  </span>
  <span className="topic-directory-footer">
   <span><BookOpen size={14} aria-hidden="true"/>{topic.resourceIds.length} 份资料</span>
   {keyRefs>0&&<span>{keyRefs} 篇重点文献</span>}
   {open>0&&<span className="topic-open-questions">{open} 个待解决问题</span>}
   <ChevronRight size={16} aria-hidden="true"/>
  </span>
 </button>;
}
