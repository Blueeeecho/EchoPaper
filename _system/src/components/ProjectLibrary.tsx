import {api, json} from '../api';
import {RenameProject} from './ProjectTitleField';
import ConferenceCountdown from '../academic/ConferenceCountdown';
import {paperDirectory, paperRows, paperUpdated, type PaperListScope} from '../academic/paperDirectory';
import type {PaperTopic} from '../academic/researchContext';
import {useEffect, useMemo, useRef, useState} from 'react';
import {Archive, ArrowDownWideNarrow, ArrowRight, Bookmark, BookOpen, ChevronDown, FileArchive, FileCode2, FolderOpen, LoaderCircle, MoreHorizontal, Pencil, Plus, RotateCcw, Search, Trash2, Upload, X} from 'lucide-react';
import {projectDisplayTitle, STAGES, STAGE_LABELS, type Project, type Stage} from '../../shared/types';
import {initialWorkspace} from '../workspaceSession';
import {readList, useListMemory} from '../academic/directoryVisit';
import {portableWorkspace} from '../workspaceScope';
import '../project-library.css';

export type CreateMode = 'empty' | 'new' | 'import';
const topicNoun = portableWorkspace ? '项目' : '课题';
type Props = {
  projects: Project[];
  paperTopics: PaperTopic[];
  activeTopicId?: string;
  onOpen: (id: string) => void;
  onCreate: (mode: CreateMode) => void;
  onUpload: () => void;
  onPatched: (project: Project) => void;
  onRefresh: () => void;
  notify: (message: string, error?: boolean) => void;
};

