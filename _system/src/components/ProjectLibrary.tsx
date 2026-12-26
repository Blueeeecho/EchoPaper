import {api, json} from '../api';
import {initialWorkspace} from '../workspaceSession';
import {portableWorkspace} from '../workspaceScope';
import {paperDirectory, paperRows, type PaperListScope} from '../academic/paperDirectory';
import type {PaperTopic} from '../academic/researchContext';
import{useEffect,useMemo,useRef,useState}from'react';
import{Archive,ArrowDownWideNarrow,ArrowRight,Bookmark,BookOpen,ChevronDown,FileArchive,FileCode2,FolderOpen,LoaderCircle,MoreHorizontal,Plus,RotateCcw,Search,Trash2,Upload,X}from'lucide-react';
import{STAGES,STAGE_LABELS,type Project,type Stage}from'../../shared/types';
import '../project-library.css';
export type CreateMode='empty'|'new'|'import';
const topicNoun = portableWorkspace ? '项目' : '课题';
type Props = {
 projects: Project[];
 paperTopics?: PaperTopic[];
 activeTopicId?: string;
 loading: boolean;
 onOpen: (id: string) => void;
 onCreate: (mode: CreateMode) => void;
 onUpload: () => void;
 onPatched: (project: Project) => void;
 onRefresh: () => void;
 notify: (message: string, error?: boolean) => void;
};
export default function ProjectLibrary({projects,paperTopics,activeTopicId,loading,onOpen,onCreate,onUpload,onPatched,onRefresh,notify}: Props){
 const [scope,setScope]=useState<PaperListScope>('all'),[stage,setStage]=useState('all'),[query,setQuery]=useState(''),[sort,setSort]=useState('updated');
 const [newOpen,setNewOpen]=useState(false),[menu,setMenu]=useState(''),[pending,setPending]=useState('');
 const [expandedFor, setExpandedFor] = useState<string>();
 const [recent] = useState(() => initialWorkspace().projectId);
 const topicId = expandedFor === activeTopicId ? undefined : activeTopicId;
 const {groups, byPaper, topic} = useMemo(() => paperDirectory(projects, paperTopics, topicId), [projects, paperTopics, topicId]);
 const rows = useMemo(() => paperRows(groups[scope], byPaper, stage, query, sort), [groups, byPaper, scope, stage, query, sort]);
 const filtered = !!query.trim() || stage !== 'all';
 const unavailable = !!topicId && !topic && !loading;
 const scopeName = topicId ? topic?.title || (loading ? '读取中…' : '暂不可用') : '全部论文';
 const resume = !loading && scope==='all' && !filtered && groups.all.find(p=>p.id===recent);
 const newMenu = useRef<HTMLDivElement>(null), rowMenu = useRef<HTMLDivElement>(null);
 const search = useRef<HTMLInputElement>(null);
 useEffect(()=>{
   setExpandedFor(undefined);
   setScope('all');
   setStage('all');
   setQuery('');
   setMenu('');
 },[activeTopicId]);
 useEffect(()=>{
   if(!menu && !newOpen) return;
   const current = menu ? rowMenu.current : newMenu.current;
   current?.querySelector('[role="menu"]')?.scrollIntoView({block:'nearest'});
   const close = (e:PointerEvent) => {
     if(!newMenu.current?.contains(e.target as Node)) setNewOpen(false);
     if(!rowMenu.current?.contains(e.target as Node)) setMenu('');
   };
   const escape=(e:KeyboardEvent)=>{
     if(e.key!=='Escape'||e.isComposing||e.defaultPrevented) return;
     current?.querySelector('button')?.focus();
     setNewOpen(false);
     setMenu('');
   };
   document.addEventListener('pointerdown',close);
   document.addEventListener('keydown',escape);
   return()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',escape);};
 },[menu,newOpen]);
 async function change(project: Project, patch: Partial<Project>) {
    setPending(project.id);
    setMenu('');
    try {
      const updated = await api<Project>(`/api/projects/${encodeURIComponent(project.id)}`,
        json('PATCH', {...patch, expectedUpdatedAt: project.updatedAt}));
      onPatched(updated);
      return true;
    } catch (error) {
      notify(error instanceof Error ? error.message : '更新论文失败。', true);
      onRefresh();
      return false;
    } finally {
      setPending('');
    }
  }
 return <div className="project-library paper-list-v2"><div className="library-layout"><main className="library-main">
  <header className="paper-list-head">
    <h1>论文写作</h1>
    {(activeTopicId || paperTopics?.length) ? <div className="paper-topic-scope">
      <span className="paper-topic-caption" role="status">
        <FolderOpen size={15} aria-hidden="true"/>
        {topicId && <span>当前{topicNoun}</span>}
        <strong title={scopeName}>{scopeName}</strong>
      </span>
      {activeTopicId && <button type="button" className="paper-topic-switch" onClick={() => {
        setExpandedFor(topicId ? activeTopicId : undefined);
        setMenu('');
      }}>{topicId ? '查看全部论文' : '只看当前' + topicNoun}</button>}
    </div> : null}
    <div className="paper-list-actions"><button className="icon-button" aria-label="刷新论文列表" title="刷新" onClick={onRefresh}><RotateCcw size={15}/></button><div className="library-new" ref={newMenu}><button className="library-new-button" aria-haspopup="menu" aria-expanded={newOpen} onClick={()=>{setMenu('');setNewOpen(!newOpen);}}><Plus size={16}/>新建或导入<ChevronDown size={13}/></button>{newOpen&&<div className="library-new-menu" role="menu"><button role="menuitem" onClick={()=>{setNewOpen(false);onCreate('empty');}}><FileCode2 size={15}/>新建空项目</button><button role="menuitem" onClick={()=>{setNewOpen(false);onUpload();}}><Upload size={15}/>上传项目 · ZIP</button><button role="menuitem" onClick={()=>{setNewOpen(false);onCreate('new');}}><BookOpen size={15}/>使用模板新建</button><hr/><button role="menuitem" onClick={()=>{setNewOpen(false);onCreate('import');}}><FolderOpen size={15}/>导入本地文件夹</button></div>}</div></div>
  </header>
    <div className="writing-priorities">
      {resume && <button className="paper-resume" title={resume.title || resume.id} onClick={() => onOpen(resume.id)}>
        <span className="resume-label"><Bookmark size={14} aria-hidden="true"/>上次打开</span>
        <strong>{resume.title || resume.id}</strong>
        <span className="resume-action">继续写作<ArrowRight size={15} aria-hidden="true"/></span>
      </button>}
    </div>
  <div className="paper-list-filters">
    <nav className="paper-filter-pills" aria-label="筛选论文">
      <button aria-pressed={scope==='all'&&stage==='all'} onClick={()=>{setScope('all');setStage('all');}}>全部<span>{groups.all.length}</span></button>
      {STAGES.map(value=><button key={value} aria-pressed={scope==='all'&&stage===value} onClick={()=>{setScope('all');setStage(stage===value?'all':value);}}>
        <i className={`stage-dot stage-${value}`}/>{STAGE_LABELS[value]}<span>{groups.all.filter(p=>p.stage===value).length}</span>
      </button>)}
      <i className="paper-filter-divider"/>
      {([['archived','已归档',Archive],['trash','回收站',Trash2]]as const).map(([value,text,Icon])=>
        <button key={value} aria-pressed={scope===value} onClick={()=>{setScope(value);setStage('all');}}><Icon size={13}/>{text}<span>{groups[value].length}</span></button>)}
    </nav>
    <div className="library-controls">
      <div className="library-search">
        <Search size={15}/>
        <input ref={search} aria-label="搜索论文" placeholder={'搜索论文或'+topicNoun} title={'搜索标题、'+topicNoun+'、编号、会议或主文件'} value={query} onChange={e=>setQuery(e.target.value)}
          onKeyDown={e=>{
            if(e.nativeEvent.isComposing)return;
            if(e.key==='Escape')setQuery('');
            if(e.key==='Enter'&&rows.length===1&&!rows[0].trashed)onOpen(rows[0].id);
          }}/>
        {query && <button aria-label="清空搜索" onClick={()=>{setQuery('');search.current?.focus();}}><X size={14}/></button>}
      </div>
      <label className="library-sort"><ArrowDownWideNarrow size={15}/><select aria-label="论文排序" value={sort} onChange={e=>setSort(e.target.value)}>
        <option value="updated">最近更新</option><option value="name">论文名称</option>
      </select></label>
    </div>
  </div>
  {loading?<div className="library-empty"><LoaderCircle className="spin"/>正在读取项目…</div>:rows.length?<div className="library-projects">{rows.map(project=>{
    const others=byPaper.get(project.id)?.filter(t=>t.id!==topicId)??[];
    const ownership=others.length ? (topicId?'另属 · ':'')+others.map(t=>t.title).join('、')
      : !topicId&&paperTopics?.length?'未关联在研'+topicNoun:'';
    const updated=project.lastEditedAt||project.updatedAt;
    return <article className="library-project-row" key={project.id}>
      <FileCode2 className="library-file-icon" size={20}/>
      <div className="library-project-info">
        <button className="library-project-title" title={project.title||project.id} disabled={!!project.trashed} onClick={()=>onOpen(project.id)}>{project.title||project.id}</button>
        <div className="library-project-meta">
          <span>{project.id}</span>
          <span title={project.targets[0]?.main}>主文件：{project.targets[0]?.main||'未设置'}</span>
          {ownership&&<span className="paper-topic-attribution" title={ownership}><FolderOpen size={13} aria-hidden="true"/><span>{ownership}</span></span>}
          <time dateTime={updated}>更新于 {new Date(updated).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})}</time>
        </div>
      </div>
      <select className="project-stage-select" aria-label={`写作阶段 · ${project.id}`} title="直接切换写作阶段" value={project.stage} disabled={!!pending||!!project.trashed} onChange={e=>void change(project,{stage:e.target.value as Stage})}>{STAGES.map(value=><option value={value} key={value}>{STAGE_LABELS[value]}</option>)}</select><div className="library-row-menu" ref={menu===project.id ? rowMenu : undefined}><button className="icon-button" aria-label={`管理项目 ${project.id}`} aria-expanded={menu===project.id} disabled={!!pending} onClick={()=>setMenu(menu===project.id?'':project.id)}>{pending===project.id?<LoaderCircle size={16} className="spin"/>:<MoreHorizontal size={18}/>}</button>{menu===project.id&&<div role="menu">{project.trashed?<button role="menuitem" onClick={()=>void change(project,{trashed:false})}><RotateCcw size={14}/>恢复项目</button>:<><button role="menuitem" onClick={()=>void change(project,{archived:!project.archived})}><Archive size={14}/>{project.archived?'取消归档':'归档项目'}</button><button role="menuitem" className="library-trash-action" onClick={()=>void change(project,{trashed:true})}><Trash2 size={14}/>移至回收站</button></>}</div>}</div>
    </article>;
  })}</div>:<div className="library-empty">
    <FileArchive size={30}/>
    <h2>{unavailable?'当前'+topicNoun+'暂不可用':filtered?'没有匹配的论文':scope==='trash'?'回收站为空':scope==='archived'?'暂无归档论文':topic?'当前'+topicNoun+'暂无论文':'开始下一篇论文'}</h2>
    {unavailable ? <button className="academic-secondary" onClick={onRefresh}><RotateCcw size={14}/>重新读取</button> :
      filtered ? <button className="academic-secondary" onClick={()=>{setQuery('');setStage('all');search.current?.focus();}}>清除筛选</button> :
      scope==='all' && <div className="paper-empty-actions">
        {topic && <button className="academic-primary" onClick={()=>onCreate('new')}><Plus size={15}/>新建论文</button>}
        <button className={topic?'academic-secondary':'button primary'} onClick={onUpload}><Upload size={15}/>上传 ZIP 项目</button>
      </div>}
  </div>}
 </main></div></div>;
}
