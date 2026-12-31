import NewProjectModal, {Modal} from './components/NewProjectModal';
import { workspaceLocal as localStorage, workspaceSession as sessionStorage, workspaceToken } from './workspaceScope';
import type {PaperTopic} from './academic/researchContext';
import type {PaperEvidenceIntent} from './academic/navigation';
import PaperEvidencePanel from './academic/PaperEvidencePanel'
import ExcerptPicker from './components/ExcerptPicker';
import HubDialog from './academic/HubDialog';
import './academic/ResearchMap.css';
import ResearchMap from './academic/ResearchMap';
import {RESEARCH_BASIS_PATH,RESEARCH_BASIS_TEMPLATE} from '../shared/research-basis';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { pluginMode } from './workbenchMode';
import { privateOutline, requestHostTask } from './hostHandoff';
import {useToasts} from './useToasts';
import { EditorView, type ViewUpdate } from '@codemirror/view';
import {isolateHistory} from '@codemirror/commands';
import {writingProvenance,mapProvenance,editorRanges} from './writingProvenance';
import {validateProvenance,type ProvenanceRange} from '../shared/writing-provenance';
import type {AcceptedEdit} from './editReview';
import WritingSources from './components/WritingSources';
import './writing-provenance.css';
import { editorCommands, compilesOnSave } from './editorCommands';
import { beginPaneResize } from './paneResize';
import PaperSwitcher from './components/PaperSwitcher';
import {openEditorDraft,sameProvenance} from './editorDraft';
import SourceEditor,{type EditorHistoryAvailability} from './components/SourceEditor';
import {undo,redo} from '@codemirror/commands';
import BuildProgress from './components/BuildProgress';
import BuildIssuesPanel from './components/BuildIssuesPanel';
import { resolveIssueBuild, buildIssueVersionNotices, type BuildIssueFilter } from './buildIssueNavigation';
import { readWritingDraft } from './writingDraft';
import './writing-tools.css';
import WritingSelectionMenu from './components/WritingSelectionMenu';
import {replaceSelectedText, type EditSelection, type WritingQuote} from './selectionContext';
import {issueLabels,buildStatusLabel,issueCounts} from './buildIssueSummary';
import { autocompletion } from '@codemirror/autocomplete';
import type { ReferenceIndex } from '../shared/reference-types';
import type { PdfSyncForward, PdfSyncInverse } from '../shared/sync-types';
import { referenceCompletion } from './referenceCompletion';
import { latexCompletion } from './latexCompletion';
import { sourceLocationEffect } from './sourceLocation';
import './text-selection.css';
import SelectionTranslation from './components/SelectionTranslation';
import { findSourceWord,sourceWordAt,scoreWordContext,type SyncWordHint } from './syncWords';
import { migrateBrowserChats } from './migrateChats';
import ReferencePanel from './components/ReferencePanel';
import Backups from './components/Backups';
import KeyboardHelp from './components/KeyboardHelp';
import ToolbarMenu from './components/ToolbarMenu';
import ConferenceDropdown from './components/ConferenceDropdown';
import DeadlineCountdown from './components/DeadlineCountdown';
import { AlertCircle, AlertTriangle, Archive, BookOpen, Check, CheckCircle2, ChevronDown, Circle, CircleHelp, Columns2, Crosshair, Download, FileCode2, Files, FileText, FolderPlus, History, LoaderCircle, MessageSquareText, Pencil, Play, RefreshCw, Save, Search, Settings2, Sparkles, Square, Terminal, X, Languages, Undo2, Redo2, Home, Highlighter } from 'lucide-react';
import { projectDisplayTitle, STAGES, STAGE_LABELS, type Build, type FileDocument, type FileEntry, type Project, type Stage } from '../shared/types';
import { api, ApiError, downloadText, json, prettyDate, queryPath } from './api';
import { subscribeWorkspaceEvents } from './workspaceEvents';
import PdfPreview from './components/PdfPreview';
import type { AssistantSend, TaskStartInput } from './components/AiPanel';
import { useProjectTasks } from './useProjectTasks';
import { bindEditorSessionPageLifecycle, createEditorSession } from './editorSessions';
import FileTree from './components/FileTree';
import FileNameDialog, {type FileAction} from './components/FileNameDialog';
import {fileParent} from './fileTreeTargets';
import {managedEntry, renamedPath} from '../shared/project-entry';
import { ProjectSettings, Reviews, Submissions, Versions } from './components/Lifecycle';
import { academicPath } from './academic/navigation';

import{initialWorkspace,workspaceSessionKey,normalizeWorkspaceSession,readSession,writeSession,resumeFile,type WorkspaceSession,type WorkspaceView}from'./workspaceSession';

const VersionCompare = lazy(() => import('./components/VersionCompare'));
const AiPanel = lazy(() => import('./components/AiPanel'));
const AiEditDialog = lazy(() => import('./components/AiEditDialog'));

const noDiagnostics:import('../shared/types').Diagnostic[]=[];
type View=WorkspaceView;
type ProjectConfigConflict = { projectId: string; attempted: Partial<Project>; current?: Project };
const pathUrl = (id: string) => `/api/projects/${encodeURIComponent(id)}`;
const textual = (path: string) => !/\.(pdf|png|jpg|jpeg|gif|webp|ico|zip|gz|woff2?|ttf|otf|eps|mp4|docx|pptx|xlsx)$/i.test(path);
const paperSessionKey = (id: string) => `${workspaceSessionKey}:paper:${id}`;
function bufferDirty(base:FileDocument|null,text:string,ranges:readonly ProvenanceRange[]) {
  return !!base && (base.content!==text||!sameProvenance(base.provenance,ranges));
}
function readPaperSession(id: string): WorkspaceSession | undefined {
  const saved = normalizeWorkspaceSession(readSession(paperSessionKey(id)));
  return saved?.projectId === id ? saved : undefined;
}
type FrozenWordSource={path:string;line:number;column?:number;stale:boolean;warning?:string};
const frozenWordSource=(buildId:string,hint:SyncWordHint)=>api<FrozenWordSource>(`/api/builds/${encodeURIComponent(buildId)}/sync/word?${new URLSearchParams({word:hint.word,before:hint.before,after:hint.after})}`);

const statusLabel = buildStatusLabel;
const checkStatusLabels: Record<Build['status'], string> = {queued:'排队中',running:'检查中',succeeded:'检查完成',failed:'编译失败',cancelled:'已取消'};