const dateFormat = new Intl.DateTimeFormat('zh-CN', {year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit'});

export default function ProjectLibrary({projects, paperTopics, activeTopicId, onOpen, onCreate, onUpload, onPatched, onRefresh, notify}: Props) {
  const [previous] = useState(() => readList('papers'));
  const [scope, setScope] = useState<PaperListScope>(previous?.scope ?? 'current');
  // Topic context helps with creation and labels. Only an explicit click narrows this visit.
  const [onlyTopic, setOnlyTopic] = useState<string>();
  const [stage, setStage] = useState(previous?.stage ?? 'all');
  const [query, setQuery] = useState(previous?.query ?? '');
  const [sort, setSort] = useState(previous?.sort ?? 'updated');
  const list = useRef<HTMLElement>(null);
  const [retainedTop, setRetainedTop] = useState(0);
  useListMemory('papers', {topicId:activeTopicId, scope, stage, query, sort}, !onlyTopic, list);
  const [newOpen, setNewOpen] = useState(false);
  const [menu, setMenu] = useState('');
  const [pending, setPending] = useState('');
  const [editing, setEditing] = useState<Project>();
  const [recent] = useState(() => initialWorkspace().projectId);
  const newMenu = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const rowMenu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (!newMenu.current?.contains(event.target as Node)) setNewOpen(false);
      if (!rowMenu.current?.contains(event.target as Node)) setMenu('');
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
      (rowMenu.current ?? newMenu.current)?.querySelector('button')?.focus();
      setNewOpen(false);
      setMenu('');
    };
    if (!menu && !newOpen) return;
    const active = rowMenu.current ?? newMenu.current;
    active?.querySelector('[role="menu"]')?.scrollIntoView({block:'nearest'});
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [menu, newOpen]);

  const topicId = onlyTopic === activeTopicId ? onlyTopic : undefined;
  const {groups, byPaper, topic} = useMemo(() => paperDirectory(projects, paperTopics, topicId), [projects, paperTopics, topicId]);
  const inScope = groups[scope];
  const rows = useMemo(() => paperRows(inScope, byPaper, stage, query, sort), [inScope, byPaper, stage, query, sort]);
  const filtered = !!query.trim() || stage !== 'all';
  const unavailable = !!topicId && !topic;
  const showPriorities = !topicId || groups.current.length > 0;
  const resume = showPriorities && groups.current.find(project => project.id === recent);
  const scopeName = topicId ? topic?.title || '暂不可用' : '全部论文';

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
  // A short result set would clamp scrollTop and move the controls away from the pointer.
  // Keep only the viewport already in use. Release it when the user scrolls back to the top.
  function keepViewport() {
    setRetainedTop(Math.max(0, list.current?.scrollTop ?? 0));
  }
  function selectScope(value: PaperListScope) {
    if (scope !== value) {
      keepViewport();
      setScope(value);
      setStage('all');
    }
    setMenu('');
  }
  function resetFilters() {
    keepViewport();
    setQuery('');
    setStage('all');
    search.current?.focus();
  }

  return <div className="project-library paper-list-v2"><div className="library-layout"><main ref={list} className="library-main"
    onScroll={retainedTop ? event => { if (event.currentTarget.scrollTop <= 0) setRetainedTop(0); } : undefined}>
    <div className="paper-list-content" style={retainedTop ? {minHeight: `calc(100% + ${retainedTop}px)`} : undefined}>
    <header className="paper-list-head">
      <h1>论文写作</h1>
      {(activeTopicId || paperTopics.length) ? <div className="paper-topic-scope">
        <span className="paper-topic-caption" role="status">
          <FolderOpen size={15} aria-hidden="true"/>
          {topicId && <span>当前{topicNoun}</span>}
          <strong title={scopeName}>{scopeName}</strong>
        </span>
        {activeTopicId && <button type="button" className="paper-topic-switch" onClick={() => {
          setOnlyTopic(topicId ? undefined : activeTopicId);
          setMenu('');
        }}>{topicId ? '查看全部论文' : '只看当前' + topicNoun}</button>}
      </div> : null}
      <div className="paper-list-actions">
        <button className="icon-button" aria-label="刷新论文列表" title="刷新" onClick={onRefresh}><RotateCcw size={15}/></button>
        <div className="library-new" ref={newMenu}>
          <button className="library-new-button" aria-expanded={newOpen} onClick={() => {setMenu(''); setNewOpen(!newOpen);}}>
            <Plus size={16}/>新建或导入<ChevronDown size={13}/>
          </button>
          {newOpen && <div className="library-new-menu" role="menu">
            <button role="menuitem" onClick={() => {setNewOpen(false); onCreate('empty');}}><FileCode2 size={15}/>新建空项目</button>
            <button role="menuitem" onClick={() => {setNewOpen(false); onCreate('new');}}><BookOpen size={15}/>使用模板新建</button>
            <hr/>
            <button role="menuitem" onClick={() => {setNewOpen(false); onUpload();}}><Upload size={15}/>上传 ZIP 项目</button>
            <button role="menuitem" onClick={() => {setNewOpen(false); onCreate('import');}}><FolderOpen size={15}/>导入本地文件夹</button>
          </div>}
        </div>
      </div>
    </header>
    {showPriorities && <div className="writing-priorities">
      {resume && <button className="paper-resume" title={projectDisplayTitle(resume)} onClick={() => onOpen(resume.id)}>
        <span className="resume-label"><Bookmark size={14} aria-hidden="true"/>上次打开</span>
        <strong>{projectDisplayTitle(resume)}</strong>
        <span className="resume-action">继续写作<ArrowRight size={15} aria-hidden="true"/></span>
      </button>}
      <ConferenceCountdown papers={groups.current} mode="writing"/>
    </div>}
    <div className="paper-list-filters" onChangeCapture={keepViewport}>
      <nav className="paper-filter-pills" aria-label="筛选论文">
        {([['current','当前论文'], ['archived','已归档'], ['trash','回收站']] as const).map(([value, label]) =>
          <button key={value} aria-pressed={scope === value} onClick={() => selectScope(value)}>
            {label}<span>{groups[value].length}</span>
          </button>)}
      </nav>
      <div className="library-controls">
        <div className="library-search">
          <Search size={15}/>
          <input ref={search} aria-label="搜索论文" placeholder={paperTopics.length ? '搜索标题、' + topicNoun + '、编号、会议或文件' : '搜索标题、编号、会议或文件'} value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Escape') setQuery('');
              if (event.key === 'Enter' && rows.length === 1 && !rows[0].trashed) onOpen(rows[0].id);
            }}/>
          {query && <button aria-label="清空搜索" onClick={() => {setQuery(''); search.current?.focus();}}><X size={14}/></button>}
        </div>
        <label className="library-sort paper-stage-filter">
          <select aria-label="筛选写作阶段" value={stage} onChange={event => setStage(event.target.value)}>
            <option value="all">全部阶段</option>
            {STAGES.map(value => <option value={value} key={value}>{STAGE_LABELS[value]} ({inScope.filter(project => project.stage === value).length})</option>)}
          </select>
        </label>
        <label className="library-sort"><ArrowDownWideNarrow size={15}/>
          <select aria-label="论文排序" value={sort} onChange={event => setSort(event.target.value)}>
            <option value="updated">最近更新</option><option value="name">论文名称</option>
          </select>
        </label>
      </div>
    </div>
    {filtered && <div className="paper-search-summary" role="status">
      找到 {rows.length} 篇论文<button onClick={resetFilters}>清除筛选</button>
    </div>}
    {rows.length ? <div className="library-projects">{rows.map(project => {
        const date = new Date(paperUpdated(project));
        const main = project.targets[0]?.main;
        const display = projectDisplayTitle(project);
        const otherTopics = byPaper.get(project.id)?.filter(item => item.id !== topicId) ?? [];
        const ownership = otherTopics.length
          ? (topicId ? '另属 · ' : '') + otherTopics.map(item => item.title).join('、')
          : !topicId && paperTopics.length ? '未关联在研' + topicNoun : '';
        return <article className="library-project-row" key={project.id}>
          <button className="library-project-info" disabled={!!project.trashed} onClick={() => onOpen(project.id)}
            title={[display, ownership, main].filter(Boolean).join('\n')}>
            <span className="library-project-title">{display}</span>
            <span className="library-project-meta">
              {display !== project.id && <span>{project.id}</span>}
              {project.venue && project.venue !== project.id && <span>{project.venue}</span>}
              {ownership && <span className="paper-topic-attribution" title={ownership}><FolderOpen size={13} aria-hidden="true"/><span>{ownership}</span></span>}
              {Number.isFinite(date.getTime()) && <time dateTime={paperUpdated(project)}>更新于 {dateFormat.format(date)}</time>}
            </span>
          </button>
          {project.trashed ? <button className="academic-secondary paper-restore" disabled={!!pending} onClick={() => void change(project, {trashed:false})}>
            <RotateCcw size={14}/>{project.archived ? '恢复到归档' : '恢复'}
          </button> : <>
            <button type="button" className="library-rename-project" aria-label={`改名 · ${project.id}`} title="修改项目名称" disabled={!!pending}
              onClick={()=>{setMenu(''); setEditing(project);}}><Pencil size={14}/>改名</button>
            <select className="project-stage-select" aria-label={`写作阶段 · ${project.id}`} title="更改写作阶段" value={project.stage}
              disabled={!!pending} onChange={event => void change(project, {stage:event.target.value as Stage})}>
              {STAGES.map(value => <option value={value} key={value}>{STAGE_LABELS[value]}</option>)}
            </select>
            <div className="library-row-menu" ref={menu === project.id ? rowMenu : undefined}>
              <button className="icon-button" aria-label={`管理项目 ${project.id}`} aria-expanded={menu === project.id} disabled={!!pending}
                onClick={() => {setNewOpen(false); setMenu(menu === project.id ? '' : project.id);}}>
                {pending === project.id ? <LoaderCircle size={16} className="spin"/> : <MoreHorizontal size={18}/>}
              </button>
              {menu === project.id && <div role="menu">
                <button role="menuitem" onClick={() => void change(project, {archived:!project.archived})}>
                  <Archive size={14}/>{project.archived ? '取消归档' : '归档项目'}
                </button>
                <button role="menuitem" className="library-trash-action" onClick={() => void change(project, {trashed:true})}><Trash2 size={14}/>移至回收站</button>
              </div>}
            </div>
          </>}
        </article>;
      })}</div> : <div className="library-empty">
        <FileArchive size={30}/>
        <h2>{unavailable ? '当前' + topicNoun + '暂不可用' : filtered ? '没有匹配的论文' : scope === 'trash' ? '回收站为空' : scope === 'archived' ? '暂无归档论文' : topic ? '当前' + topicNoun + '暂无论文' : '还没有论文'}</h2>
        {unavailable ? <button className="academic-secondary" onClick={onRefresh}><RotateCcw size={14}/>重新读取</button> :
          scope === 'current' && !filtered && <div className="paper-empty-actions">
            {topic && <button className="academic-primary" onClick={() => onCreate('new')}><Plus size={15}/>新建论文</button>}
            <button className={topic ? 'academic-secondary' : 'button primary'} onClick={onUpload}><Upload size={15}/>上传 ZIP 项目</button>
          </div>}
      </div>}
    </div>
  </main></div>
    {editing && <RenameProject initial={editing} current={projects.find(p=>p.id===editing.id)??editing}
      busy={!!pending} onClose={()=>setEditing(undefined)} onSave={change}/>}
  </div>;
}