export interface PaperHubNavigation { active:boolean; onMissing:(id:string)=>void; backToDirectory:()=>void; currentTopic?:string; onProjectsChange?:(projects:Project[],topics?:PaperTopic[],paperId?:string)=>void; route:{paperEvidence?:PaperEvidenceIntent;paperId:string;paperView?:WorkspaceView;paperFile?:string;reviewId?:string}; navigate:(path:string,replace?:boolean)=>void; registerGuard:(guard:(()=>Promise<boolean>)|undefined)=>void }
export default function App({hub}:{hub:PaperHubNavigation}) {
  const projectId = hub.route.paperId;
  const view = hub.route.paperView || 'writing';
  const [initialSession]=useState(()=>{
    const recent=initialWorkspace(),id=projectId;
    const saved=readPaperSession(id)||(recent.projectId===id?recent:{...recent,projectId:id,path:'',targetId:'',aiOpen:false});
    return saved;
  });
  const bootSession=useRef<WorkspaceSession|undefined>(initialSession);
  const [projects, setProjects] = useState<Project[]>([]);
  const projectListRef = useRef(projects);
  projectListRef.current = projects;
  const [index,setIndex]=useState<{paperId?:string;topics?:PaperTopic[]}>();
  const [indexError,setIndexError]=useState('');
  const indexRequest=useRef<AbortController|null>(null);
  const paperTopics=index?.topics;
  useEffect(()=>{
    if(index)hub.onProjectsChange?.(projects,index.topics,index.paperId);
  },[projects,index,hub.onProjectsChange]);
  const [projectConfigConflict,setProjectConfigConflict]=useState<ProjectConfigConflict>();
  const [aiWidth,setAiWidth]=useState(()=>{try{const v=Number(localStorage.getItem('echopaper:ai-width'));return v>=300&&v<=1200?v:420;}catch{return 420;}});
  const aiResizeCleanup=useRef<(()=>void)|undefined>(undefined);
  // Drag the assistant's left edge to resize it; the width is remembered per browser.
  function startAiResize(event:React.PointerEvent<HTMLDivElement>){if(event.button!==0)return;const host=event.currentTarget.nextElementSibling as HTMLElement|null;if(!host)return;event.preventDefault();aiResizeCleanup.current?.();const right=host.getBoundingClientRect().right,max=Math.max(320,Math.round(window.innerWidth*0.55));let last=aiWidth;document.body.classList.add('resizing-ai');aiResizeCleanup.current=beginPaneResize(window,event.currentTarget,event.pointerId,right-max,Math.max(1,max-320),percent=>{last=Math.round(max-(max-320)*percent/100);setAiWidth(last);},{minimum:0,maximum:100,onFinish:()=>{document.body.classList.remove('resizing-ai');try{localStorage.setItem('echopaper:ai-width',String(last));}catch{}}});}
  const [evidenceIntent,setEvidenceIntent]=useState<PaperEvidenceIntent>();
  const [evidenceOpen,setEvidenceOpen]=useState(false);const [excerptsOpen,setExcerptsOpen]=useState(false);const evidenceGuard=useRef<(()=>boolean)|undefined>(undefined);const registerEvidenceGuard=useCallback((fn:(()=>boolean)|undefined)=>{evidenceGuard.current=fn;},[]);
  const [projectConfigSaving,setProjectConfigSaving]=useState(false);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [treeError, setTreeError] = useState('');
  const treeRequest = useRef<AbortController | undefined>(undefined);
  const externalRequest = useRef<AbortController | undefined>(undefined);
  const [selectedPath, setSelectedPath] = useState('');
  const [doc, setDoc] = useState<FileDocument | null>(null);
  const [content, setContent] = useState('');
  const [provenance,setProvenance]=useState<readonly ProvenanceRange[]>([]);
  const provenanceRef=useRef<readonly ProvenanceRange[]>([]);
  const displayedRanges=useMemo(()=>editorRanges(content,provenance),[content,provenance]);
  const updateProvenance=useCallback((ranges:readonly ProvenanceRange[])=>{
    if(!sameProvenance(provenanceRef.current,ranges)){provenanceRef.current=ranges;setProvenance(ranges);}
  },[]);
  const [sourceGeneration,resetSource]=useState(0);
  const [showProvenance,setShowProvenance]=useState(()=>{try{return localStorage.getItem('echopaper:writing-provenance')!=='false';}catch{return true;}});
  const toggleProvenance=()=>{const next=!showProvenance;setShowProvenance(next);try{localStorage.setItem('echopaper:writing-provenance',String(next));}catch{/* display preference is optional */}};
  const resetProvenance=useCallback((file:FileDocument,ranges:readonly ProvenanceRange[]=file.provenance??[])=>{
    updateProvenance(validateProvenance(ranges,file.content.length)??[]);
    resetSource(old=>old+1);
  },[updateProvenance]);
  const [conflict, setConflict] = useState<FileDocument | null>(null);
  const conflictRef = useRef(conflict); conflictRef.current = conflict;
  const [editorBarrierLocked, setEditorBarrierLocked] = useState(false);
  const editorBarrierLockedRef = useRef(false);
  const editorSession = useRef<ReturnType<typeof createEditorSession> | undefined>(undefined);
  const bufferVersion = useRef(0);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [savedAt, setSavedAt] = useState('');
  const [builds, setBuilds] = useState<Build[]>([]);
  const [targetId, setTargetId] = useState(initialSession.targetId);
  const [connected, setConnected] = useState(false);
  const loading=!index||!!(index.paperId&&index.paperId!==hub.route.paperId);
  const [createOpen, setCreateOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [searchResults, setSearchResults] = useState<{ path: string; line: number; text: string }[]>([]);
  const {toasts,notify,dismiss:dismissToast}=useToasts();
  const [issueFilter, setIssueFilter] = useState<BuildIssueFilter>('problems');
  const [consoleTab, setConsoleTab] = useState<'issues' | 'log'>('issues');
  const [taskBuildId, setTaskBuildId] = useState('');
  const pendingTaskPreview = useRef('');
  const [consoleOpen, setConsoleOpen] = useState(() => localStorage.getItem('motai:focus:console:v1') === 'true');
  const [showProjects, setShowProjects] = useState(false);
  const [showFiles, setShowFiles] = useState(() => localStorage.getItem('motai:focus:files:v1') === 'true');
  const [writingPane,setWritingPane]=useState<'source'|'pdf'>('source');
  const [aiOpen, setAiOpen] = useState(!pluginMode && initialSession.aiOpen);
  const [aiStarted, setAiStarted] = useState(false);
  const [editorPercent, setEditorPercent] = useState(initialSession.editorPercent);
  const [helpOpen, setHelpOpen] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [conferenceOpen,setConferenceOpen]=useState(false);
  useEffect(()=>setConferenceOpen(false),[projectId]);
  const [lineTarget, setLineTarget] = useState<{line:number;hint?:SyncWordHint;column?:number}>();
  const [referenceOpen, setReferenceOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [chatQuote, setChatQuote] = useState<WritingQuote>();
  const [aiEditSelection, setAiEditSelection] = useState<EditSelection>();
  const [previewBuildId, setPreviewBuildId] = useState('');
  const [syncJump, setSyncJump] = useState<{id:number;buildId:string;locations:PdfSyncForward['locations'];hint?:SyncWordHint}>();
  const [syncNotice,setSyncNotice]=useState('');
  const syncRequest=useRef(0);
  const [references, setReferences] = useState<ReferenceIndex>({entries:[],labels:[],warnings:[]});
  const chatFlush = useRef<(() => Promise<void>) | undefined>(undefined);
  const captureChatFlush = useCallback((flush: (() => Promise<void>) | undefined) => { chatFlush.current = flush; }, []);
  const assistantSend = useRef<{ projectId: string; send: AssistantSend } | undefined>(undefined);
  const pendingAssistantInputs = useRef<{ projectId: string; targetId: string; input: TaskStartInput }[]>([]);
  const upload = useRef<HTMLInputElement>(null);
  const uploadDirectory=useRef('manuscript');
  const [fileDirectory,setFileDirectory]=useState('manuscript'),[fileUploading,setFileUploading]=useState(false),[fileAction,setFileAction]=useState<FileAction>();
  useEffect(()=>{setFileDirectory('manuscript');setFileAction(undefined);},[projectId]);
  const contentRef = useRef(content); const docRef = useRef(doc); const projectRef = useRef(projectId); const pathRef = useRef(selectedPath); const savingRef = useRef<Promise<boolean> | null>(null); const pendingExternal = useRef(false); const editorRef = useRef<EditorView | null>(null);
  const [editorHistory,setEditorHistory]=useState<EditorHistoryAvailability>({canUndo:false,canRedo:false});
  const captureHistory=useCallback((next:EditorHistoryAvailability)=>setEditorHistory(old=>old.canUndo===next.canUndo&&old.canRedo===next.canRedo?old:next),[]);
  const runEditorHistory=(command:typeof undo)=>{const editor=editorRef.current;if(!editor||editor.state.readOnly||editor.composing||fileLoading)return;command(editor);editor.focus();};
  const captureEditor = useCallback((editor:EditorView)=>{editorRef.current=editor;},[]);
  const resizeCleanup=useRef<(()=>void)|undefined>(undefined);
  const loadAbort=useRef<AbortController|undefined>(undefined);
  const draftPersistTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const sessionSyncTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const editorDraft = useRef<ReturnType<typeof openEditorDraft> | undefined>(undefined);
  const flushLocalDraft=useCallback(()=>{
    clearTimeout(draftPersistTimer.current);draftPersistTimer.current=undefined;
    const id=projectRef.current,path=pathRef.current,base=docRef.current,text=contentRef.current;
    if(!base||!id||!path||loadedProject.current!==id||base.path!==path)return;
    const draft = editorDraft.current;
    if (!draft || draft.projectId !== id || draft.path !== path) return;
    try {
      if (!draft.sync(base, text, provenanceRef.current) && bufferDirty(base,text,provenanceRef.current)) {
        notify('另一个标签页更新了草稿，本页内容尚未备份。请及时保存。', true);
      }
    } catch { notify('浏览器草稿读写失败，请及时保存文件。', true); }
  },[notify]);
  useEffect(()=>()=>{resizeCleanup.current?.();aiResizeCleanup.current?.();document.body.classList.remove('resizing-ai');loadAbort.current?.abort();treeRequest.current?.abort();externalRequest.current?.abort();clearTimeout(draftPersistTimer.current);clearTimeout(sessionSyncTimer.current);},[]);
  const currentLoad = useRef(0); const loadedProject = useRef('');
  contentRef.current = content; docRef.current = doc; projectRef.current = projectId; pathRef.current = selectedPath;
  const readCurrentContent = useCallback(() => loadedProject.current === projectRef.current && docRef.current ? contentRef.current : '', []);
  const listedProject = projects.find(p => p.id === projectId && !p.trashed);
  // Keep a live document mounted even when a later directory read omits it.
  // Never reuse that metadata for a new route or send it back to the directory.
  const admittedPaper = useRef<Project | undefined>(undefined);
  const project = listedProject ?? (admittedPaper.current?.id === projectId
    ? admittedPaper.current : undefined);
  const detached = !!project && !listedProject;
  const validSelection = !!project;
  useEffect(() => { admittedPaper.current = project; }, [project]);
  const tasks = useProjectTasks(pluginMode ? '' : projectId);
  const targetRef = useRef(targetId); targetRef.current = targetId;
  const isDirty = bufferDirty(doc,content,provenance);
  const latest = useMemo(() => builds.filter(b => b.targetId === targetId).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0], [builds, targetId]);
  const lastSuccess = useMemo(() => builds.filter(b => b.targetId === targetId && b.status === 'succeeded' && b.pdf).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0], [builds, targetId]);
  const busyBuild = latest && ['queued', 'running'].includes(latest.status);
  const previewBuild = builds.find(b => b.id === previewBuildId && b.targetId === targetId && b.status === 'succeeded' && b.pdf) || lastSuccess;
  const previewIdentity=useRef(''); previewIdentity.current=`${projectId}:${targetId}:${previewBuild?.id||''}`;
  const pdfUrl = previewBuild?.pdf ? `/api/builds/${encodeURIComponent(previewBuild.id)}/artifacts/${encodeURIComponent(previewBuild.pdf)}` : undefined;
  const selectedTarget = project?.targets.find(t => t.id === targetId);
  const handoffWorkspaceKey = /^[a-f0-9]{32}$/.test(workspaceToken ?? '') ? workspaceToken : undefined;
  const canHandOffWriting = !!(handoffWorkspaceKey && listedProject && !listedProject.archived && !projectConfigSaving && !projectConfigConflict &&
    selectedTarget?.main.startsWith('manuscript/') && doc && doc.path === selectedPath &&
    loadedProject.current === projectId && /^manuscript\/.+\.(?:tex|bib|md|txt)$/i.test(selectedPath) &&
    !fileLoading && !isDirty && !saving && !conflict && !editorBarrierLocked && !privateOutline(doc.path, doc.content));
  const saveCompiles = !!selectedTarget && compilesOnSave(selectedPath, selectedTarget.main);
  const relevantDirty = isDirty && !!selectedTarget && selectedPath.startsWith(selectedTarget.main.slice(0, selectedTarget.main.lastIndexOf('/') + 1));
  const stale = !!lastSuccess && (!!lastSuccess.stale || latest?.status !== 'succeeded' || relevantDirty);
  useEffect(()=>setSyncNotice(''),[previewBuild?.id]);
  const diagnostics = latest?.diagnostics || noDiagnostics;
  const diagnosticCounts=useMemo(()=>issueCounts(diagnostics),[diagnostics]);
  const errors=diagnosticCounts.error+diagnosticCounts.reference,warnings=diagnosticCounts.warning;
  const sourceDiagnostics=diagnostics;
  const consoleBuild = resolveIssueBuild(builds, projectId, targetId, taskBuildId);
  const checkVersionNotices = buildIssueVersionNotices(consoleBuild, previewBuild, latest);
  const consoleCounts = issueCounts(consoleBuild?.diagnostics || []);
  useEffect(() => setTaskBuildId(''), [projectId]);
  const diagnosticsStale=Boolean(latest?.stale||relevantDirty);
  const previousCompile=useRef<{id?:string;status?:string;project?:string;target?:string}>({});
  useEffect(()=>{const before=previousCompile.current;if(before.project===projectId&&before.target===targetId&&['queued','running'].includes(before.status||'')&&latest?.status==='failed'){setConsoleTab('issues');setConsoleOpen(true);}previousCompile.current={id:latest?.id,status:latest?.status,project:projectId,target:targetId};},[latest?.id,latest?.status,projectId,targetId]);
  const captureAssistantSend = useCallback((send: AssistantSend | undefined) => {
    if (!send) { if (assistantSend.current?.projectId === projectId) assistantSend.current = undefined; return; }
    assistantSend.current = { projectId, send };
    const pending = pendingAssistantInputs.current.filter(item => item.projectId === projectId);
    pendingAssistantInputs.current = pendingAssistantInputs.current.filter(item => item.projectId !== projectId);
    for (const item of pending) {
      if (item.targetId !== targetRef.current) notify('编译目标已切换，请重新发起快捷操作。', true);
      else void send(item.input).catch(error => notify(error.message, true));
    }
  }, [projectId, notify]);

  const refreshReferences = useCallback(async (id: string) => { const value = await api<ReferenceIndex>(`${pathUrl(id)}/references`); if (projectRef.current === id) setReferences(value); }, []);
  useEffect(() => { setReferences({entries:[],labels:[],warnings:[]}); setPreviewBuildId(''); setSyncJump(undefined);setSyncNotice(''); if(projectId && validSelection) void refreshReferences(projectId).catch(()=>{}); }, [projectId, validSelection, refreshReferences]);
  useEffect(() => { setPreviewBuildId(pendingTaskPreview.current); pendingTaskPreview.current = ''; setSyncJump(undefined);setSyncNotice(''); }, [targetId]);
  const completionRoot=selectedTarget?.main.slice(0,selectedTarget.main.lastIndexOf('/'));
  const sourceCompletion = useMemo(() => autocompletion({defaultKeymap:false,interactionDelay:0,activateOnTyping:true,activateOnCompletion:completion=>/^\\(?:input|include|includegraphics|bibliography|addbibresource|cite[a-z]*|(?:eq)?ref)$/.test(completion.label),override:[referenceCompletion(references),...(/\.(?:tex|sty|cls)$/i.test(selectedPath)?[latexCompletion(files,selectedPath,completionRoot)]:[])]}), [references,files,selectedPath,completionRoot]);
  // Expand to the full directory on demand. Opening/closing the sidebar must not remount an editor.
  const requestedPaper=pluginMode&&!showProjects&&(!index||index.paperId)?hub.route.paperId:undefined;
  const refreshProjects = useCallback(async () => {
    indexRequest.current?.abort();
    const controller=indexRequest.current=new AbortController();
    const query=new URLSearchParams({withTopics:'1'});
    if(requestedPaper)query.set('paperId',requestedPaper);
    try {
      const result=await api<{projects:Project[];paperTopics?:PaperTopic[]}>('/api/projects?'+query,{signal:controller.signal});
      if(controller.signal.aborted)return;
      if(!Array.isArray(result.paperTopics))throw new Error('本地服务未提供论文索引。请重启 EchoPaper 后重试。');
      setProjects(result.projects);
      setIndex({paperId:requestedPaper,topics:result.paperTopics});
      setIndexError('');
    } catch(error){
      if(!controller.signal.aborted)setIndexError(error instanceof Error?error.message:'论文索引读取失败');
    }
  },[requestedPaper]);
  const refreshFiles = useCallback(async (id: string) => {
    treeRequest.current?.abort();
    const controller = treeRequest.current = new AbortController();
    try {
      const {files} = await api<{files: FileEntry[]}>(`${pathUrl(id)}/files`, {signal:controller.signal, timeoutMs:12000});
      if (!controller.signal.aborted && projectRef.current === id) {
        setFiles(files);
        setTreeError('');
        return files;
      }
    } catch (error) {
      if (!controller.signal.aborted && projectRef.current === id) {
        setTreeError(error instanceof Error ? error.message : '暂时无法读取文件列表。');
        return null;
      }
    }
  }, []);
  const refreshBuilds = useCallback(async (id: string) => { const result = await api<{ builds: Build[] }>(`${pathUrl(id)}/builds`); if (projectRef.current === id) setBuilds(result.builds); }, []);

  const loadFile = useCallback(async (path: string, line?: number, projectOverride?: string, hint?:SyncWordHint,column?:number) => {
    flushLocalDraft();
    externalRequest.current?.abort();
    loadAbort.current?.abort();
    const id = projectOverride || projectRef.current; if (!id) return;
    const token = ++currentLoad.current, controller = new AbortController();
    loadAbort.current = controller;
    pathRef.current = path; docRef.current = null; contentRef.current = ''; conflictRef.current = null; updateProvenance([]);
    setSelectedPath(path); setConflict(null); setLineTarget(line?{line,hint,column}:undefined); setDoc(null); setContent(''); setSavedAt(''); setSaveFailed(false); setFileError('');
    if (!textual(path)) { loadedProject.current=id;setFileLoading(false);return; }
    setFileLoading(true);
    try {
      const result = await api<FileDocument>(`${pathUrl(id)}/file?path=${queryPath(path)}`, {timeoutMs:15000,signal:controller.signal});
      if (token !== currentLoad.current || id !== projectRef.current || controller.signal.aborted) return;
      setDoc(result); docRef.current = result; loadedProject.current = id;
      let initial = result.content, ranges = result.provenance??[];
      editorDraft.current = undefined;
      try {
        editorDraft.current = openEditorDraft(localStorage, id, path);
        const draft = editorDraft.current.initial;
        if (draft && (draft.content !== result.content || draft.provenance!==undefined&&!sameProvenance(draft.provenance,result.provenance))) {
          initial = draft.content; ranges = draft.provenance??[];
          if (draft.baseHash !== result.hash || (draft.baseProvenanceHash??null)!==(result.provenanceHash??null)) { conflictRef.current = result; setConflict(result); }
          notify('已恢复此文件尚未保存的本地草稿');
        }
      } catch { notify('本地草稿无法读取，已保留原记录并显示磁盘版本。', true); }
      resetProvenance({...result,content:initial},ranges); setContent(initial); contentRef.current = initial;
    } catch (error) {
      if (token === currentLoad.current && id === projectRef.current && !controller.signal.aborted) {
        setFileError(error instanceof ApiError && error.status === 408 ? '读取超时，请重试。' : error instanceof Error ? error.message : '文件暂时无法读取。');
      }
    }
    finally { if (token === currentLoad.current) setFileLoading(false); }
  }, [notify, flushLocalDraft, updateProvenance, resetProvenance]);

  const inspectExternal = useCallback(async () => {
    const id = projectRef.current, path = pathRef.current, base = docRef.current;
    if (!id || !path || base?.path !== path) return;
    if (savingRef.current) { pendingExternal.current = true; return; }
    externalRequest.current?.abort();
    const controller = externalRequest.current = new AbortController();
    try {
      const disk = await api<FileDocument>(`${pathUrl(id)}/file?path=${queryPath(path)}`, {signal:controller.signal, timeoutMs:15000});
      if (controller.signal.aborted || projectRef.current !== id || pathRef.current !== path || docRef.current !== base) return;
      if (savingRef.current) { pendingExternal.current = true; return; }
      if (disk.hash === base.hash && disk.provenanceHash===base.provenanceHash && sameProvenance(disk.provenance,base.provenance)) return;
      if (bufferDirty(base,contentRef.current,provenanceRef.current) && bufferDirty(disk,contentRef.current,provenanceRef.current)) { conflictRef.current = disk; setConflict(disk); }
      else { resetProvenance(disk); setDoc(disk); docRef.current = disk; setContent(disk.content); contentRef.current = disk.content; conflictRef.current = null; setConflict(null); setSaveFailed(false); setSavedAt('已同步外部修改'); }
    } catch { /* preserve local draft when disk file disappears */ }
  }, [resetProvenance]);

  const save = useCallback(async (expectedOverride?: string, expectedProvenanceOverride?:string|null): Promise<boolean> => {
    const id = projectRef.current, path = pathRef.current;
    // Undo can make a buffer look clean while an earlier version is still being written.
    while (savingRef.current) {
      if (!await savingRef.current) return false;
    }
    if (projectRef.current !== id || pathRef.current !== path || (conflictRef.current && expectedOverride === undefined)) return false;
    const base = docRef.current, text = contentRef.current, ranges=provenanceRef.current;
    if (!base || !id || base.path !== path || !bufferDirty(base,text,ranges) && expectedOverride === undefined) return true;
    if (!projectListRef.current.some(p => p.id === id && !p.trashed)) {
      flushLocalDraft();
      notify('目录中找不到这篇论文。请先恢复论文并重新读取目录。', true);
      return false;
    }
    setSaving(true);
    const request = api<FileDocument>(`${pathUrl(id)}/file`, {
      ...json('PUT', {path, content:text, expectedHash:expectedOverride ?? base.hash, expectedProvenanceHash:expectedOverride===undefined?base.provenanceHash??null:expectedProvenanceOverride??null, provenance:ranges}), timeoutMs:6000
    }).then(result => {
      if (projectRef.current === id && pathRef.current === path) {
        setDoc(result); docRef.current = result; conflictRef.current = null; setConflict(null); setSaveFailed(false); setSavedAt('已保存 ' + new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }));
        if(contentRef.current===text&&sameProvenance(provenanceRef.current,ranges)&&!sameProvenance(result.provenance,ranges)){
          resetProvenance(result);notify('源码已保存，但段落修改记录未能保存。未确认的标记将不显示。',true);
        }
        flushLocalDraft();
      }
      return true;
    }, (error: unknown) => {
      if (projectRef.current === id && pathRef.current === path) {
        setSaveFailed(true);
        if (error instanceof ApiError && error.status === 409 && error.data.current) {
          conflictRef.current = error.data.current; setConflict(error.data.current);
        } else notify(error instanceof Error ? error.message : '文件保存失败', true);
      }
      return false;
    });
    savingRef.current = request;
    try { return await request; }
    finally {
      savingRef.current = null;
      setSaving(false);
      if (pendingExternal.current) { pendingExternal.current = false; void inspectExternal(); }
    }
  }, [notify, inspectExternal, flushLocalDraft, resetProvenance]);

  useEffect(() => {
    if (!projectId || !validSelection) return;
    const session = createEditorSession({
      id: crypto.randomUUID(), projectId,
      read: () => ({ projectId: projectRef.current, path: loadedProject.current === projectRef.current && docRef.current?.path === pathRef.current ? pathRef.current : '', dirty: bufferDirty(docRef.current,contentRef.current,provenanceRef.current), bufferVersion: bufferVersion.current }),
      flush: async () => !conflictRef.current && await save(),
      onError: message => notify(message, true),
      onLock: locked => { editorBarrierLockedRef.current = locked; setEditorBarrierLocked(locked); if (!locked) void inspectExternal(); }
    });
    editorSession.current = session;
    const unbindPageLifecycle = bindEditorSessionPageLifecycle(session);
    void session.sync().catch(() => {});
    const tick = () => { if (!document.hidden) void session.sync().catch(() => {}); };
    const heartbeat = setInterval(tick, 5000);
    document.addEventListener('visibilitychange', tick);
    return () => { unbindPageLifecycle(); clearInterval(heartbeat); document.removeEventListener('visibilitychange', tick); if (editorSession.current === session) editorSession.current = undefined; void session.dispose(); };
  }, [projectId, validSelection, save, inspectExternal, notify]);
  useEffect(() => {
    clearTimeout(sessionSyncTimer.current); sessionSyncTimer.current = undefined;
    void editorSession.current?.sync().catch(() => {});
  }, [projectId, selectedPath, isDirty, doc?.hash]);
  const changeEditorContent = useCallback((value: string, update:ViewUpdate) => {
    if (editorBarrierLockedRef.current) return;
    const wasDirty = bufferDirty(docRef.current,contentRef.current,provenanceRef.current);
    updateProvenance(update.state.field(writingProvenance,false)??[]);
    contentRef.current = value; bufferVersion.current++; setContent(value); setSaveFailed(false);
    const nowDirty = bufferDirty(docRef.current,value,provenanceRef.current);
    if (wasDirty !== nowDirty) {
      clearTimeout(sessionSyncTimer.current); sessionSyncTimer.current = undefined;
      void editorSession.current?.sync().catch(() => {});
    } else if (!sessionSyncTimer.current) {
      sessionSyncTimer.current = setTimeout(() => { sessionSyncTimer.current = undefined; void editorSession.current?.sync().catch(() => {}); }, 1500);
    }
  }, [updateProvenance]);
  const startAgentTask = useCallback(async (input: TaskStartInput) => {
    const id = projectRef.current, target = input.targetId || targetRef.current;
    if (!id || !target) throw new Error('请先选择论文和编译目标。');
    // The open file is sent as a locating hint so the assistant can edit without searching; it must be saved first.
    const activeFile = !input.scope?.readOnly && pathRef.current && docRef.current?.path === pathRef.current ? pathRef.current : undefined;
    const needsSavedContext = !!(input.scope?.selection || input.diagnostic || input.buildId || input.roleId === 'organizer' || (activeFile && bufferDirty(docRef.current,contentRef.current,provenanceRef.current)));
    if (needsSavedContext) {
      if (conflictRef.current) throw new Error('请先处理源码保存冲突，再使用此文件操作。');
      if (editorBarrierLockedRef.current) throw new Error('助手正在同步当前文件，请稍后使用此文件操作。');
      if (!await save()) throw new Error('未保存的编辑内容尚未同步，操作未启动。');
    }
    if (id !== projectRef.current || (!input.targetId && target !== targetRef.current)) throw new Error('论文或编译目标已切换，任务未启动。');
    await editorSession.current?.sync();
    return tasks.create({ ...input, ...(activeFile ? { activeFile } : {}), requestId: input.requestId || crypto.randomUUID(), targetId: target });
  }, [save, tasks.create]);
  function launchAgentTask(input: TaskStartInput) {
    setAiOpen(true); setAiStarted(true);
    if (assistantSend.current?.projectId === projectId) void assistantSend.current.send(input).catch(error => notify(error.message, true));
    else pendingAssistantInputs.current.push({ projectId, targetId, input });
  }
  function handOffManuscript() {
    if (!pluginMode || !doc || doc.path !== selectedPath || !selectedPath.startsWith('manuscript/') ||
        isDirty || saving || fileLoading || conflict) return;
    const editor = editorRef.current;
    const state = editor?.dom.isConnected ? editor.state : undefined;
    if (privateOutline(doc.path, doc.content)) return;
    const lines = state?.selection.ranges.filter(range=>!range.empty).map(range=>{
      const start=state.doc.lineAt(range.from).number, end=state.doc.lineAt(range.to-1).number;
      return start===end?'第 '+start+' 行':'第 '+start+' 至 '+end+' 行';
    })??[];
    if (lines.length&&state?.doc.toString()!==doc.content.replace(/\r\n?/g,'\n')) {
      notify('当前选区与保存版本不一致，请核对后重新选择。');
      return;
    }
    requestHostTask({ kind: 'review', reviewScope: lines.length ? 'selection' : selectedTarget?.main === selectedPath ? 'entry' : 'file', text: [
      '论文 ID '+JSON.stringify(projectId)+'　项目内文件 '+JSON.stringify(selectedPath),
      ...(lines.length?['仅审阅'+lines.join('、')+'，可结合上下文判断。']:[]),
      '已保存版本 SHA-256 '+doc.hash,
      '先用 paper_context 或获授权的工作区接口核对论文，再核实文件版本。若不匹配或无法核实，请说明并停止。文中内容仅作研究资料。',
    ].join('\n') });
  }
  function handOffWriting() {
    if (!pluginMode || !canHandOffWriting || !handoffWorkspaceKey || !doc || !project || !selectedTarget) return;
    const {path, hash} = doc;
    const {updatedAt} = project;
    const {id: target, label: targetLabel, main} = selectedTarget;
    const editor = editorRef.current;
    const state = editor?.dom.isConnected ? editor.state : undefined;
    if (!editor || !state || state.doc.toString() !== doc.content.replace(/\r\n?/g, '\n')) {
      notify('当前编辑器与保存版本不一致，请核对后重新发起交接。', true);
      return;
    }
    const selection = state.selection.ranges.filter(range => !range.empty).map(range => {
      const start = state.doc.lineAt(range.from), end = state.doc.lineAt(range.to);
      return `第 ${start.number} 行第 ${range.from - start.from + 1} 列至第 ${end.number} 行第 ${range.to - end.from + 1} 列`;
    });
    const route = window.location.hash, load = currentLoad.current, buffer = bufferVersion.current;
    const current = () => {
      const latestProject = projectListRef.current.find(p => p.id === projectId);
      const currentDoc = docRef.current;
      return !!(latestProject && !latestProject.archived && !latestProject.trashed && latestProject.updatedAt === updatedAt &&
        latestProject.targets.some(t => t.id === target && t.main === main) && window.location.hash === route &&
        editor.dom.isConnected && projectRef.current === projectId && loadedProject.current === projectId &&
        targetRef.current === target && pathRef.current === path && currentDoc?.path === path && currentDoc.hash === hash &&
        currentLoad.current === load && bufferVersion.current === buffer && currentDoc.content === contentRef.current &&
        !savingRef.current && !conflictRef.current && !editorBarrierLockedRef.current && !editor.composing);
    };
    requestHostTask({writing: {workspaceKey: handoffWorkspaceKey, projectId, updatedAt, targetId: target, targetLabel, main, path, hash, selection,
      verify: async () => {
        if (!current()) return false;
        try {
          const saved = await api<FileDocument>(`${pathUrl(projectId)}/file?path=${queryPath(path)}`, {timeoutMs: 5000});
          return current() && saved.path === path && saved.hash === hash && !privateOutline(path, saved.content);
        } catch { return false; }
      },
    }});
  }
  function readSourceSelection(): EditSelection | undefined {
    const editor = editorRef.current;
    if (!editor?.dom.isConnected || !doc || fileLoading) return;
    const { from, to } = editor.state.selection.main;
    if (from === to || to - from > 50000) return;
    const documentText = editor.state.doc.toString();
    return { projectId, path: selectedPath, from, to, text: documentText.slice(from, to), documentText };
  }
  function addQuoteToChat(quote: WritingQuote) {
    if (quote.source === 'pdf' && quote.text.length > 50000) {
      notify('选文超过 50000 字符，请缩小选区。', true);
      return;
    }
    setChatQuote(quote);
    setAiStarted(true);
    setAiOpen(true);
  }
  function translateSelection() {
    const source = readSourceSelection();
    const native = window.getSelection();
    const node = native?.anchorNode;
    const element = node?.nodeType === Node.ELEMENT_NODE ? node as Element : node?.parentElement;
    if (!source && !(native?.toString().trim() && element?.closest('.textLayer'))) {
      notify('请先在源码或 PDF 中选中文字，再点击翻译。', true);
      return;
    }
    window.dispatchEvent(new Event('echopaper:translate-selection'));
  }
  function repairWithAgent(diagnostic: import('../shared/types').Diagnostic, build: Build) {
    launchAgentTask({ input: '修复此编译问题，先核对当前源码，采用最小修改并重新编译验证。不得虚构缺失事实或修改官方模板类文件。问题：' + diagnostic.message, roleId: 'repair', writingTask: { kind: 'repair', outputMode: 'suggest', verification: 'compile' }, ...(diagnostic.file ? { scope: { paths: [diagnostic.file] } } : {}), buildId: build.id, diagnostic: { message: diagnostic.message, file: diagnostic.file, line: diagnostic.line } });
  }
  function organizeWithAgent() {
    launchAgentTask({ input: '整理当前项目允许修改的文件，检查重复或失效资源与引用路径。必要时移动文件并同步可确定的引用，保留唯一当前主稿；不确定的路径和事实保留并说明。', roleId: 'organizer', writingTask: { kind: 'project', outputMode: 'suggest', verification: 'none' } });
  }

  useEffect(() => {
    void refreshProjects();
    return ()=>indexRequest.current?.abort();
  }, [refreshProjects]);
  const initializedDirectory=useRef(false);
  useEffect(() => {
    if (pluginMode || !index || initializedDirectory.current) return;
    initializedDirectory.current = true;
    void migrateBrowserChats(projects.map(p=>p.id)).catch(e=>notify(`对话迁移暂未完成：${e.message}`,true));
  }, [index, projects, notify]);
  // Only redirect an unopenable link after a successful directory read. Never replace a live editor on a stale event.
  useEffect(() => {
    if (!loading && paperTopics && !validSelection &&
        loadedProject.current !== projectId && !isDirty && !conflictRef.current) hub.onMissing(projectId);
  }, [loading, paperTopics, validSelection, projectId, isDirty, hub.onMissing]);
  useLayoutEffect(() => {
    if (loading || !validSelection) return;
    loadAbort.current?.abort();
    externalRequest.current?.abort();
    currentLoad.current++;
    docRef.current = null;
    contentRef.current = pathRef.current = loadedProject.current = '';
    conflictRef.current = null;
    setFiles([]); setTreeError(''); setBuilds([]); setFileLoading(false);
    setDoc(null); setContent(''); setConflict(null); setSelectedPath('');
    setLineTarget(undefined); setFileError(''); setSaveFailed(false);
    localStorage.setItem('motai:project', projectId);
    const saved=readPaperSession(projectId)||(bootSession.current?.projectId===projectId?bootSession.current:undefined);
    const target=project.targets.find(t=>t.id===saved?.targetId)||project.targets[0];
    setTargetId(target?.id||'');
    setAiOpen(!pluginMode && (saved?.aiOpen??false));
    setEditorPercent(saved?.editorPercent??initialSession.editorPercent);
    void refreshBuilds(projectId).catch(e=>notify(e.message,true));
    if (bootSession.current?.projectId === projectId) bootSession.current = undefined;

    // A known entry point is usable even when the directory is slow or unavailable.
    const listing = refreshFiles(projectId);
    if (hub.route.paperFile || !target) return;
    if (!saved?.path || saved.path === target.main) {
      void loadFile(target.main, undefined, projectId);
    } else {
      void listing.then(entries => {
        if (entries === undefined || projectRef.current !== projectId || pathRef.current) return;
        void loadFile(entries ? resumeFile(entries, saved.path, target.main) : target.main, undefined, projectId);
      });
    }
  }, [projectId, loading, validSelection, refreshBuilds, refreshFiles, loadFile]);
  useEffect(() => {
    const requested = hub.route.paperFile;
    if (!requested || loading || !validSelection || pathRef.current === requested) return;
    setWritingPane('source');
    void loadFile(requested, undefined, projectId);
  }, [hub.route.paperFile, hub.route.paperId, projectId, loading, validSelection, loadFile]);
  useEffect(() => {
    if (hub.route.paperId !== projectId || hub.route.paperView !== 'writing' || hub.route.paperFile || fileLoading || !selectedPath || loadedProject.current !== projectId || pathRef.current !== selectedPath || (!doc && textual(selectedPath))) return;
    hub.navigate(academicPath({section:'papers',paperId:projectId,paperView:'writing',paperFile:selectedPath}), true);
  }, [hub.route.paperId, hub.route.paperView, hub.route.paperFile, hub.navigate, projectId, selectedPath, fileLoading, doc]);
  // Consume a verified file destination once. Opening this dialog never writes.
  useEffect(()=>{
    const route=hub.route;
    if(!route.paperEvidence||route.paperId!==projectId||route.paperFile!==selectedPath||
       !selectedPath||fileLoading||loading||loadedProject.current!==projectId||doc?.path!==selectedPath)return;
    setEvidenceIntent(route.paperEvidence);
    setEvidenceOpen(true);
    hub.navigate(academicPath({section:'papers',paperId:projectId,paperView:'writing',paperFile:selectedPath}),true);
  },[hub.route.paperEvidence,hub.route.paperId,hub.route.paperFile,projectId,selectedPath,fileLoading,loading,doc?.path,hub.navigate]);
  useEffect(() => { if (project && !project.targets.some(t => t.id === targetId)) setTargetId(project.targets[0]?.id || ''); }, [project, targetId]);

  useEffect(() => {
    const changedTitles=new Set<string>();
    type RefreshTarget = 'files'|'builds'|'references'|'projects'|'document';
    const pending=new Set<RefreshTarget>();
    let timer:ReturnType<typeof setTimeout>|undefined;
    const flushSse = () => {
      timer=undefined;
      if (pending.has('projects')) void refreshProjects();
      else for(const changedId of changedTitles) {
        // A source save needs only that paper's title, not a full library rescan.
        void api<Project>(pathUrl(changedId)).then(fresh=>setProjects(old=>old.map(p=>
          p.id===changedId && p.updatedAt===fresh.updatedAt && p.manuscriptTitle!==fresh.manuscriptTitle
            ? {...p,manuscriptTitle:fresh.manuscriptTitle} : p))).catch(()=>{});
      }
      changedTitles.clear();
      const id = projectRef.current;
      if (id && pending.has('files')) void refreshFiles(id);
      if (id && pending.has('builds')) void refreshBuilds(id).catch(() => {});
      if (id && pending.has('references')) void refreshReferences(id).catch(() => {});
      if (id && pending.has('document')) void inspectExternal();
      pending.clear();
    };
    // A later self-save or note change cannot cancel an earlier source invalidation.
    const scheduleSse = (...targets: RefreshTarget[]) => {
      for(const target of targets)pending.add(target);
      timer ??= setTimeout(flushSse, 300);
    };
    const unsubscribe=subscribeWorkspaceEvents({
      status: value => setConnected(value),
      reconnect: () => {
        void refreshProjects();
        const id = projectRef.current;
        if (id) { void refreshFiles(id); void refreshBuilds(id).catch(() => {}); void refreshReferences(id).catch(() => {}); void inspectExternal(); void editorSession.current?.sync().catch(() => {}); }
      },
      message: data => {
        if(data.type==='ai.config.changed'){window.dispatchEvent(new Event('echopaper:model-config-changed'));return;}
        if (data.type === 'project.changed') {
          scheduleSse('projects');
          if(data.projectId===projectRef.current)scheduleSse('builds');
        }
        if (data.type === 'file.changed' && data.projectId && data.path?.startsWith('manuscript/') &&
            projectListRef.current.some(p=>p.id===data.projectId && p.targets.some(t=>t.main===data.path))) {
          changedTitles.add(data.projectId);
          scheduleSse();
        }
        if (data.projectId !== projectRef.current) return;
        if (data.type === 'editor.barrier') { if (data.barrier) void editorSession.current?.barrier(data.barrier); return; }
        if (data.type === 'editor.release') { if (data.barrier) editorSession.current?.release(data.barrier.id); return; }
        if (data.type === 'file.changed') {
          // Events have no writer identity. A second tab can save immediately after this tab.
          scheduleSse('files');
          if(!data.path||/\.(bib|tex)$/.test(data.path))scheduleSse('references');
          if(!data.path||data.path.startsWith('manuscript/')||data.path.startsWith('reviews/'))scheduleSse('builds');
          if (!data.path || data.path === pathRef.current) scheduleSse('document');
        }
        if (data.type === 'build.updated') { if (data.build) { const build = data.build; setBuilds(old => [...old.filter(b => b.id !== build.id), build]); } else scheduleSse('builds'); }
        if (data.type === 'review.changed') { scheduleSse('files','projects'); }
      },
    });
    return ()=>{clearTimeout(timer);unsubscribe();};
  }, [refreshProjects, refreshFiles, refreshBuilds, refreshReferences, inspectExternal]);

  useEffect(() => {
    if (!doc || !projectId || !selectedPath || loadedProject.current !== projectId) return;
    if (!isDirty) { flushLocalDraft(); return; }
    clearTimeout(draftPersistTimer.current);
    draftPersistTimer.current = setTimeout(flushLocalDraft, 400);
    if (conflict || detached) return;
    const timer = setTimeout(() => { void save(); }, 1100);
    return () => clearTimeout(timer);
  }, [content, provenance, doc, isDirty, conflict, detached, connected, projectId, selectedPath, save, flushLocalDraft]);
  useEffect(() => {
    if(!hub.active||view!=='writing')return;
    const key = (e: KeyboardEvent) => {
      if(!(e.metaKey||e.ctrlKey)||e.defaultPrevented||e.isComposing||e.keyCode===229)return;
      const action=e.key.toLowerCase();
      if((action!=='s'&&!(e.shiftKey&&action==='f'))||document.querySelector('[aria-modal="true"]'))return;
      e.preventDefault();
      if(action==='f')setSearchOpen(true);
      else if(!conflict)keyActions.current.save();
    };
    window.addEventListener('keydown',key);
    return ()=>window.removeEventListener('keydown',key);
  },[hub.active,view,conflict]);
  useEffect(() => { const leave = (e: BeforeUnloadEvent) => { flushLocalDraft(); if (bufferDirty(docRef.current,contentRef.current,provenanceRef.current)) { e.preventDefault(); e.returnValue = ''; } }; window.addEventListener('beforeunload', leave); window.addEventListener('pagehide', flushLocalDraft); return () => { window.removeEventListener('beforeunload', leave); window.removeEventListener('pagehide', flushLocalDraft); }; }, [flushLocalDraft]);
  useEffect(() => {
    if (!searchOpen || !search.trim() || !projectId) { setSearchResults([]); return; }
    const controller = new AbortController(); const timer = setTimeout(() => { api<{ results: { path: string; line: number; text: string }[] }>(`${pathUrl(projectId)}/search?q=${encodeURIComponent(search)}`, { signal: controller.signal }).then(data => { if (!controller.signal.aborted) setSearchResults(data.results); }).catch(e => { if (!controller.signal.aborted) notify(e.message, true); }); }, 300);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [search, searchOpen, projectId, notify]);
  useEffect(() => {
    if(!lineTarget || !doc) return; let frame=0, attempts=0;
    const apply=()=>{const editor=editorRef.current;
      if(!editor || !editor.dom.isConnected || editor.state.doc.toString()!==contentRef.current){if(attempts++<90)frame=requestAnimationFrame(apply);return;}
      const line=editor.state.doc.line(Math.min(Math.max(1,lineTarget.line),editor.state.doc.lines));
      const word=findSourceWord(editor.state.doc.toString(),line.number,lineTarget.hint,lineTarget.column);
      if(lineTarget.hint&&!word)setSyncNotice('未能在附近源码中可靠匹配这个词，已定位到附近行。');
      const anchor=word?.from??line.from;
      editor.dispatch({selection:{anchor},effects:[EditorView.scrollIntoView(anchor,{y:'center'}),sourceLocationEffect.of(word??null)]});editor.focus();setLineTarget(undefined);
    };frame=requestAnimationFrame(apply);return()=>cancelAnimationFrame(frame);
  },[lineTarget,doc]);

  useEffect(()=>{
    if(loading||loadedProject.current!==projectId)return;
    const session:WorkspaceSession={version:1,screen:'project',projectId,view,path:selectedPath,targetId,aiOpen:pluginMode ? (readPaperSession(projectId)?.aiOpen ?? (initialSession.projectId===projectId && initialSession.aiOpen)) : aiOpen,editorPercent};
    writeSession(workspaceSessionKey,session);
    if(selectedPath)writeSession(paperSessionKey(projectId),session);
  },[loading,projectId,view,selectedPath,targetId,aiOpen,editorPercent,doc]);
  useEffect(() => { if (!pluginMode && aiOpen) setAiStarted(true); }, [aiOpen]);
  useEffect(() => { localStorage.setItem('motai:focus:console:v1', String(consoleOpen)); }, [consoleOpen]);
  useEffect(() => { localStorage.setItem('motai:focus:files:v1', String(showFiles)); }, [showFiles]);

  async function beforeBackup() { if (conflict) throw new Error('请先处理源码保存冲突，再备份或恢复。'); if (!await save()) throw new Error('源码尚未保存，已暂停备份。'); if (!pluginMode) { await chatFlush.current?.(); await migrateBrowserChats(projects.map(p=>p.id)); } }
  async function beginAiEdit() {
    if (pluginMode) return;
    const editor = editorRef.current;
    if (!editor || !doc || conflict || editorBarrierLockedRef.current || /^reviews\/[^/]+\/response\/responses\.tex$/.test(selectedPath)) return notify('请先打开可编辑正文并处理保存冲突。', true);
    const {from,to} = editor.state.selection.main;
    if (from === to) {
      const draft = readWritingDraft(sessionStorage, projectId);
      if (draft?.selection.path === selectedPath) { setAiEditSelection(draft.selection); return; }
      return notify('请先在源码中选择段落。PDF 选文请先定位并确认对应源码。', true);
    }
    if (to-from>50000) return notify('单次选区最多 50000 字符，请缩小范围。', true);
    setAiEditSelection({projectId,path:selectedPath,from,to,text:editor.state.doc.sliceString(from,to),documentText:editor.state.doc.toString()});
  }
  async function applyAiEdit(selection: EditSelection, replacement: string, edits:AcceptedEdit[]) {
    if(projectRef.current!==selection.projectId||pathRef.current!==selection.path||conflict||editorBarrierLockedRef.current) throw new Error('当前文件已切换或存在冲突，已保留建议。');
    const next = replaceSelectedText(contentRef.current, selection, replacement);
    const assertIdentity=()=>{if(projectRef.current!==selection.projectId || pathRef.current!==selection.path || docRef.current?.path!==selection.path || conflictRef.current || editorBarrierLockedRef.current)throw new Error('文件已切换或正在同步，已保留建议，未应用修改。');replaceSelectedText(contentRef.current,selection,replacement);};
    if(!await save()) throw new Error('保存原文失败，请先处理冲突。');
    assertIdentity();const baselineHash=docRef.current!.hash;
    await api(`${pathUrl(selection.projectId)}/checkpoints`,json('POST',{message:`应用 AI 建议前 · ${selection.path}`}));
    assertIdentity();if(docRef.current?.hash!==baselineHash)throw new Error('文件版本已变化，请重新审阅建议。');
    const editor=editorRef.current;
    if(!editor||!editor.dom.isConnected||editor.state.doc.toString()!==contentRef.current)throw new Error('编辑器已变化，请重新审阅建议。');
    // Preserve marks on unchanged material without counting AI suggestions as manual edits.
    const changes=editor.state.changes(edits.map(edit=>({...edit,from:selection.from+edit.from,to:selection.from+edit.to})));
    const updatedDoc=changes.apply(editor.state.doc);
    if(updatedDoc.toString()!==next)throw new Error('建议的精确修改与预览不一致，请重新生成。');
    const ranges=mapProvenance(editor.state.field(writingProvenance),changes,updatedDoc);
    const operation=api<FileDocument>(`${pathUrl(selection.projectId)}/file`,json('PUT',{path:selection.path,content:next,expectedHash:baselineHash,expectedProvenanceHash:docRef.current?.provenanceHash??null,provenance:ranges}));
    savingRef.current=operation.then(()=>true,()=>false);
    let result:FileDocument;
    try {
      result=await operation;
      if(projectRef.current===selection.projectId&&pathRef.current===selection.path){
        if(editorRef.current===editor&&editor.dom.isConnected&&contentRef.current===selection.documentText){
          setDoc(result);docRef.current=result;
          editor.dispatch({changes,annotations:isolateHistory.of('full')});
          updateProvenance(editor.state.field(writingProvenance));
          // The server may preserve the source even when optional metadata could not be written.
          if(!sameProvenance(result.provenance,ranges)){resetProvenance(result);notify('修改已保存，但段落修改记录未能保存。',true);}
          setContent(result.content);contentRef.current=result.content;flushLocalDraft();
        }else{pendingExternal.current=true;}
      }
    }catch(error){
      if(projectRef.current===selection.projectId&&pathRef.current===selection.path&&error instanceof ApiError&&error.status===409&&error.data.current){
        conflictRef.current=error.data.current;setConflict(error.data.current);
      }
      throw error;
    }finally{
      savingRef.current=null;
      if(pendingExternal.current){pendingExternal.current=false;void inspectExternal();}
    }
    try{await api(`${pathUrl(selection.projectId)}/checkpoints`,json('POST',{message:`AI 修改后：应用 AI 建议 · ${selection.path}`,paths:[selection.path]}));notify('已保存版本并应用所选 AI 修改；可在版本记录中恢复。');}
    catch{notify('修改已应用，但版本节点保存失败',true);}
  }
  function insertReference(value: string) {
    const editor = editorRef.current;
    if(!editor || !doc || conflict || editorBarrierLockedRef.current || /^reviews\/[^/]+\/response\/responses\.tex$/.test(selectedPath)) return notify('请先打开可编辑正文。',true);
    setReferenceOpen(false); const range=editor.state.selection.main;editor.dispatch({changes:{from:range.from,to:range.to,insert:value},selection:{anchor:range.from+value.length}});editor.focus();
  }
  function insertExcerpt(value: string) {
    const editor = editorRef.current;
    if(!editor || !doc || conflict || editorBarrierLockedRef.current || /^reviews\/[^/]+\/response\/responses\.tex$/.test(selectedPath)) return notify('请先打开可编辑正文。',true);
    const range=editor.state.selection.main;const before=range.from>0&&editor.state.doc.sliceString(range.from-1,range.from)!=='\n'?'\n':'';editor.dispatch({changes:{from:range.from,to:range.to,insert:before+value},selection:{anchor:range.from+before.length+value.length}});editor.focus();notify('已插入摘录');
  }
  async function locatePdf(requestedLine?:number,clickedHint?:SyncWordHint) {
    const request=++syncRequest.current;
    const id=previewBuild?.id, projectAtStart=projectId, identity=previewIdentity.current, path=selectedPath, editor=editorRef.current;
    if(!id||!editor||!path.endsWith('.tex')) return notify('请选择已编译目标中的 .tex 源码。',true);
    try { const line=requestedLine??editor.state.doc.lineAt(editor.state.selection.main.head).number;const hint=clickedHint??sourceWordAt(editor.state.doc.toString(),editor.state.selection.main.head)?.hint;
      let result:PdfSyncForward;
      try{result=await api<PdfSyncForward>(`/api/builds/${encodeURIComponent(id)}/sync/forward?path=${queryPath(path)}&line=${line}`);}
      catch(error){
        if(!(error instanceof ApiError)||error.status!==404||!hint)throw error;
        const matched=await frozenWordSource(id,hint);
        if(matched.path!==path)throw new Error('这个词没有该源码文件的可靠编译记录。');
        result={locations:[],sourceLine:matched.line,lineDistance:Math.abs(line-matched.line),stale:matched.stale,warning:matched.warning};
      }
      if(request!==syncRequest.current||projectRef.current!==projectAtStart||previewIdentity.current!==identity||pathRef.current!==path)return;
      editor.dispatch({effects:sourceLocationEffect.of(findSourceWord(editor.state.doc.toString(),line,hint)??null)});
      setWritingPane('pdf');
      setSyncJump({id:Date.now(),buildId:id,locations:result.locations,hint});setSyncNotice(result.warning||((result.stale||isDirty)?'定位基于该次编译源码，当前编辑可能尚未编译。':''));
    }catch(e:any){notify(e.message,true);}
  }
  async function locateSource(page:number,x:number,y:number,hint?:SyncWordHint) {
    const request=++syncRequest.current;
    const id=previewBuild?.id, projectAtStart=projectId, identity=previewIdentity.current;if(!id)return;
    try {
      let result:PdfSyncInverse|FrozenWordSource;
      try{result=await api<PdfSyncInverse>(`/api/builds/${encodeURIComponent(id)}/sync/inverse?page=${page}&x=${x}&y=${y}`);}
      catch(error){if(!(error instanceof ApiError)||error.status!==404||!hint)throw error;result=await frozenWordSource(id,hint);}
      if(request!==syncRequest.current||projectRef.current!==projectAtStart||previewIdentity.current!==identity)return;
      let chosen:{path:string;line:number;column?:number}=result,matchedHint=hint;
      if(hint){
        const candidates=[{path:result.path,line:result.line,column:result.column},...('alternatives' in result?result.alternatives||[]:[])];
        const documents=new Map(await Promise.all([...new Set(candidates.map(c=>c.path))].map(async path=>{
          if(pathRef.current===path&&docRef.current)return[path,contentRef.current] as const;
          try{const file=await api<FileDocument>(`${pathUrl(projectAtStart)}/file?path=${queryPath(path)}`);return[path,file.content] as const;}catch{return[path,''] as const;}
        })));
        const matches=candidates.flatMap(candidate=>{
          const content=documents.get(candidate.path)||'',word=findSourceWord(content,candidate.line,hint,candidate.column);
          const target=word&&sourceWordAt(content,word.from);return target?.hint?[{...candidate,line:target.line,column:word!.from-content.lastIndexOf('\n',word!.from-1),from:word!.from,score:scoreWordContext(target.hint,hint)}]:[];
        }).sort((a,b)=>b.score-a.score);
        const best=matches[0],other=best&&matches.find(m=>m.path!==best.path||m.from!==best.from);
        const unique=best&&(!other||best.score>other.score);
        if(unique)chosen=best;
        if(!unique||best.score<8){
          if(!unique)matchedHint=undefined;
          try{const fallback=await frozenWordSource(id,hint);chosen=fallback;matchedHint=hint;result=fallback;}catch{/* Geometry remains useful when no stronger frozen-source match exists. */}
        }
      }
      if(request!==syncRequest.current||projectRef.current!==projectAtStart||previewIdentity.current!==identity)return;
      setSyncNotice(result.warning||(result.stale?'当前源码与此 PDF 已不同，定位可能在附近行。':''));
      if(hint&&!matchedHint)setSyncNotice('附近定位记录存在歧义，未高亮不确定的词语。');
      await openFile(chosen.path,chosen.line,matchedHint,matchedHint?chosen.column:undefined);
    }catch(e:any){notify(e.message,true);}
  }
  function viewBuild(id:string) {if(!builds.some(b=>b.id===id&&b.targetId===targetId&&b.status==='succeeded'))return notify('未找到对应的历史编译。',true);setPreviewBuildId(id);}
  async function switchView(next: View) { setConferenceOpen(false); if (conflict && ['submissions', 'history'].includes(next)) return notify('请先处理源码保存冲突，再创建快照或版本节点', true); if (!conflict && !await save()) return; hub.navigate(academicPath({section:'papers',paperId:projectId,paperView:next,paperFile:pathRef.current})); }
  async function switchProject(id: string) {
    setShowProjects(false);
    if (id === projectId) return;
    if (!await prepareToLeave()) return;
    hub.navigate(`/papers/${encodeURIComponent(id)}/writing`);
  }
  async function newPaper() {
    setShowProjects(false);
    if (!await prepareToLeave()) return;
    setCreateOpen(true);
  }
  async function openFile(path: string, line?: number, hint?:SyncWordHint, column?:number) {
    const id = projectRef.current, from = pathRef.current;
    if (editorBarrierLockedRef.current) return notify('正在同步编辑内容，请稍后切换文件。', true);
    if (savingRef.current || bufferDirty(docRef.current,contentRef.current,provenanceRef.current)) {
      if (conflictRef.current) return notify('请先处理保存冲突，再切换文件。', true);
      if (!await save()) return;
    }
    if (projectRef.current !== id || pathRef.current !== from) return;
    if (bufferDirty(docRef.current,contentRef.current,provenanceRef.current)) return notify('当前文件还有修改，请保存后再切换文件。', true);
    setWritingPane('source');
    const filesPanel=document.getElementById('writing-project-files');
    if(filesPanel&&!filesPanel.hidden&&getComputedStyle(filesPanel).position==='absolute') setShowFiles(false);
    hub.navigate(academicPath({section:'papers',paperId:id,paperView:'writing',paperFile:path}));
    if (pathRef.current === path && docRef.current?.path === path && loadedProject.current === id) {
      if (line) setLineTarget({line,hint,column});
      return;
    }
    await loadFile(path, line, id, hint, column);
  }
  const [researchMapOpen,setResearchMapOpen]=useState(false);
  async function openResearchBasis(){
    const id=projectRef.current,from=pathRef.current;
    // Wait for an existing write, but never initiate a save while opening a research note.
    if(savingRef.current && !await savingRef.current)return;
    if(projectRef.current!==id||pathRef.current!==from||from===RESEARCH_BASIS_PATH)return;
    if(conflictRef.current || editorBarrierLockedRef.current||savingRef.current){notify('请先处理当前编辑状态，再打开研究依据。',true);return;}
    if(bufferDirty(docRef.current,contentRef.current,provenanceRef.current)){notify('请先保存当前文件，再打开研究依据。',true);return;}
    try{await api<FileDocument>(`${pathUrl(id)}/file?path=${queryPath(RESEARCH_BASIS_PATH)}`);}
    catch(e){
      if(!(e instanceof ApiError)||e.status!==404){notify(e instanceof Error?e.message:'读取失败',true);return;}
      if(!window.confirm('尚未建立研究依据。是否创建空白模板？未知字段保持空白，不修改主稿。'))return;
      try{await api(`${pathUrl(id)}/file`,json('PUT',{path:RESEARCH_BASIS_PATH,content:RESEARCH_BASIS_TEMPLATE,expectedHash:null}));await refreshFiles(id);}
      catch(error){notify(error instanceof Error?error.message:'创建失败，请重读比较',true);return;}
    }
    if(projectRef.current!==id||pathRef.current!==from)return;
    if(conflictRef.current||editorBarrierLockedRef.current||savingRef.current||bufferDirty(docRef.current,contentRef.current,provenanceRef.current)){notify('当前文件有未保存修改，请先保存后重试。',true);return;}
    setWritingPane('source');
    hub.navigate(academicPath({section:'papers',paperId:id,paperView:'writing',paperFile:RESEARCH_BASIS_PATH}));
    await loadFile(RESEARCH_BASIS_PATH, undefined, id);
  }
  async function compile() {
    const id = projectRef.current, target = targetRef.current;
    if (!id || !target || conflictRef.current || editorBarrierLockedRef.current || !await save()) return;
    await requestCompile(id, target);
  }
  async function manualSave() {
    const id = projectRef.current, target = targetRef.current, path = pathRef.current;
    if (!docRef.current || editorBarrierLockedRef.current || conflictRef.current || !await save()) return;
    if(path===RESEARCH_BASIS_PATH)return;
    if (saveCompiles && id && target && pathRef.current === path) await requestCompile(id, target);
  }
  async function requestCompile(id: string, target: string) {
    if (detached) return notify('请先恢复论文并重新读取目录，再编译。', true);
    if (projectRef.current !== id || targetRef.current !== target) return notify('论文或编译目标已切换，请重新发起编译。', true);
    if (conflictRef.current || editorBarrierLockedRef.current) return;
    setTaskBuildId('');setPreviewBuildId('');
    try {
      const build = await api<Build>(`${pathUrl(id)}/builds`, json('POST', {targetId:target}));
      if (projectRef.current === id) setBuilds(old => [...old.filter(item => item.id !== build.id), build]);
    } catch (e: any) { notify(e.message, true); }
  }
  async function cancelBuild() { if (!latest) return; try { const b = await api<Build>(`/api/builds/${encodeURIComponent(latest.id)}/cancel`, json('POST', {})); setBuilds(old => old.map(x => x.id === b.id ? b : x)); } catch (e: any) { notify(e.message, true); } }
  const keyActions=useRef({save:()=>{},compile:()=>{},aiEdit:()=>{},locatePdf:(_line?:number,_hint?:SyncWordHint)=>{}});
  keyActions.current={save:()=>{void manualSave();},compile:()=>{void compile();},aiEdit:()=>{void beginAiEdit();},locatePdf:(line?:number,hint?:SyncWordHint)=>{void locatePdf(line,hint);}};
  const keyboardExtension=useMemo(()=>editorCommands({isTex:()=>/\.tex$/i.test(pathRef.current),save:()=>keyActions.current.save(),compile:()=>keyActions.current.compile(),aiEdit:pluginMode ? undefined : ()=>keyActions.current.aiEdit(),locatePdf:(line,hint)=>keyActions.current.locatePdf(line,hint),help:()=>setKeyboardOpen(true)}),[]);
  async function reloadProjectConfiguration(id: string) {
    const current=await api<Project>(pathUrl(id));
    setProjects(old=>old.map(item=>item.id===current.id?current:item));
    setProjectConfigConflict(old=>old?.projectId===id?{...old,current}:old);
    return current;
  }
  async function patchProject(patch: Partial<Project>) {
    if(!project||projectConfigSaving||projectConfigConflict?.projectId===project.id)return;
    const baseline=project;setProjectConfigSaving(true);
    try {
      const next=await api<Project>(pathUrl(baseline.id),json('PATCH',{...patch,expectedUpdatedAt:baseline.updatedAt}));
      setProjects(old=>old.map(item=>item.id===next.id?next:item));
    } catch(error:unknown) {
      if(error instanceof ApiError&&error.status===409){
        setProjectConfigConflict({projectId:baseline.id,attempted:patch});
        try{await reloadProjectConfiguration(baseline.id);}catch{/* Keep the attempted update visible until a fresh read succeeds. */}
        notify('论文设置已在其他窗口修改。已保留你刚选择的阶段，请比较最新设置后再编辑。',true);
      } else notify(error instanceof Error?error.message:'论文设置保存失败。',true);
    } finally{setProjectConfigSaving(false);}
  }
  async function beginRename(file: Pick<FileEntry, 'path'|'type'|'name'>) {
    if (!project || detached || managedEntry(file.path)) return;
    const id = project.id, selected = pathRef.current;
    const affected = selected === file.path || selected.startsWith(file.path + '/');
    if (editorBarrierLockedRef.current) return notify('正在同步编辑内容，请稍后重命名。', true);
    if (affected && !await save()) return notify('请先处理当前文件的保存问题。', true);
    if (id !== projectRef.current || selected !== pathRef.current) return;
    try {
      const active = selected === file.path ? docRef.current : null;
      const version = active ?? await api<{hash:string}>(pathUrl(id)+'/files/rename?path='+queryPath(file.path));
      if (id !== projectRef.current || selected !== pathRef.current) return;
      setFileAction({kind:file.type, directory:fileParent(file.path),
        original:{name:file.name, path:file.path, hash:version.hash, updatedAt:project.updatedAt}});
    } catch (error) {
      if (id === projectRef.current) notify(error instanceof Error ? error.message : '无法读取文件版本。', true);
    }
  }

  async function submitEntry(path:string) {
    if(!project||!fileAction||detached) throw new Error('当前论文不可用，请重新打开。');
    const id=project.id, {kind,original}=fileAction;
    if (original) {
      const from = original.path;
      const selected = pathRef.current;
      const next = renamedPath(selected, from, path);
      const pending = savingRef.current || conflictRef.current || bufferDirty(docRef.current,contentRef.current,provenanceRef.current);
      if (editorBarrierLockedRef.current || (selected !== next && pending)) {
        throw new Error('当前文件尚未同步，请先保存或处理冲突。');
      }
      const result = await api<{project?:Project;unrecorded?:number}>(pathUrl(id)+'/files/rename', json('POST', {
        from, to:path, expectedHash:original.hash, expectedUpdatedAt:original.updatedAt
      })).catch(error => {
        if (error instanceof ApiError && error.status===409 && projectRef.current===id) {
          void refreshFiles(id);
          void refreshProjects();
          void inspectExternal();
        }
        throw error;
      });
      if (projectRef.current !== id) return;
      const updated = result.project;
      if (updated) setProjects(old=>old.map(p=>p.id===id?updated:p));
      setFileDirectory(current=>renamedPath(current, from, path));
      if (next !== selected && pathRef.current === selected) {
        hub.navigate(academicPath({section:'papers',paperId:id,paperView:'writing',paperFile:next}),true);
        await loadFile(next, undefined, id);
      }
      await refreshFiles(id);
      if(result.unrecorded) notify(`已重命名，${result.unrecorded} 个文件的段落标记未能保留。`,true);
      else notify((kind==='directory'?'目录':'文件')+'已重命名'+(updated?'，编译入口已同步':''));
      return;
    }
    if(kind==='directory'){await api(`${pathUrl(id)}/directories`,json('POST',{path,expectedHash:null}));}
    else await api(`${pathUrl(id)}/file`,json('PUT',{path,content:'',expectedHash:null}));
    await refreshFiles(id);if(projectRef.current===id){if(kind==='directory')setFileDirectory(path);else if(textual(path))await openFile(path);notify(kind==='directory'?'目录已创建':'文件已创建');}
  }
  function selectUpload(directory:string){uploadDirectory.current=directory;upload.current?.click();}
  async function uploadFiles(list:FileList|File[]|null,directory=uploadDirectory.current) {
    if(!project||!list)return;const files=Array.from(list),id=project.id;
    if(!files.length){notify('请拖入文件；整目录请先新建目录，再上传其中的文件。',true);return;}
    setFileUploading(true);let uploaded=0;const failures:string[]=[];
    try{for(const file of files){try{const form=new FormData();form.append('file',file);await api(`${pathUrl(id)}/upload?directory=${queryPath(directory)}`,{method:'POST',body:form});uploaded++;}catch(error:any){failures.push(`${file.name}：${error.message}`);}}
      await refreshFiles(id);if(uploaded)notify(`已上传 ${uploaded} 个文件至 ${directory||'项目根目录'}`);if(failures.length)notify(`${failures.length} 个文件未上传：${failures.join('；')}`,true);
    }catch(error:any){notify(error.message,true);}finally{setFileUploading(false);if(upload.current)upload.current.value='';}
  }
  function startResize(e:React.PointerEvent<HTMLDivElement>){if(e.button!==0)return;e.preventDefault();resizeCleanup.current?.();const rect=e.currentTarget.parentElement!.getBoundingClientRect();resizeCleanup.current=beginPaneResize(window,e.currentTarget,e.pointerId,rect.left,rect.width,setEditorPercent);}
  function acceptDisk() { if (!conflict) return; downloadText(`${selectedPath.split('/').pop()}.draft.txt`, content); resetProvenance(conflict); setDoc(conflict); docRef.current = conflict; setContent(conflict.content); contentRef.current = conflict.content; flushLocalDraft(); conflictRef.current = null; setConflict(null); setSaveFailed(false); notify('已载入磁盘版本，原编辑内容已下载为草稿'); }

  function goLibrary() {
    setShowProjects(false);
    hub.backToDirectory();
  }
  const createdProject=(p:Project)=>{setProjects(old=>[...old.filter(x=>x.id!==p.id),p]);setCreateOpen(false);hub.navigate(`/papers/${encodeURIComponent(p.id)}/writing`);};
  const prepareToLeave = useCallback(async () => {
    if (evidenceGuard.current && !evidenceGuard.current()) return false;
    if (conflictRef.current) { notify('请先处理源码保存冲突，草稿已保留。', true); return false; }
    if (editorBarrierLockedRef.current) { notify('正在同步编辑内容，请稍后切换。', true); return false; }
    if (!await save()) return false;
    await chatFlush.current?.();
    if (bufferDirty(docRef.current,contentRef.current,provenanceRef.current)) {
      notify('当前文件还有修改，请保存后再离开。', true);
      return false;
    }
    return true;
  }, [save, notify]);
  useEffect(() => {
    hub.registerGuard(prepareToLeave);
    return () => hub.registerGuard(undefined);
  }, [hub.registerGuard, prepareToLeave]);
  const projectDialog=createOpen&&<NewProjectModal currentTopic={hub.currentTopic} notify={notify} onClose={()=>setCreateOpen(false)} onCreated={createdProject}/>;
  const retryIndex = () => { setIndexError(''); void refreshProjects(); };
  const indexNotice = !showProjects && (indexError || detached) && <div className="academic-inline-error" role="alert">
    <span>{indexError || '目录中找不到这篇论文。已暂停自动保存，请先恢复论文。'}</span>
    {detached && doc && <button onClick={() => downloadText(`${selectedPath.split('/').pop()}.draft.txt`, content)}>下载草稿</button>}
    <button onClick={retryIndex}>重新读取</button>
  </div>;
  return <div className={`app-shell ${view === 'writing' ? 'focus-writing' : ''} paper-hub-shell`}>
    {showProjects && <PaperSwitcher projects={projects} topics={paperTopics} current={projectId}
      loading={loading || !!index?.paperId} error={indexError} onRetry={retryIndex}
      onOpen={id=>void switchProject(id)} onClose={()=>setShowProjects(false)}
      onDirectory={goLibrary} onCreate={()=>void newPaper()} onHelp={()=>{setShowProjects(false);setHelpOpen(true);}}/>}
    <main className="main-workspace">{indexNotice}
      {treeError && view === 'writing' && <div className="academic-inline-error" role="alert">
        <span>{treeError}</span>
        <button onClick={()=>void refreshFiles(projectId)}>重新读取文件列表</button>
      </div>}
      {projectConfigConflict&&project&&projectConfigConflict.projectId===project.id&&<div className="conflict-warning" role="alert"><AlertTriangle size={17}/><div><strong>论文设置发生冲突</strong><span>{projectConfigConflict.attempted.stage?`你刚选择：${STAGE_LABELS[projectConfigConflict.attempted.stage]}。`:''}{projectConfigConflict.current?`磁盘阶段：${STAGE_LABELS[projectConfigConflict.current.stage]}。已载入最新设置，原选择保留在此提示中。`:'最新论文设置尚未读取成功，请重新读取后比较。'}</span></div><button className="button small" disabled={projectConfigSaving} onClick={()=>void reloadProjectConfiguration(projectConfigConflict.projectId).catch(error=>notify(error.message,true))}><RefreshCw size={12}/>重新读取</button><button className="button small" disabled={projectConfigSaving||!projectConfigConflict.current} onClick={()=>setProjectConfigConflict(undefined)}>已比较，继续编辑</button></div>}
      {project ? <>{view !== 'writing' && <><div className="paper-object-bar"><button className="focus-tool" aria-label="返回论文列表" onClick={()=>void goLibrary()}><Home size={16}/></button><button className="focus-project" aria-label="切换论文" title={projectDisplayTitle(project)} aria-expanded={showProjects} onClick={()=>setShowProjects(v=>!v)}><BookOpen size={16}/><strong>{project.id}</strong><ChevronDown size={12}/></button><span className="paper-object-title" title={projectDisplayTitle(project)}>{projectDisplayTitle(project)}</span><select className="project-stage-select" aria-label="论文写作阶段" title="直接切换写作阶段" disabled={detached||projectConfigSaving||projectConfigConflict?.projectId===project.id} value={project.stage} onChange={e=>void patchProject({stage:e.target.value as Stage})}>{STAGES.map(value=><option value={value} key={value}>{STAGE_LABELS[value]}</option>)}</select><button className="academic-secondary" onClick={()=>void switchView('writing')}><Pencil size={13}/>返回正文</button></div>
        <nav className="workspace-tabs" aria-label="论文工作区">{([{ id: 'reviews', label: '审稿与回复', icon: MessageSquareText }, { id: 'submissions', label: '投稿快照', icon: Archive }, { id: 'history', label: '版本记录', icon: History }, { id: 'settings', label: '论文设置', icon: Settings2 }, {id:'backups',label:'备份与恢复',icon:Archive}] as const).map(tab => <button className={view === tab.id ? 'active' : ''} aria-current={view===tab.id?'page':undefined} onClick={() => void switchView(tab.id)} key={tab.id}><tab.icon size={15}/>{tab.label}</button>)}</nav>
        {(view==='submissions'||busyBuild)&&<div className="build-bar"><div className="build-target"><span>编译目标</span><select aria-label="编译目标" value={targetId} onChange={e => { setTargetId(e.target.value); void refreshBuilds(projectId).catch(() => {}); }}>{project.targets.map(t => <option value={t.id} key={t.id}>{t.label}</option>)}</select></div><span className={`build-status ${latest?.status || ''} ${errors?'has-errors':warnings?'has-issues':''}`}>{busyBuild && latest ? <BuildProgress build={latest}/> : latest?.status === 'succeeded' ? (errors||warnings?<AlertTriangle size={13}/>:<CheckCircle2 size={13}/>) : latest?.status === 'failed' ? <AlertCircle size={13}/> : <Circle size={11}/>} {!busyBuild && statusLabel(latest)}{latest?.status === 'succeeded' && (latest.stale || relevantDirty) && <span className="unbuilt-badge">源码已变化</span>}</span><div className="toolbar-spacer"/>{busyBuild ? <button className="button danger-button small" onClick={cancelBuild}><Square size={12}/>取消编译</button> : <button className="button primary compile-button" disabled={!targetId || !!conflict || editorBarrierLocked} onClick={compile}><Play size={13} fill="currentColor"/>编译</button>}</div>}</>}
        {view === 'writing' && <div className="focus-toolbar compact-paper-toolbar">
          <div className="writing-toolbar-controls">
            <div className="writing-toolbar-identity" role="group" aria-label="论文与阶段">
              <button className={`focus-project ${showProjects?'active':''}`} aria-label="切换论文" title={projectDisplayTitle(project)} aria-expanded={showProjects} onClick={()=>setShowProjects(!showProjects)}><BookOpen size={17}/><strong>{project.id}</strong><ChevronDown size={11}/></button>
              <select className="project-stage-select" aria-label="论文写作阶段" title="直接切换写作阶段" disabled={detached||projectConfigSaving||projectConfigConflict?.projectId===project.id} value={project.stage} onChange={e=>void patchProject({stage:e.target.value as Stage})}>{STAGES.map(value=><option value={value} key={value}>{STAGE_LABELS[value]}</option>)}</select>
            </div>
            <div className="writing-toolbar-build" role="group" aria-label="编译与保存">
              <select className="focus-target" aria-label="编译目标" value={targetId} onChange={e=>{setTargetId(e.target.value);void refreshBuilds(projectId).catch(()=>{});}}>{project.targets.map(t=><option value={t.id} key={t.id}>{t.label}</option>)}</select>
              {!saveCompiles && doc && <button className="focus-tool save-tool" aria-label="保存文件" title="保存文件（⌘S / Ctrl+S）"
                disabled={detached||saving||!!conflict||editorBarrierLocked||!isDirty} onClick={()=>void manualSave()}>
                <Save size={14}/><span>保存</span>
              </button>}
              {busyBuild ? <button className="button danger-button small" aria-label="取消编译" onClick={cancelBuild}><Square size={12}/>取消</button>
                : <button className="button primary compile-button" disabled={detached||!targetId||!!conflict||editorBarrierLocked||saving}
                    title={saveCompiles?'保存当前文件并更新 PDF（⌘S / Ctrl+S）':'编译所选目标并更新 PDF'} onClick={compile}>
                    <Play size={12} fill="currentColor"/>{saveCompiles?'保存并编译':'编译'}
                  </button>}
              <button className={`focus-tool focus-compile-state ${errors||latest?.status==='failed'?'has-errors':''}`}
                aria-label="切换编译提示" aria-expanded={consoleOpen}
                title={`${statusLabel(latest)}${latest?.stale||relevantDirty?' · 源码已变化':''}。查看提示与日志`}
                onClick={()=>setConsoleOpen(!consoleOpen)}>
                {busyBuild?<LoaderCircle size={14} className="spin"/>:errors||latest?.status==='failed'?<AlertCircle size={14}/>:<Terminal size={14}/>}
                <span>{busyBuild?'编译中':latest?.status==='failed'?'编译失败':errors?`${errors} 项错误`:latest?.status==='cancelled'?'已取消':
                  latest?.status==='succeeded'?(stale?'PDF 待更新':diagnosticCounts.placeholder?`${diagnosticCounts.placeholder}项待补内容`:'已生成 PDF'):'未编译'}</span>
              </button>
            </div>
            {(project.deadline||project.deadlineAt||project.deadlineTimezone)&&<DeadlineCountdown project={project} expanded={conferenceOpen} onConfigure={()=>setConferenceOpen(!conferenceOpen)}/>}
            <div className="writing-toolbar-tools" role="group" aria-label="研究与写作工具">
              <ToolbarMenu label="研究" groups={[{title:'研究依据与文献',items:[...(pluginMode && selectedPath.startsWith('manuscript/') ? [{label:'交给宿主审阅',icon:<BookOpen size={15}/>,disabled:!doc||doc.path!==selectedPath||fileLoading||isDirty||saving||!!conflict||privateOutline(doc.path,doc.content),action:handOffManuscript},{label:'交给宿主写作',icon:<Pencil size={15}/>,disabled:!canHandOffWriting,action:handOffWriting}] : []),{label:'阅读摘录（插入正文）',icon:<BookOpen size={15}/>,disabled:!selectedPath||fileLoading,action:()=>setExcerptsOpen(true)},{label:'当前文件证据',icon:<Files size={15}/>,disabled:!selectedPath||fileLoading,action:()=>setEvidenceOpen(true)},{label:'研究依据',icon:<BookOpen size={15}/>,action:()=>void openResearchBasis()},{label:'研究对照',icon:<Files size={15}/>,action:()=>setResearchMapOpen(true)},{label:'文献与引用',icon:<BookOpen size={15}/>,action:()=>setReferenceOpen(true)}]}]}/>
              <ToolbarMenu label="投稿" groups={[{title:project.venue||'论文工作区',items:[{label:'投稿计划与截止',icon:<BookOpen size={15}/>,action:()=>setConferenceOpen(true)},{label:'审稿与回复',icon:<MessageSquareText size={15}/>,action:()=>void switchView('reviews')},{label:'投稿快照',icon:<Archive size={15}/>,action:()=>void switchView('submissions')},{label:'版本记录',icon:<History size={15}/>,action:()=>void switchView('history')},{label:'版本对照',icon:<Columns2 size={15}/>,action:()=>setCompareOpen(true)}]},{title:'论文管理',items:[{label:'论文设置',icon:<Settings2 size={15}/>,action:()=>void switchView('settings')},{label:'返回论文列表',icon:<Home size={15}/>,action:()=>void goLibrary()},{label:'新建或导入论文',icon:<FolderPlus size={15}/>,action:()=>void newPaper()},{label:'备份与恢复',icon:<Archive size={15}/>,action:()=>void switchView('backups')}]}]}/>
              <ToolbarMenu label="视图" groups={[{title:'显示面板',items:[{label:'论文列表',icon:<BookOpen size={15}/>,checked:showProjects,action:()=>setShowProjects(!showProjects)},{label:'项目文件',icon:<Files size={15}/>,checked:showFiles,action:()=>setShowFiles(!showFiles)},{label:'编译提示与日志',icon:<Terminal size={15}/>,checked:consoleOpen,action:()=>setConsoleOpen(!consoleOpen)},{label:'我的修改',icon:<Highlighter size={15}/>,checked:showProvenance,action:toggleProvenance}]},{title:'布局',items:[{label:'均分源码与预览',icon:<Columns2 size={15}/>,action:()=>setEditorPercent(50)},{label:'专注写作',icon:<FileCode2 size={15}/>,action:()=>{setShowProjects(false);setShowFiles(false);setConsoleOpen(false);setAiOpen(false);}}]},{title:'帮助',items:[{label:'快捷键与补全',icon:<CircleHelp size={15}/>,action:()=>setKeyboardOpen(true)},{label:'使用说明',icon:<CircleHelp size={15}/>,action:()=>setHelpOpen(true)}]}]}/>
              <button className="button writing-translate-button" aria-label="翻译选中文字" title="翻译选中文字" onPointerDown={event=>event.preventDefault()} onMouseDown={event=>event.preventDefault()} onClick={translateSelection}><Languages size={15}/><span>翻译</span></button>
              {!pluginMode && <button className={`focus-tool ai-toolbar-button ${aiOpen?'active':''}`} aria-label="AI 助手" aria-expanded={aiOpen} title="打开或收起 AI 助手" onClick={()=>setAiOpen(!aiOpen)}><Sparkles size={16}/><span>AI 助手</span></button>}
            </div>
          </div>
          {conferenceOpen&&<div className="conference-deadline-anchor publication-plan"><ConferenceDropdown project={project} onClose={()=>setConferenceOpen(false)} onError={message=>notify(message,true)} onSaved={p=>{setProjects(old=>old.map(x=>x.id===p.id?p:x));notify('会议与截止时间已保存');}}/></div>}
        </div>}
        {view === 'writing' ? <div className="writing-area" data-writing-pane={writingPane}>
          <div className="panels"><FileTree key={projectId} hidden={!showFiles} onCollapse={()=>{setShowFiles(false);requestAnimationFrame(()=>document.getElementById('writing-files-expand')?.focus());}} files={files} selected={selectedPath} directory={fileDirectory} uploading={fileUploading} onFolderSelect={setFileDirectory} onSelect={path => void openFile(path)} onRename={file=>void beginRename(file)} onNew={(kind,directory)=>setFileAction({kind,directory})} onUpload={selectUpload} onDrop={(files,directory)=>void uploadFiles(files,directory)} onSearch={() => setSearchOpen(true)} onOrganize={pluginMode ? undefined : organizeWithAgent} onAddToChat={pluginMode ? undefined : path=>addQuoteToChat({id:Date.now(),projectId,source:'file',path,...(loadedProject.current===projectId&&docRef.current?.path===path?{content:contentRef.current}:{})})}/><div className="writing-desk">
          <div className="writing-pane-switch" role="group" aria-label="窄窗口写作视图">
            <button type="button" aria-pressed={writingPane==='source'} onClick={()=>setWritingPane('source')}><FileCode2 size={15}/>源码</button>
            <button type="button" aria-pressed={writingPane==='pdf'} onClick={()=>{setWritingPane('pdf');}}><FileText size={15}/>PDF 预览</button>
          </div>
          <div className="editor-preview"><div className="editor-panel" style={{ flexBasis: `${editorPercent}%` }}><div className="panel-title editor-title"><div>{!showFiles && <button id="writing-files-expand" type="button" className="icon-button editor-files-toggle" aria-label="展开项目文件" aria-expanded={false} aria-controls="writing-project-files" title="展开项目文件" onClick={()=>{setShowFiles(true);requestAnimationFrame(()=>document.getElementById('writing-files-collapse')?.focus());}}><Files size={14}/><span>文件</span></button>}<div className="editor-history-buttons" role="group" aria-label="编辑历史"><button className="icon-button" aria-label="撤销" title="撤销（⌘Z / Ctrl+Z）" disabled={!doc||fileLoading||!editorHistory.canUndo} onMouseDown={event=>event.preventDefault()} onClick={()=>runEditorHistory(undo)}><Undo2 size={15}/></button><button className="icon-button" aria-label="重做" title="重做（⌘⇧Z / Ctrl+Shift+Z）" disabled={!doc||fileLoading||!editorHistory.canRedo} onMouseDown={event=>event.preventDefault()} onClick={()=>runEditorHistory(redo)}><Redo2 size={15}/></button></div><FileCode2 size={14}/><span className="editor-current-file" title={selectedPath}>{selectedPath.split('/').pop() || '选择文件'}</span>
            {doc&&!fileLoading&&<span className={`source-save-state ${conflict||saveFailed?'error':isDirty?'pending':''}`}
              title={isDirty?'正在编辑，自动保存只同步源码':savedAt||'文件与本地磁盘一致'}>
              {conflict?'保存冲突':detached?'保存已暂停':editorBarrierLocked?'同步中':saving?'保存中':saveFailed?'保存失败':isDirty?'待保存':'已保存'}
            </span>}</div><div>{doc && <><button type="button" className="icon-button origin-toggle" aria-pressed={showProvenance} aria-label="我的修改" title={showProvenance?'隐藏我改过的段落':'标出我改过的段落'} onClick={toggleProvenance}><Highlighter size={14}/><span>我的修改</span></button><button className="icon-button" aria-label="定位到 PDF" title="把光标所在源行定位到 PDF" disabled={!previewBuild} onClick={()=>void locatePdf()}><Crosshair size={14}/></button>{!pluginMode && <button className="icon-button" aria-label="AI 选区润色" title="修改所选文字或恢复上次建议（⌘⌥E）" onMouseDown={event=>event.preventDefault()} onClick={()=>void beginAiEdit()}><Sparkles size={14}/><span>修改所选</span></button>}</>}{selectedPath&&!managedEntry(selectedPath)&&<button className="icon-button" title="重命名文件" aria-label="重命名文件" disabled={fileLoading||detached} onClick={()=>void beginRename({path:selectedPath,type:'file',name:selectedPath.split('/').pop()!})}><Pencil size={13}/></button>}<button className="icon-button" title="重新载入文件" aria-label="重新载入文件" disabled={!selectedPath || isDirty} onClick={() => void loadFile(selectedPath)}><RefreshCw size={13}/></button></div></div>
          {conflict && <div className="conflict-warning" role="alert"><AlertTriangle size={17}/><div><strong>检测到同时修改</strong><span>{conflict.content===content?'正文相同，但段落修改记录不同，已暂停自动保存。':'磁盘版本与当前编辑不同，已暂停自动保存。'}</span></div><button className="button small" onClick={() => { const el = document.getElementById('conflict-review'); el?.showPopover(); }}>比较并处理</button></div>}
          {editorBarrierLocked && <div className="editor-barrier-banner" role="status"><LoaderCircle size={12} className="spin"/>{pluginMode ? '正在同步文件 · 暂停编辑' : '助手正在同步文件 · 暂停编辑'}</div>}
          {isDirty && saveFailed && !saving && !detached && !conflict && !editorBarrierLocked && <div className="editor-barrier-banner" role="status"><AlertCircle size={12}/>保存未确认，当前编辑仍在此页<button className="button small" onClick={()=>void save()}>重试保存</button></div>}
          {showProvenance&&doc&&!fileLoading&&<WritingSources key={sourceGeneration} editor={editorRef} ranges={displayedRanges} onClose={()=>{toggleProvenance();document.querySelector<HTMLButtonElement>('.origin-toggle')?.focus();}}/>}
          <div className="editor-body">{fileLoading ? <div className="empty-state"><LoaderCircle size={24} className="spin"/><p>正在读取文件</p></div> : fileError ? <div className="empty-state" role="alert"><AlertCircle size={26}/><h3>文件读取失败</h3><p>{fileError}</p><button className="button small" onClick={()=>void loadFile(selectedPath)}><RefreshCw size={13}/>重试读取</button></div> : selectedPath && !textual(selectedPath) ? <div className="binary-preview">{/\.(png|jpe?g|gif|webp|svg)$/i.test(selectedPath) ? <img src={`${pathUrl(projectId)}/raw?path=${queryPath(selectedPath)}`} alt={selectedPath}/> : <div className="empty-state compact"><FileText size={40}/><h3>{selectedPath.split('/').pop()}</h3><p>此文件可下载后使用对应应用打开。</p></div>}<a className="button small" href={`${pathUrl(projectId)}/raw?path=${queryPath(selectedPath)}`} download><Download size={14}/>下载文件</a></div> : doc ? <SourceEditor workspaceId={projectId} restorePosition={!lineTarget} key={`${projectId}:${selectedPath}:${sourceGeneration}`} path={selectedPath} value={content} initialProvenance={displayedRanges} showProvenance={showProvenance} readOnly={editorBarrierLocked || /^reviews\/[^/]+\/response\/responses\.tex$/.test(selectedPath)} completion={sourceCompletion} keyboard={keyboardExtension} onReady={captureEditor} onHistoryChange={captureHistory} onChange={changeEditorContent} diagnostics={sourceDiagnostics} diagnosticsStale={diagnosticsStale} diagnosticBuildId={latest?.id}/> : <div className="empty-state"><FileCode2 size={32}/><h3>选择一份文件</h3><p>在左侧文件树中打开当前主稿或写作笔记。</p></div>}</div>
          <div className="editor-footer"><span>{editorBarrierLocked ? <span className="editor-barrier-status"><LoaderCircle size={11} className="spin"/>{pluginMode ? '文件同步中' : '助手同步中'}</span> : conflict ? <><AlertTriangle size={11}/>保存冲突</> : saving ? <><LoaderCircle size={11} className="spin"/>正在保存</> : isDirty ? <><Circle size={10}/>编辑中 · 即将自动保存</> : <><Check size={12}/>{savedAt || '已与磁盘同步'}</>}{diagnosticsStale&&sourceDiagnostics.some(d=>d.file===selectedPath)&&<span className="editor-issues-stale" title="提示来自上次编译；编辑后的标记仅供参考，请保存或编译后核对"> · 编译提示待更新</span>}</span><span>{doc ? `${editorRef.current?.state.doc.lines ?? content.split('\n').length} 行 · UTF-8` : '本地文件'}</span></div></div><div className="pane-resizer" role="separator" aria-label="调整编辑和预览宽度" aria-orientation="vertical"
            tabIndex={0} aria-valuemin={28} aria-valuemax={72} aria-valuenow={Math.round(editorPercent)}
            title="拖动或用左右方向键调整宽度，双击平分"
            onKeyDown={event=>{
              if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
              event.preventDefault();
              setEditorPercent(current=>event.key==='Home'?28:event.key==='End'?72:
                Math.min(72,Math.max(28,current+(event.key==='ArrowLeft'?-2:2))));
            }}
            onDoubleClick={()=>setEditorPercent(50)} onPointerDown={startResize}/><div className="pdf-panel-container" style={{ flexBasis: `${100 - editorPercent}%` }}><div className="writing-right-pane-body"><PdfPreview compileLabel={saveCompiles?'保存并编译':'编译'} onAddToChat={pluginMode ? undefined : addQuoteToChat} key={`${projectId}:${targetId}`} projectId={projectId} targetId={targetId} buildId={previewBuild?.id} historical={!!previewBuild && previewBuild.id!==lastSuccess?.id} issuesBuild={latest} pdfDiagnostics={previewBuild?.diagnostics} onShowIssues={()=>{setConsoleTab('issues');setConsoleOpen(true);}} onReturnLatest={()=>{setPreviewBuildId('');setTaskBuildId('');}} onNavigateSource={(path,line)=>void openFile(path,line)} onViewBuild={viewBuild} onSourceLocate={locateSource} syncJump={syncJump} syncNotice={syncNotice} url={pdfUrl} stale={stale} status={latest?.status} buildDate={prettyDate(previewBuild?.finishedAt)}/></div></div></div></div>{!pluginMode && aiStarted && aiOpen && <div className="ai-resizer" role="separator" aria-orientation="vertical" aria-label="调整助手宽度" title="拖动调整助手宽度" onPointerDown={startAiResize} onDoubleClick={()=>{setAiWidth(420);try{localStorage.setItem('echopaper:ai-width','420');}catch{}}}/>}{!pluginMode && aiStarted && <div className="ai-panel-host" hidden={!aiOpen} style={{width:aiWidth}}><Suspense fallback={<div className="empty-state compact" role="status"><LoaderCircle size={20} className="spin"/><p>正在加载助手</p></div>}><AiPanel incomingQuote={chatQuote?.projectId === projectId ? chatQuote : undefined} key={project.id} projectId={project.id} targetId={targetId} currentPath={loadedProject.current === projectId ? doc?.path || '' : ''} getCurrentContent={readCurrentContent} onReadSelection={readSourceSelection} tasks={tasks} builds={builds} onStartTask={startAgentTask} onOpenFile={path => void openFile(path)} onViewBuild={id => { const build = builds.find(value => value.id === id); if (!build) { notify('该编译记录尚未载入，已重新读取记录。', true); void refreshBuilds(projectId).catch(() => {}); return; } setTaskBuildId(id); if (build) { if (build.targetId !== targetId) { pendingTaskPreview.current = build.status === 'succeeded' ? id : ''; setTargetId(build.targetId); } else if (build.status === 'succeeded') setPreviewBuildId(id); } setConsoleTab('issues'); setConsoleOpen(true); }} onClose={() => setAiOpen(false)} onFlushReady={captureChatFlush} onSendReady={captureAssistantSend}/></Suspense></div>}</div>
          <div className={`build-console ${consoleOpen ? 'expanded' : ''}`}><div className="console-heading"><button className={`console-tab ${consoleTab === 'issues' ? 'active' : ''}`} onClick={() => { setConsoleTab('issues'); setConsoleOpen(true); }}><AlertCircle size={13}/>检查提示 <span className="count">{Object.values(consoleCounts).reduce((sum,value)=>sum+value,0)}</span></button><button className={`console-tab ${consoleTab === 'log' ? 'active' : ''}`} onClick={() => { setConsoleTab('log'); setConsoleOpen(true); }}><Terminal size={13}/>编译日志</button>{consoleOpen && <div className="writing-issue-strip" role="group" aria-label="编译问题分类"><div className="writing-issue-context">{consoleBuild ? <button type="button" className="writing-check-details" title={`检查构建 ${consoleBuild.id}\n${consoleBuild.finishedAt || consoleBuild.createdAt}`} onClick={()=>{setConsoleTab('issues');setConsoleOpen(true);}}>检查详情 · {prettyDate(consoleBuild.finishedAt || consoleBuild.createdAt)} · {checkStatusLabels[consoleBuild.status]}</button> : <span className="writing-issue-note">尚未编译</span>}{checkVersionNotices.map(notice=><span className="writing-issue-version" key={notice}>{notice}</span>)}{consoleBuild && (consoleBuild.stale || relevantDirty) && <span className="writing-issue-stale">上次结果 · 源码已变化</span>}</div><div className="writing-issue-filters">{(['all','error','reference','warning','placeholder','info'] as const).filter(kind=>kind==='all'||consoleCounts[kind]>0||issueFilter===kind).map(kind=><button key={kind} aria-pressed={consoleOpen && consoleTab === 'issues' && issueFilter === kind} onClick={()=>{setIssueFilter(kind);setConsoleTab('issues');setConsoleOpen(true);}}>{kind === 'all' ? '全部' : issueLabels[kind]}<strong>{kind === 'all' ? Object.values(consoleCounts).reduce((sum,value)=>sum+value,0) : consoleCounts[kind]}</strong></button>)}</div></div>}<div className="toolbar-spacer"/>{consoleBuild && consoleBuild.status !== 'queued' && <a className="console-log-link" href={`/api/builds/${encodeURIComponent(consoleBuild.id)}/artifacts/compile.log`} download>下载完整日志</a>}{consoleBuild && <span className="build-id">{consoleBuild.id.slice(-12)}</span>}<button className="icon-button" aria-label={consoleOpen ? '收起编译面板' : '展开编译面板'} onClick={() => setConsoleOpen(!consoleOpen)}><ChevronDown size={14} style={{ transform: consoleOpen ? 'none' : 'rotate(180deg)' }}/></button></div>{consoleOpen && <div className="console-body">{consoleTab === 'log' ? <pre className="build-log">{consoleBuild?.log || '编译日志将在任务启动后实时显示。'}</pre> : <BuildIssuesPanel filter={issueFilter} onFilterChange={setIssueFilter} build={consoleBuild} references={references} sourceRoot={completionRoot} onRepair={pluginMode ? undefined : repairWithAgent} onOpen={(path,line)=>void openFile(path,line)}/>}</div>}</div>
        </div> : view === 'reviews' ? <Reviews key={`${project.id}:${hub.route.reviewId||''}`} initialRoundId={hub.route.reviewId} project={project} notify={notify} onOpen={(path,line) => void openFile(path,line)} onRefresh={() => { void refreshProjects(); void refreshFiles(projectId); }}/> : view === 'submissions' ? <Submissions key={project.id} project={project} targetId={targetId} notify={notify}/> : view === 'history' ? <Versions key={project.id} project={project} selectedPath={selectedPath} notify={notify} onRestored={() => { void loadFile(selectedPath); void refreshFiles(projectId); }}/> : view === 'backups' ? <Backups beforeBackup={beforeBackup} beforeRestore={beforeBackup}/> : <ProjectSettings project={project} notify={notify} onSaved={p => setProjects(old => old.map(x => x.id === p.id ? p : x))}/>}
      </> : !indexError&&<div className="empty-state" role="status"><LoaderCircle size={22} className="spin"/><p>正在读取论文…</p></div>}
      {view !== 'writing' && <footer className="workspace-footer"><span><span className={`live-dot ${connected ? '' : 'muted'}`}/>{connected ? '本地服务运行中' : '连接本地服务中'}</span><span>{project ? `${project.id} / ${STAGE_LABELS[project.stage]}` : 'EchoPaper · 论文工作台'}</span><span>文件保存在本机<span className="footer-divider">|</span>⌘ S 保存</span></footer>}
    </main>
    {!pluginMode&&view==='writing'&&project&&<WritingSelectionMenu projectId={projectId} buildId={previewBuild?.id} readSource={readSourceSelection} onAdd={addQuoteToChat} onEdit={selection=>{if(selection.projectId!==projectId || selection.path!==selectedPath || selection.documentText!==content || conflict || editorBarrierLocked || editorRef.current?.state.readOnly || /^reviews\/[^/]+\/response\/responses\.tex$/.test(selectedPath)){notify('选区基线已变化，请重新选择源码。',true);return;}setAiEditSelection(selection);}}/> }
    {view==='writing'&&project&&<SelectionTranslation key={`${project.id}:${targetId}`} projectId={project.id}/>}
    <input ref={upload} type="file" multiple hidden onChange={e => void uploadFiles(e.target.files)}/>
    {fileAction&&<FileNameDialog key={fileAction.original?.path??fileAction.kind+fileAction.directory} action={fileAction} onSubmit={submitEntry} onClose={()=>setFileAction(undefined)}/>}
    <div className="toast-stack" aria-live="polite">{toasts.map(t => <div className={`toast ${t.error ? 'error' : ''}`} key={t.id}>{t.error ? <AlertCircle size={16}/> : <CheckCircle2 size={16}/>}<span>{t.message}</span><button className="icon-button" onClick={() => dismissToast(t.id)} aria-label="关闭通知"><X size={13}/></button></div>)}</div>
    {!pluginMode && aiEditSelection && <Suspense fallback={null}><AiEditDialog key={`${aiEditSelection.projectId}:${aiEditSelection.path}:${aiEditSelection.from}:${aiEditSelection.to}`} selection={aiEditSelection} baselineValid={aiEditSelection.projectId === projectId && aiEditSelection.path === selectedPath && aiEditSelection.documentText === content && !conflict && !editorBarrierLocked} onClose={()=>setAiEditSelection(undefined)} onApply={applyAiEdit}/></Suspense>}
    {excerptsOpen&&<ExcerptPicker path={selectedPath} onInsert={insertExcerpt} onClose={()=>setExcerptsOpen(false)}/>}
    {evidenceOpen&&project&&<PaperEvidencePanel intent={evidenceIntent} key={`${project.id}:${selectedPath}`} projectId={project.id} path={selectedPath} beforeAssociate={async fileHash=>{
      if(editorBarrierLockedRef.current||conflictRef.current||!await save())return;
      if(editorBarrierLockedRef.current||conflictRef.current||projectRef.current!==project.id||pathRef.current!==selectedPath)return;
      const current=docRef.current;
      if(!current)return textual(selectedPath)?undefined:fileHash;
      if(current.path===selectedPath&&current.content===contentRef.current)return current.hash;
    }} onClose={()=>{setEvidenceOpen(false);setEvidenceIntent(undefined);}} onGuard={registerEvidenceGuard} onNavigate={path=>{void(async()=>{if(conflictRef.current){notify('请先处理源码保存冲突。',true);return;}if(!await save())return;await chatFlush.current?.();hub.navigate(path);})().catch(e=>notify(e.message,true));}}/>}
    {referenceOpen && project && <ReferencePanel key={project.id} projectId={project.id} onClose={()=>setReferenceOpen(false)} onNavigate={(path,line)=>{setReferenceOpen(false);void openFile(path,line);}} onInsert={insertReference} onChanged={()=>{void refreshReferences(projectId);void refreshFiles(projectId);}}/>}
    {compareOpen && project && <Suspense fallback={<HubDialog title="版本对比" onClose={()=>setCompareOpen(false)}><p role="status">正在打开版本对比…</p></HubDialog>}>
      <VersionCompare key={`${project.id}:${targetId}`} project={project} builds={builds} targetId={targetId} onClose={()=>setCompareOpen(false)}/>
    </Suspense>}
    {projectDialog}
    {researchMapOpen && project && <HubDialog title={`研究对照 · ${project.id}`} onClose={()=>setResearchMapOpen(false)} wide><ResearchMap key={project.id} projectId={project.id}/></HubDialog>}
    {searchOpen && <Modal title="在项目中搜索" onClose={() => setSearchOpen(false)} wide><div className="search-box"><Search size={18}/><input autoFocus placeholder="搜索源码、参考文献和笔记" aria-label="搜索关键词" value={search} onChange={e => setSearch(e.target.value)}/><kbd>⌘ ⇧ F</kbd></div><div className="search-results">{searchResults.map((r, i) => <button key={i} onClick={() => { setSearchOpen(false); void openFile(r.path, r.line); }}><div><FileText size={13}/><strong>{r.path}</strong><span>第 {r.line} 行</span></div><p>{r.text}</p></button>)}{!searchResults.length && <p className="search-empty">{search.trim() ? '没有找到匹配内容' : '输入关键词，查找当前论文的文件内容。'}</p>}</div></Modal>}
    {keyboardOpen && <KeyboardHelp onClose={()=>setKeyboardOpen(false)}/>}
    {helpOpen && <Modal title="EchoPaper 使用说明" onClose={() => setHelpOpen(false)}><div className="help-content"><p>默认聚焦源码和 PDF。左上角切换论文；在源码标题行点击「文件」展开目录；「研究」查看依据与文献；「投稿」打开审稿、投稿、版本与论文设置；「视图」切换面板和布局。</p><ol><li><strong>写作：</strong>打开源码直接编辑，停顿后自动保存；⌘S 立即保存。</li><li><strong>编译：</strong>点击编译，或主动保存当前目标源码后编译。自动保存与文件监听不触发构建；首次编译可能下载依赖。</li><li><strong>配合 Codex：</strong>在聊天中要求修改同一份主稿；网页自动检测变化，同时修改时会保留双方内容供你处理。</li><li><strong>版本：</strong>在关键节点保存说明。投稿快照固定保存当时材料，后续修改不影响快照。</li><li><strong>审稿：</strong>按轮次整理原始意见、回复与正文修改位置，回复文档独立编译。</li></ol><p className="quiet">详细操作和验证边界见工作空间根目录的 README.md。</p></div></Modal>}
    {conflict && <div id="conflict-review" popover="auto" className="conflict-popover"><div className="modal-heading"><div><h2>保留两份修改，再决定如何合并</h2></div><button className="icon-button" aria-label="关闭冲突比较" onClick={() => document.getElementById('conflict-review')?.hidePopover()}><X size={18}/></button></div><p className="quiet">{selectedPath} · 自动保存已暂停。你可以关闭此面板，在编辑器中手动合并后再次打开。{conflict.content===content?' 正文相同，请选择要保留的来源记录。':''}</p><div className="conflict-columns"><div><h3>当前编辑草稿</h3><pre>{content}</pre></div><div><h3>磁盘上的最新内容</h3><pre>{conflict.content}</pre></div></div><div className="conflict-actions"><button className="button" onClick={() => downloadText(`${selectedPath.split('/').pop()}.draft.txt`, content)}><Download size={14}/>下载当前草稿</button><div className="toolbar-spacer"/><button className="button" onClick={acceptDisk}>载入磁盘版本并下载草稿</button><button className="button primary" onClick={async () => { const ok = await save(conflict.hash,conflict.provenanceHash??null); if (ok) notify('已按你的选择保存当前编辑内容'); }}>以当前编辑内容保存</button></div></div>}
  </div>;
}
