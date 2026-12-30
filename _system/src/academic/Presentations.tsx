import { workspaceLocal as localStorage } from '../workspaceScope';
import { requestHostTask } from '../hostHandoff';
import {pluginMode} from '../workbenchMode';
import { readablePresentationOutline } from '../../shared/presentation-outline';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, CheckCircle2, CircleAlert, Download, FileText, FolderSearch, Image, Layers3, LoaderCircle, Plus, Presentation, RefreshCw, Save, Settings2, Trash2, Upload, X } from 'lucide-react';
import { api, ApiError, downloadText, json, prettyDate } from '../api';
import type { PresentationBlock, PresentationDocument, PresentationFile, PresentationJob, PresentationLanguage, PresentationLayout, PresentationSection, PresentationSlide } from '../../shared/presentation-types';
import type { Resource, ResourcePage } from '../../shared/workspace-types';
import { recoverableOutline, withAddedMaterials } from './presentationDraft';
import PresentationPreview from './PresentationPreview';
import SearchExcerpt from './SearchExcerpt';
import {Dialog,activeStatuses,languageLabels,statusLabels,usePresentationStyles} from './presentationUi';
import './presentations.css';

const ResearchTextEditor = lazy(() => import('./ResearchTextEditor'));

export interface PresentationsProps {
  presentationId: string;
  paperId?: string;
  onNavigate: (path: string) => void;
  onDirtyGuard?: (guard: (() => Promise<boolean>) | undefined) => void;
  onError?: (message: string) => void;
  takeAttachmentWarning?: (id: string) => string | undefined;
}
type Stage = 'materials' | 'style' | 'outline' | 'edit';
type Draft = { document: PresentationDocument; baselineHash: string; baselineDocument?: PresentationDocument; savedAt: string; chartSeriesDrafts?: Record<string, string>; sourceDraft?: {name:string;text:string} };
type AIConfig = { defaultModel: string | null; assistant?: { roles: {id: string; enabled: boolean; modelId: string | null}[] }; models: { id: string; label: string; configured: boolean; providerLabel: string; contextWindow: number }[] };
const endpoint = (id: string) => `/api/presentations/${encodeURIComponent(id)}`;
const draftKey = (id: string) => `echopaper:presentation-draft:${id}`;
const sections: PresentationSection[] = ['封面', '目录', '研究背景', '研究内容', '研究结果', '未来计划', '致谢'];
const layouts: Record<PresentationLayout, string> = { cover: '封面', contents: '目录', explanation: '内容说明', comparison: '对照比较', table: '表格', figure: '图文', pipeline: '方法流程', case: '英文案例', thanks: '致谢' };
const noteLabels = { purpose: '本页目的', speech: '讲稿建议', transition: '过渡句', questions: '可能追问' };
const sourceTextLabels = { ocr: '阅读解析原文', 'pdf-cache': '已缓存的 PDF 文字层', 'pdf-text': 'PDF 文字层', mixed: '阅读解析与 PDF 文字层' };
const clone = <T,>(value: T): T => structuredClone(value);
const serialize = (value: unknown) => JSON.stringify(value);
const seriesKey = (slideId: string, blockId: string) => `${slideId}:${blockId}`;
const sourceExtensions = ['.pdf', '.txt', '.md', '.tex', '.bib', '.csv', '.tsv', '.json', '.yaml', '.yml', '.png', '.jpg', '.jpeg', '.webp'];
function sameDocument(first: PresentationDocument, second: PresentationDocument) {
  if (first === second) return true;
  const { sources: firstSources, ...firstContents } = first;
  const { sources: secondSources, ...secondContents } = second;
  return serialize(firstContents) === serialize(secondContents)
    && (firstSources === secondSources || serialize(firstSources) === serialize(secondSources));
}
const formatSeries = (block: PresentationBlock) => (block.series || []).map(series => [series.name, ...series.values].join(' | ')).join('\n');
function parseSeries(raw: string, columns: number): { series: NonNullable<PresentationBlock['series']>; error?: string } {
  const series: NonNullable<PresentationBlock['series']> = [];
  for (const [index, line] of raw.split('\n').entries()) {
    if (!line.trim()) continue;
    const [name, ...numbers] = line.split(/\t|\s*\|\s*/);
    if (!numbers.length || numbers.some(value => !value.trim() || !Number.isFinite(Number(value)))) return { series: [], error: `第 ${index + 1} 行含未完成或无效数字，请填写完整数值。` };
    if (!columns || numbers.length !== columns) return { series: [], error: `第 ${index + 1} 行需要 ${columns || '与横轴对应的'} 个数值，请核对横轴标签。` };
    series.push({ name, values: numbers.map(Number) });
  }
  return series.length ? { series } : { series, error: '请至少填写一行完整数据。' };
}
const uniqueId = (kind: string) => `${kind}-${crypto.randomUUID()}`;
const newBlock = (type: PresentationBlock['type'] = 'text'): PresentationBlock => ({ id: uniqueId('block'), type, ...(type === 'table' ? { headers: ['项目', '内容'], rows: [['', '']] } : type === 'steps' ? { steps: [{ title: '', text: '' }] } : type === 'chart' ? { labels: [], series: [] } : { text: '', textEn: '' }), ...(type === 'case' ? { verbatim: true } : {}) });
const newSlide = (): PresentationSlide => ({ id: uniqueId('slide'), section: '研究内容', layout: 'explanation', title: '新页面', titleEn: '', keyMessage: '', blocks: [newBlock()], notes: { purpose: '', speech: '', transition: '', questions: '' }, sourceIds: [] });

function LanguageSelect({ label, value, onChange }: { label: string; value: PresentationLanguage; onChange: (value: PresentationLanguage) => void }) {
  return <label className="presentation-field"><span>{label}</span><select value={value} onChange={event => onChange(event.target.value as PresentationLanguage)}>{Object.entries(languageLabels).map(([key, text]) => <option value={key} key={key}>{text}</option>)}</select></label>;
}

export default function Presentations({ presentationId, paperId, onNavigate, onDirtyGuard, onError, takeAttachmentWarning }: PresentationsProps) {
  const {styles,readingStyles,styleError,retryStyles}=usePresentationStyles();
  const [file, setFile] = useState<PresentationFile>(), [document, setDocument] = useState<PresentationDocument>();
  const [chartSeriesDrafts, setChartSeriesDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [readError, setReadError] = useState(''), [loadRevision, setLoadRevision] = useState(0);
  const [stage, setStage] = useState<Stage>('materials'), [selectedSlide, setSelectedSlide] = useState(''), [inspector, setInspector] = useState<'content' | 'notes' | 'sources'>('content');
  const [showReadableOutline, setShowReadableOutline] = useState(false);
  const [discardDraft, setDiscardDraft] = useState(false);
  const [jobs, setJobs] = useState<PresentationJob[]>([]), [pollStopped, setPollStopped] = useState(false), [pollRevision, setPollRevision] = useState(0);
  const [readingJobs, setReadingJobs] = useState(false), [jobReadError, setJobReadError] = useState('');
  const [chosenModelId, setChosenModelId] = useState('');
  const [aiConfig, setAiConfig] = useState<AIConfig>(), [aiReadError, setAiReadError] = useState('');
  const [reviewed, setReviewed] = useState(false), [recovery, setRecovery] = useState<Draft>(), [conflict, setConflict] = useState<PresentationFile>(), [compareOpen, setCompareOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false), [reloadOpen, setReloadOpen] = useState(false), [deleteSlideId, setDeleteSlideId] = useState(''), [removeSourceId, setRemoveSourceId] = useState('');
  const [sourceText, setSourceText] = useState(''), [sourceName, setSourceName] = useState(''), [resourceQuery, setResourceQuery] = useState(''), [resourceSearchOpen, setResourceSearchOpen] = useState(false);
  const [resources, setResources] = useState<Resource[]>([]), [resourceLoading, setResourceLoading] = useState(false), [resourceError, setResourceError] = useState('');
  const [regenerateInstruction, setRegenerateInstruction] = useState('');
  const [replaceOutline, setReplaceOutline] = useState<'manual' | 'model'>();
  const latest = useRef({ document, file, presentationId, chartSeriesDrafts, sourceText, sourceName });
  latest.current = { document, file, presentationId, chartSeriesDrafts, sourceText, sourceName };
  const actionLock = useRef(false), leaveResolver = useRef<((value: boolean) => void) | undefined>(undefined), errorCallback = useRef(onError);
  errorCallback.current = onError;
  const uploadRef = useRef<HTMLInputElement>(null), loadEpoch = useRef(0), draftStorageWarned = useRef(false);
  const detailRoot = useRef<HTMLElement>(null);
  const [docDirty, setDocDirty] = useState(false);
  useEffect(() => {
    if (!document || !file || document === file.document) { setDocDirty(false); return; }
    setDocDirty(true);
    const timer = setTimeout(() => { setDocDirty(!sameDocument(document, file.document)); }, 300);
    return () => clearTimeout(timer);
  }, [document, file]);
  const dirty = docDirty || Object.keys(chartSeriesDrafts).length > 0;
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  const pendingSource=!!(sourceText.trim()||sourceName.trim());
  const unsavedRef=useRef(dirty||pendingSource);unsavedRef.current=dirty||pendingSource;
  const job = jobs.find(item => activeStatuses.includes(item.status)) || jobs[0];
  const hasActiveJob = !!job && activeStatuses.includes(job.status);
  const disabled = !!busy || hasActiveJob;
  const canStartJob = !disabled && !recovery && !readingJobs && !jobReadError && !conflict;
  const activeSlide = document?.slides.find(slide => slide.id === selectedSlide) || document?.slides[0];
  const slideIndex = activeSlide ? document!.slides.findIndex(slide => slide.id === activeSlide.id) : 0;
  const style = styles.find(item => item.id === document?.styleId && item.version === document?.styleVersion);
  const successfulExport = jobs.find(item => item.kind === 'export' && item.status === 'succeeded' && item.downloadUrl);
  const exportedDocumentHash = successfulExport?.documentHash;
  const exportCurrent = !!successfulExport && !!exportedDocumentHash && exportedDocumentHash === file?.hash && !dirty;
  const availableModels = aiConfig?.models?.filter(model => model.configured) || [];
  const defaultModelId = aiConfig?.assistant?.roles?.find(role => role.id === 'coordinator' && role.enabled)?.modelId ?? aiConfig?.defaultModel;
  const suggestedModelId = availableModels.find(model => model.id === defaultModelId)?.id || (availableModels.length === 1 ? availableModels[0].id : '');
  const generationModel = availableModels.find(model => model.id === (chosenModelId || suggestedModelId));
  const modelReady = !!generationModel && !aiReadError;

  useEffect(() => { setChosenModelId(''); }, [presentationId]);
  const notifyError = useCallback((message: string) => { setError(message); errorCallback.current?.(message); }, []);
  const acceptFile = useCallback((next: PresentationFile) => { setFile(next); setDocument(next.document); setChartSeriesDrafts({}); setConflict(undefined); setReviewed(false); }, []);
  const refreshAI = useCallback(async () => { try { const next = await api<AIConfig>('/api/ai/config'); setAiConfig(next); setAiReadError(''); } catch (error: unknown) { setAiReadError(error instanceof Error ? error.message : '模型配置读取失败'); } }, []);

  useEffect(() => { if (pluginMode) return; void refreshAI(); window.addEventListener('echopaper:model-config-changed', refreshAI); return () => window.removeEventListener('echopaper:model-config-changed', refreshAI); }, [refreshAI]);
  useEffect(() => {
    const epoch = ++loadEpoch.current, abort = new AbortController();
    const requestOptions = { signal: abort.signal, timeoutMs: 12_000 };
    setDiscardDraft(false); setLoading(true); setReadError(''); setError(''); setNotice(''); setRecovery(undefined); setConflict(undefined);
    setDocument(undefined); setFile(undefined); setChartSeriesDrafts({}); setJobs([]); setJobReadError('');
    setReadingJobs(true); setPollStopped(false); setReviewed(false); setSourceText(''); setSourceName('');
    setInspector('content'); setRegenerateInstruction(''); setShowReadableOutline(false);
    void api<{ jobs: PresentationJob[] }>(`${endpoint(presentationId)}/jobs`, requestOptions).then(result => {
      if (abort.signal.aborted) return;
      setJobs(result.jobs);
    }).catch(error => {
      if (!abort.signal.aborted) setJobReadError(error.message);
    }).finally(() => {
      if (!abort.signal.aborted) setReadingJobs(false);
    });
    const load = async () => {
      try {
        const next = await api<PresentationFile>(endpoint(presentationId), requestOptions);
        if (abort.signal.aborted || epoch !== loadEpoch.current) return;
        acceptFile(next); setSelectedSlide(next.document.slides[0]?.id || '');
        setStage(next.document.slides.length ? 'edit' : next.document.sources.length ? 'style' : 'materials');
        const warning=takeAttachmentWarning?.(presentationId);
        if(warning)setError(warning);
        try { const saved = localStorage.getItem(draftKey(presentationId)); if (saved) { const draft = JSON.parse(saved) as Draft; if (draft.document?.id === presentationId && draft.baselineHash && (!sameDocument(draft.document, next.document) || Object.keys(draft.chartSeriesDrafts || {}).length || draft.sourceDraft?.text.trim() || draft.sourceDraft?.name.trim())) setRecovery(draft); else localStorage.removeItem(draftKey(presentationId)); } } catch { /* An unavailable local draft does not replace the saved document. */ }
      } catch (error: unknown) { if (!abort.signal.aborted) setReadError(error instanceof Error ? error.message : '读取演示项目失败'); }
      finally { if (!abort.signal.aborted && epoch === loadEpoch.current) setLoading(false); }
    };
    void load();
    return () => abort.abort();
  }, [presentationId, loadRevision, acceptFile, takeAttachmentWarning]);

  useEffect(() => {
    if (!loading) detailRoot.current?.scrollIntoView({ block: 'start', inline: 'nearest' });
  }, [stage, presentationId, loading]);

  useEffect(() => {
    if (!document || !file || recovery) return;
    const timer = window.setTimeout(() => {
      try {
        if (dirty||pendingSource) localStorage.setItem(draftKey(document.id), serialize({ document, baselineHash: file.hash, baselineDocument: file.document, chartSeriesDrafts, sourceDraft:{name:sourceName,text:sourceText}, savedAt: new Date().toISOString() } satisfies Draft));
        else localStorage.removeItem(draftKey(document.id));
      } catch { if (!draftStorageWarned.current) { setNotice('浏览器本地草稿空间不可用，请及时保存或下载内容备份。'); draftStorageWarned.current = true; } }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [document, file, dirty, recovery, chartSeriesDrafts,pendingSource,sourceName,sourceText]);
  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => { if (unsavedRef.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', handler); return () => window.removeEventListener('beforeunload', handler);
  }, []);
  useEffect(() => {
    onDirtyGuard?.(async () => {
      if (actionLock.current) { notifyError('当前操作正在完成，请稍后再切换页面。'); return false; }
      if (!unsavedRef.current) return true;
      if (leaveResolver.current) return false;
      return new Promise<boolean>(resolve => { leaveResolver.current = resolve; setLeaveOpen(true); });
    });
    return () => { onDirtyGuard?.(undefined); leaveResolver.current?.(false); leaveResolver.current = undefined; };
  }, [onDirtyGuard, notifyError]);

  function updateDocument(edit: (next: PresentationDocument) => void) {
    setDocument(current => { if (!current) return current; const next = { ...current }; edit(next); delete next.approvedOutlineHash; return next; });
    setReviewed(false); setNotice('');
  }
  function updateSlide(patch: Partial<PresentationSlide>) {
    if (activeSlide) updateDocument(next => { next.slides = next.slides.map(slide => slide.id === activeSlide.id ? { ...slide, ...patch } : slide); });
  }
  function updateBlock(blockId: string, patch: Partial<PresentationBlock>) {
    if (activeSlide) updateSlide({ blocks: activeSlide.blocks.map(block => block.id === blockId ? { ...block, ...patch } : block) });
  }
  function backupDraft() { const current = latest.current.document; if (current) downloadText(`${current.title || current.id}-内容备份.json`, JSON.stringify({ document: current, baselineHash: latest.current.file?.hash, chartSeriesDrafts: latest.current.chartSeriesDrafts, sourceDraft:{name:latest.current.sourceName,text:latest.current.sourceText}, savedAt: new Date().toISOString() }, null, 2)); }
  function persistDraftNow() { const current = latest.current; if (current.document && current.file) { try { localStorage.setItem(draftKey(current.document.id), serialize({ document: current.document, baselineHash: current.file.hash, baselineDocument: current.file.document, chartSeriesDrafts: current.chartSeriesDrafts, sourceDraft:{name:current.sourceName,text:current.sourceText}, savedAt: new Date().toISOString() })); return true; } catch { backupDraft(); return true; } } return false; }
  async function reportFailure(error: unknown) {
    if (error instanceof ApiError && error.status === 409 && latest.current.presentationId) {
      try {
        const disk = await api<PresentationFile>(endpoint(latest.current.presentationId), { timeoutMs: 12_000 });
        if (disk.hash !== latest.current.file?.hash) {
          setConflict(disk);
          if (unsavedRef.current) persistDraftNow();
          return;
        }
      } catch { if (unsavedRef.current) persistDraftNow(); }
    }
    notifyError(error instanceof Error ? error.message : '操作失败，请重试。');
  }
  async function saveDocument(): Promise<PresentationFile | undefined> {
    const current = latest.current;
    if (!current.document || !current.file) return undefined;
    if (!current.document.title.trim()) { notifyError('请填写演示标题后保存。'); return undefined; }
    const snapshot = Object.keys(current.chartSeriesDrafts).length
      ? { ...current.document, slides: clone(current.document.slides) }
      : current.document;
    for (const [key, raw] of Object.entries(current.chartSeriesDrafts)) {
      const [slideId, blockId] = key.split(':');
      const slideIndex = snapshot.slides.findIndex(slide => slide.id === slideId), block = snapshot.slides[slideIndex]?.blocks.find(item => item.id === blockId);
      if (!block || block.type !== 'chart') continue;
      const parsed = parseSeries(raw, block.labels?.length || 0);
      if (parsed.error) { notifyError(`第 ${slideIndex + 1} 页图表数据未保存：${parsed.error}`); return undefined; }
      block.series = parsed.series;
    }
    if (sameDocument(snapshot, current.file.document)) { setChartSeriesDrafts({}); latest.current = { ...latest.current, chartSeriesDrafts: {} }; return current.file; }
    try {
      const next = await api<PresentationFile>(endpoint(snapshot.id), json('PUT', { document: snapshot, expectedHash: current.file.hash }));
      setFile(next);
      const canAdopt = latest.current.document === current.document && latest.current.chartSeriesDrafts === current.chartSeriesDrafts;
      if (canAdopt) { setDocument(next.document); setChartSeriesDrafts({}); try { if(!latest.current.sourceText.trim()&&!latest.current.sourceName.trim())localStorage.removeItem(draftKey(snapshot.id)); } catch { /* Saved on disk. */ } }
      setConflict(undefined); setNotice('内容已保存。');
      latest.current = { ...latest.current, file: next, document: canAdopt ? next.document : latest.current.document, chartSeriesDrafts: canAdopt ? {} : latest.current.chartSeriesDrafts };
      return next;
    } catch (error: unknown) { await reportFailure(error); return undefined; }
  }
  async function run(label: string, action: () => Promise<void>) {
    if (actionLock.current) return;
    actionLock.current = true; setBusy(label); setError(''); setNotice('');
    try { await action(); } catch (error: unknown) { await reportFailure(error); }
    finally { actionLock.current = false; setBusy(''); }
  }
  async function save() { await run('正在保存', async () => { await saveDocument(); }); }
  const saveAction = useRef({ save, disabled, conflict });
  saveAction.current = { save, disabled: disabled || !!recovery, conflict };
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's' && latest.current.document) {
        event.preventDefault(); event.stopPropagation();
        if (!saveAction.current.disabled && !saveAction.current.conflict) void saveAction.current.save();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);
  function acceptAddedSource(next: PresentationFile) {
    const current = latest.current;
    const updated = withAddedMaterials(next, current.document, current.file);
    setFile(next); setDocument(updated); setReviewed(false);
    latest.current = { ...current, file: next, document: updated };
  }
  async function addSource(input: { text?: string; name?: string; resourceId?: string; paperId?: string }) {
    await run('正在接入材料', async () => {
      const saved = latest.current.file; if (!saved || conflict) return;
      const next = await api<PresentationFile>(`${endpoint(saved.document.id)}/sources`, json('POST', { ...input, expectedHash: saved.hash }));
      acceptAddedSource(next);
      if(input.text!==undefined){
        setSourceText('');setSourceName('');
      }
      setResourceSearchOpen(false); setNotice('材料已接入。');
    });
  }
  async function removeSource() {
    await run('正在移除材料', async () => {
      const saved = await saveDocument(); if (!saved) return;
      const next = await api<PresentationFile>(`${endpoint(saved.document.id)}/sources/${encodeURIComponent(removeSourceId)}`, json('DELETE', { expectedHash: saved.hash }));
      acceptFile(next); setRemoveSourceId(''); setNotice('材料已从演示移除。原始文件保持不变。');
    });
  }
  async function uploadFiles(files: FileList | null) {
    if (!files?.length) return;
    const selected = Array.from(files);
    if (uploadRef.current) uploadRef.current.value = '';
    await run('正在导入文件', async () => {
      let saved = latest.current.file; if (!saved || conflict) return;
      for (const upload of selected) {
        const body = new FormData(); body.append('file', upload);
        saved = await api<PresentationFile>(`${endpoint(saved.document.id)}/sources/upload?expectedHash=${encodeURIComponent(saved.hash)}`, { method: 'POST', body });
        acceptAddedSource(saved);
      }
      setNotice(`已导入 ${selected.length} 个文件。`);
    });
  }
  useEffect(() => {
    if (!resourceSearchOpen) return;
    const abort = new AbortController(); setResourceLoading(true); setResourceError(''); setResources([]);
    const timer = window.setTimeout(() => { void api<ResourcePage>(`/api/workspace/resources?q=${encodeURIComponent(resourceQuery)}&limit=50`, { signal: abort.signal, timeoutMs: 12_000 }).then(result => { if (!abort.signal.aborted) setResources(result.resources.filter(item => item.kind === 'file' && !item.missing && sourceExtensions.some(ext => item.path.toLowerCase().endsWith(ext)))); }).catch(error => { if (!abort.signal.aborted) setResourceError(error.message); }).finally(() => { if (!abort.signal.aborted) setResourceLoading(false); }); }, 200);
    return () => { abort.abort(); window.clearTimeout(timer); };
  }, [resourceQuery, resourceSearchOpen]);
  async function startJob(kind: 'outline' | 'export' | 'slide', manual = false, recoverJobId?: string) {
    if (!canStartJob) return;
    if (kind === 'export' && !reviewed) { notifyError('请先确认已检查当前大纲。'); return; }
    if (kind !== 'export' && !manual && !recoverJobId && (pluginMode || !modelReady)) { notifyError('请选择本次生成使用的模型，或手动建立大纲。'); return; }
    await run(kind === 'export' ? '正在提交生成任务' : kind === 'slide' ? '正在提交单页重写' : '正在提交大纲任务', async () => {
      const saved = await saveDocument(); if (!saved) return;
      const path = kind === 'slide' ? `${endpoint(saved.document.id)}/slides/${encodeURIComponent(activeSlide!.id)}/regenerate` : `${endpoint(saved.document.id)}/${kind === 'export' ? 'export' : 'outline'}`;
      const payload = kind === 'export' ? { expectedHash: saved.hash, approvedOutlineHash: saved.hash } : kind === 'outline' ? { expectedHash: saved.hash, manual, ...(recoverJobId ? { recoverJobId } : {}) } : { expectedHash: saved.hash, instruction: regenerateInstruction.trim() };
      const next = await api<PresentationJob>(path, json('POST', { ...payload, ...(kind !== 'export' && !manual && !recoverJobId ? { modelId: generationModel!.id } : {}) }));
      setJobs(current => [next, ...current.filter(item => item.id !== next.id)]); setPollStopped(false);
      setReplaceOutline(undefined);
    });
  }
  function handOffPresentation(kind: 'outline' | 'slide') {
    const slide = kind === 'slide' ? activeSlide : undefined;
    if (!document || (kind === 'slide' && (!slide || !regenerateInstruction.trim()))) return;
    const task = [
      kind === 'outline' ? '请根据现有材料拟定汇报大纲。' : '请根据修改要求改写指定的汇报页。',
      '汇报：' + document.title + '（演示 ID ' + document.id + '）',
      '现有汇报：' + (file?.storagePath ?? 'workspace/presentations/' + document.id + '/presentation.json'),
      '时长：' + document.durationMinutes + ' 分钟，目标页数：' + document.targetSlides + '，幻灯片语言：' + document.language,
      ...(slide ? ['页面：第 ' + (slideIndex + 1) + ' 页，' + slide.title + '（页面 ID ' + slide.id + '）', '修改要求：' + regenerateInstruction.trim()] : []),
      '已接入材料：', ...document.sources.map(source => [
        '- ' + source.name + '（材料 ID ' + source.id + '）',
        source.paperId && '论文 ID ' + source.paperId,
        source.resourceId && '资料 ID ' + source.resourceId,
        source.path && '来源路径 ' + source.path,
        source.assetId && '附件 assets/' + source.assetId,
        source.page && 'PDF 第 ' + source.page + ' 页',
      ].filter(Boolean).join('，')),
      ...(dirty ? ['编辑器有未保存内容。请以能核对的已保存材料为准，说明缺少的内容。'] : []),
      '仅读取所需材料，将建议回复到本会话。标注关键结论和数据的来源，说明无法核验的数据。'
    ].join('\n');
    requestHostTask({ kind, text: task });
  }
  function requestOutline(manual: boolean) {
    if (document?.slides.length) setReplaceOutline(manual ? 'manual' : 'model');
    else void startJob('outline', manual);
  }
  const acceptJobDocument = useCallback((next: PresentationJob, disk: PresentationFile) => {
    if (dirtyRef.current) {
      if (disk.hash !== latest.current.file?.hash) setConflict(disk);
    } else if (disk.hash !== latest.current.file?.hash) {
      acceptFile(disk);
      setSelectedSlide(current => disk.document.slides.some(slide => slide.id === current) ? current : disk.document.slides[0]?.id || '');
    }
    if (next.status === 'succeeded') {
      if (dirtyRef.current) setNotice('任务已完成，本地编辑已保留。');
      else {
        if (next.kind === 'outline') setStage('outline');
        if (next.kind === 'export') setStage('edit');
        setNotice(next.kind === 'export' ? 'PPTX 已生成，可以下载。' : '大纲内容已更新，请逐页检查。');
      }
    }
  }, [acceptFile]);
  const deckReady = !!document;
  const jobIdentity = job?.id;
  const jobActive = job ? activeStatuses.includes(job.status) : false;
  useEffect(() => {
    if (!deckReady || !jobIdentity || !jobActive) return;
    const abort = new AbortController(); let timer: number | undefined, attempts = 0; const started = Date.now();
    setPollStopped(false);
    const poll = async () => {
      if (abort.signal.aborted) return;
      if (++attempts > 300 || Date.now() - started > 15 * 60 * 1000) { setPollStopped(true); return; }
      try {
        const next = await api<PresentationJob>(`${endpoint(presentationId)}/jobs/${encodeURIComponent(jobIdentity)}`, { signal: abort.signal, timeoutMs: 12_000 });
        if (abort.signal.aborted) return;
        if (!activeStatuses.includes(next.status)) {
          try {
            const disk = await api<PresentationFile>(endpoint(presentationId), { signal: abort.signal, timeoutMs: 12_000 });
            if (!abort.signal.aborted) acceptJobDocument(next, disk);
          } catch (error: unknown) {
            if (!abort.signal.aborted) setJobReadError(error instanceof Error ? error.message : '读取任务后的文稿失败。');
          }
          if (abort.signal.aborted) return;
          setJobs(current => [next, ...current.filter(item => item.id !== next.id)]);
          return;
        }
        setJobs(current => [next, ...current.filter(item => item.id !== next.id)]);
        timer = window.setTimeout(poll, 2000);
      } catch (error: unknown) { if (!abort.signal.aborted) { setPollStopped(true); notifyError(`任务状态读取失败：${error instanceof Error ? error.message : '网络连接异常'}。可手动刷新状态。`); } }
    };
    timer = window.setTimeout(poll, 500);
    return () => { abort.abort(); if (timer) window.clearTimeout(timer); };
  }, [presentationId, deckReady, jobIdentity, jobActive, pollRevision, acceptJobDocument, notifyError]);
  async function refreshJobs() {
    await run('正在刷新任务', async () => {
      const result = await api<{ jobs: PresentationJob[] }>(`${endpoint(presentationId)}/jobs`, { timeoutMs: 12_000 });
      const next = result.jobs.find(item => activeStatuses.includes(item.status)) || result.jobs[0];
      if (next && !activeStatuses.includes(next.status)) {
        const disk = await api<PresentationFile>(endpoint(presentationId), { timeoutMs: 12_000 });
        if (disk.hash !== latest.current.file?.hash || next.id !== job?.id) acceptJobDocument(next, disk);
      }
      setJobs(result.jobs); setJobReadError(''); setPollStopped(false); setPollRevision(current => current + 1);
    });
  }
  async function cancelJob() { await run('正在取消任务', async () => { if (!job) return; const next = await api<PresentationJob>(`${endpoint(presentationId)}/jobs/${encodeURIComponent(job.id)}/cancel`, json('POST', {})); acceptJobDocument(next, await api<PresentationFile>(endpoint(presentationId), { timeoutMs: 12_000 })); setJobs(current => [next, ...current.filter(item => item.id !== next.id)]); }); }
  function switchStage(next: Stage) { if (!busy) setStage(next); }
  function moveSlide(from: number, to: number) { if (from === to || to < 0 || !document || to >= document.slides.length) return; updateDocument(next => { const slides = [...next.slides]; const [slide] = slides.splice(from, 1); slides.splice(to, 0, slide); next.slides = slides; }); }
  function addSlide() { const slide = newSlide(); updateDocument(next => { const index = next.slides.findIndex(item => item.id === activeSlide?.id) + 1; next.slides = [...next.slides.slice(0, index), slide, ...next.slides.slice(index)]; }); setSelectedSlide(slide.id); setInspector('content'); }
  function removeSlide() { updateDocument(next => { next.slides = next.slides.filter(slide => slide.id !== deleteSlideId); }); if (selectedSlide === deleteSlideId) setSelectedSlide(document?.slides.find(slide => slide.id !== deleteSlideId)?.id || ''); setDeleteSlideId(''); }
  function resolveLeave(value: boolean) { setLeaveOpen(false); leaveResolver.current?.(value); leaveResolver.current = undefined; }
  async function reloadDisk() { await run('正在载入最新内容', async () => { const current = latest.current; const preserved = unsavedRef.current && current.document && current.file ? { document: current.document, baselineHash: current.file.hash, baselineDocument: current.file.document, chartSeriesDrafts: current.chartSeriesDrafts, sourceDraft:{name:current.sourceName,text:current.sourceText}, savedAt: new Date().toISOString() } satisfies Draft : undefined; if (preserved) persistDraftNow(); const next = await api<PresentationFile>(endpoint(presentationId), { timeoutMs: 12_000 }); acceptFile(next); setSourceName(''); setSourceText(''); setRecovery(preserved); setReloadOpen(false); setNotice('已载入磁盘版本。原有编辑可从浏览器草稿下载。'); }); }
  const listPath = paperId ? `/presentations?paper=${encodeURIComponent(paperId)}` : '/presentations';
  const relatedPaperId = document?.paperId || paperId;
  const header = <header className="presentations-heading">
    <div><h1 title={document?.title}>{document?.title || '演示文稿'}</h1></div>
    <div className="presentation-heading-actions">
        <button className="presentation-button" disabled={!!busy} onClick={() => onNavigate(listPath)}><ArrowLeft size={14}/>返回列表</button>
        {relatedPaperId && <button className="presentation-button" disabled={!!busy} onClick={() => onNavigate(`/papers/${encodeURIComponent(relatedPaperId)}/writing`)}>返回论文</button>}
        {document && !recovery && <>
          <span className={`presentation-save-state ${dirty || pendingSource ? 'unsaved' : ''}`}>
            {busy ? <LoaderCircle size={13} className="presentation-spin"/> : dirty || pendingSource ? <i/> : <Check size={13}/>}
            {busy || (dirty ? '有未保存修改' : pendingSource ? '有待接入的文字材料' : '已保存')}
          </span>
          <button className="presentation-button" disabled={disabled || !dirty || !!conflict} onClick={() => void save()}><Save size={14}/>保存 <kbd>⌘S</kbd></button>
        </>}
    </div>
  </header>;
  const messages = <>{error && <div className="presentation-message error" role="alert"><CircleAlert size={15}/><span>{error}</span><button aria-label="关闭错误提示" onClick={() => setError('')}><X size={14}/></button></div>}{notice && <div className="presentation-message" role="status"><CheckCircle2 size={15}/><span>{notice}</span><button aria-label="关闭提示" onClick={() => setNotice('')}><X size={14}/></button></div>}</>;
  const styleStatus = (styleError || !styles.length) && <div className="presentation-retry" role={styleError ? 'alert' : 'status'}>
    <span>{readingStyles ? '正在读取 PPT 模板…' : styleError || '没有可用的 PPT 模板。'}</span>
    {!readingStyles && <button type="button" className="presentation-button small" onClick={retryStyles}><RefreshCw size={13}/>重试模板</button>}
  </div>;
  if (loading || !document) return <section className="presentations-root">{header}{messages}<div className="presentation-loading" role={loading ? 'status' : 'alert'}>{loading ? <><LoaderCircle className="presentation-spin"/>正在读取演示文稿…</> : <><CircleAlert/><span>{readError || '演示内容无法读取。'}</span><button className="presentation-button" onClick={() => setLoadRevision(value => value + 1)}>重试读取</button></>}</div></section>;

  const modelNotice = !pluginMode && (aiReadError || (aiConfig && !availableModels.length)) && <div className="presentation-model-notice"><Settings2 size={17}/><div><strong>{aiReadError ? '暂时无法读取模型配置' : '暂无可用的助手模型'}</strong><p>{aiReadError || '配置模型后可生成大纲、重写单页；手动大纲与文件导出仍可使用。'}</p></div><button className="presentation-button small" onClick={() => window.dispatchEvent(new CustomEvent('echopaper:open-model-settings', { detail: { tab: 'assistant' } }))}>打开模型设置</button><button className="presentation-icon-button" aria-label="重新读取模型配置" onClick={() => void refreshAI()}><RefreshCw size={14}/></button></div>;
  const modelPicker = !pluginMode && <label className="presentation-field"><span>生成模型</span><select value={generationModel?.id || ''} disabled={disabled || !availableModels.length} onChange={event => setChosenModelId(event.target.value)}>
    {!generationModel && <option value="">{availableModels.length ? '请选择模型' : '暂无可用模型'}</option>}
    {availableModels.map(model => <option key={model.id} value={model.id}>{model.label} · {model.providerLabel} · {model.contextWindow.toLocaleString()} tokens</option>)}
  </select></label>;
  const outlineActions = <div>{modelPicker}<button className="presentation-button" disabled={!canStartJob} onClick={() => requestOutline(true)}>手动建立大纲</button>{pluginMode?<button className="presentation-button primary" disabled={disabled || !document.sources.length} onClick={() => handOffPresentation('outline')}><Layers3 size={14}/>交给宿主生成大纲</button>:<button className="presentation-button primary" disabled={!canStartJob || !modelReady || !document.sources.length} onClick={() => requestOutline(false)}><Layers3 size={14}/>{document.slides.length ? '重新生成大纲' : '生成大纲'}</button>}</div>;
  const failedOutline = job?.kind === 'outline' && ['failed', 'interrupted'].includes(job.status);
  const sourcePanel = <section className="presentation-materials"><div className="presentation-stage-intro"><h2>添加汇报材料</h2><p>{pluginMode?'可以直接手动建立大纲，稍后补充材料。':'添加材料后可生成大纲。也可以直接手动建立大纲，稍后补充材料。'}</p></div><fieldset disabled={disabled} className="presentation-form-fieldset"><div className="presentation-materials-grid"><div className="presentation-source-composer"><div className="presentation-panel-title"><FileText size={17}/><h3>粘贴汇报材料</h3></div><label className="presentation-field"><span>材料名称 <small>选填</small></span><input maxLength={500} value={sourceName} placeholder="研究摘要、实验记录或汇报提纲" onChange={event => setSourceName(event.target.value)}/></label><label className="presentation-field"><span>材料正文</span><textarea rows={10} placeholder="粘贴研究问题、方法、已验证结果与待讨论内容…" value={sourceText} onChange={event => setSourceText(event.target.value)}/></label><div className="presentation-source-actions"><button className="presentation-button primary" disabled={!sourceText.trim() || !!conflict} onClick={() => void addSource({ text: sourceText, ...(sourceName.trim() ? { name: sourceName.trim() } : {}) })}><Plus size={14}/>接入文字</button><button className="presentation-button" disabled={!!conflict} onClick={() => uploadRef.current?.click()}><Upload size={14}/>上传文件</button><input className="presentation-visually-hidden" type="file" multiple ref={uploadRef} aria-label="上传 PDF、文字或图片材料" accept={sourceExtensions.join(',')} onChange={event => void uploadFiles(event.target.files)}/></div><p className="presentation-help">可上传 PDF、文字、数据表和 PNG / JPEG / WebP。每个文件最多 50 MB。扫描件可先在资料库完成阅读解析，再从资料库接入。</p><div className="presentation-source-other"><button disabled={!!conflict} onClick={() => setResourceSearchOpen(true)}><FolderSearch size={15}/>从资料库接入<ArrowRight size={13}/></button>{relatedPaperId && <button disabled={!!conflict} onClick={() => void addSource({ paperId: relatedPaperId })}><FileText size={15}/>从关联论文接入<ArrowRight size={13}/></button>}</div></div><div className="presentation-attached-sources"><div className="presentation-panel-title"><Layers3 size={17}/><h3>已接入材料</h3><span>{document.sources.length}</span></div>{!document.sources.length ? <div className="presentation-source-empty"><FileText size={26}/><p>尚未添加材料</p></div> : <ul>{document.sources.map(source => <li key={source.id}><span className="presentation-source-icon">{source.kind === 'image' ? <Image size={16}/> : <FileText size={16}/>}</span><div><strong>{source.name}</strong><small>{source.kind === 'paper' ? '论文主稿' : source.kind === 'resource' ? '资料库文件' : source.kind === 'pdf' ? 'PDF 文档' : source.kind === 'image' ? '图片' : '文字'}{source.textOrigin && ` · ${sourceTextLabels[source.textOrigin]}`}{source.textPages !== undefined && source.totalPages !== undefined && ` · ${source.textPages}/${source.totalPages} 页有正文`}{source.page ? ` · 第 ${source.page} 页` : ''}{source.text ? ` · ${source.text.length.toLocaleString()} 字符` : ''}</small>{source.text && <p>{source.text.slice(0, 180)}</p>}</div><button className="presentation-icon-button" aria-label={`移除材料 ${source.name}`} title="从演示移除材料；已被引用的材料需先移除引用" onClick={() => setRemoveSourceId(source.id)}><X size={14}/></button></li>)}</ul>}</div></div><div className="presentation-metadata-row"><label className="presentation-field"><span>汇报标题</span><input value={document.title} onChange={event => updateDocument(next => { next.title = event.target.value; })}/></label><label className="presentation-field"><span>预计时长（分钟）</span><input type="number" min={1} max={180} value={document.durationMinutes} onChange={event => updateDocument(next => { next.durationMinutes = Math.max(1, Math.min(180, Number(event.target.value) || 1)); })}/></label><label className="presentation-field"><span>目标页数</span><input type="number" min={1} max={60} value={document.targetSlides} onChange={event => updateDocument(next => { next.targetSlides = Math.max(1, Math.min(60, Number(event.target.value) || 1)); })}/></label></div></fieldset>{document.sources.length > 0 && modelNotice}<div className="presentation-stage-footer"><button className="presentation-button" disabled={!!busy} onClick={() => switchStage('style')}>样式与语言<ArrowRight size={14}/></button>{outlineActions}</div></section>;
  const stylePanel = <section className="presentation-style-stage"><div className="presentation-stage-intro"><h2>设置 PPT 模板与语言</h2></div><fieldset disabled={disabled} className="presentation-form-fieldset"><div className="presentation-style-grid">{styles.map(item => <button key={`${item.id}@${item.version}`} className={`presentation-style-card ${document.styleId === item.id && document.styleVersion === item.version ? 'selected' : ''}`} aria-pressed={document.styleId === item.id && document.styleVersion === item.version} onClick={() => updateDocument(next => { next.styleId = item.id; next.styleVersion = item.version; })}><div className="presentation-style-sample">{item.previewUrl ? <img src={item.previewUrl} alt={`${item.name} 样式预览`}/> : <div className="presentation-style-placeholder"><span>研究背景　　研究内容　　研究结果　　未来计划</span><strong>以清晰的逻辑<br/>呈现研究进展</strong><i/></div>}{document.styleId === item.id && document.styleVersion === item.version && <span className="presentation-style-selected"><Check size={13}/>已选择</span>}</div><h3>{item.name}<small>v{item.version}</small></h3><p>{item.description}</p><div className="presentation-style-fonts"><span>中文：{item.chineseFont}</span><span>英文：{item.englishFont}</span></div></button>)}</div>{styleStatus}<div className="presentation-language-grid"><LanguageSelect label="幻灯片语言" value={document.language} onChange={value => updateDocument(next => { next.language = value; })}/><LanguageSelect label="讲稿语言" value={document.notesLanguage} onChange={value => updateDocument(next => { next.notesLanguage = value; })}/><label className="presentation-field"><span>汇报人 <small>选填</small></span><input value={document.presenter} placeholder="留空不会生成姓名" onChange={event => updateDocument(next => { next.presenter = event.target.value; })}/></label><label className="presentation-field"><span>指导教师 <small>选填</small></span><input value={document.advisor} placeholder="选填" onChange={event => updateDocument(next => { next.advisor = event.target.value; })}/></label></div><label className="presentation-checkbox"><input type="checkbox" checked={document.preserveExamples} onChange={event => updateDocument(next => { next.preserveExamples = event.target.checked; })}/><span>案例保持英文原文，不自动翻译<small>英文案例块保留完整原文，支持逐字编辑。</small></span></label></fieldset>{modelNotice}{!document.sources.length && <p className="presentation-help">{pluginMode?'可以直接编辑手动大纲，也可添加材料后交给宿主生成大纲。':'添加材料后可使用 AI 生成大纲。手动大纲可直接编辑。'}</p>}<div className="presentation-stage-footer"><button className="presentation-button" disabled={!!busy} onClick={() => switchStage('materials')}><ArrowLeft size={14}/>返回材料</button>{outlineActions}</div></section>;

  const outlineToRecover = recoverableOutline(job, file, dirty);
  const outlineChecks = jobs.find(item => item.kind === 'outline' && item.status === 'succeeded')?.checks
    ?.filter(check => check.status !== 'passed' && check.code !== 'author_review') || [];
  const displayChecks = stage === 'outline' && job?.kind !== 'export' ? outlineChecks : job?.checks || [];
  const hasPage = (page?: number): page is number => !!page && !!document.slides[page - 1];
  const pageToFix = job?.checks?.find(check => check.status === 'failed' && hasPage(check.slide))?.slide;

  function openSlidePage(page: number) {
    const slide = document?.slides[page - 1];
    if (!slide) return;
    setSelectedSlide(slide.id);
    if (stage === 'materials' || stage === 'style') setStage('edit');
    requestAnimationFrame(() => detailRoot.current?.querySelector('.presentation-editor')?.scrollIntoView({ block: 'start' }));
  }

  return <section className="presentations-root presentation-detail" ref={detailRoot}>{header}{messages}
    <nav className="presentation-stage-nav" aria-label="演示制作步骤">{([{ id: 'materials', title: '整理材料' }, { id: 'style', title: '样式与语言' }, { id: 'outline', title: '确认大纲' }, { id: 'edit', title: '编辑与导出' }] as { id: Stage; title: string }[]).map(item => <button key={item.id} className={stage === item.id ? 'active' : ''} aria-current={stage === item.id ? 'step' : undefined} disabled={!!busy || !!recovery || ((item.id === 'outline' || item.id === 'edit') && !document.slides.length)} onClick={() => switchStage(item.id)}>{item.title}</button>)}</nav>
    {recovery && <div className="presentation-recovery" role="status"><FileText size={17}/><div><strong>有未保存的本地草稿</strong><p>{prettyDate(recovery.savedAt)}{recovery.baselineHash !== file?.hash ? ' · 磁盘版本已变化，恢复后需比较双方内容。' : ' · 请先恢复草稿或选择使用已保存的版本。'}</p></div><button className="presentation-button small" disabled={disabled} onClick={() => { if (recovery.baselineHash !== file?.hash && file) { setConflict(file); setFile({ document: recovery.baselineDocument || file.document, hash: recovery.baselineHash }); } setDocument(clone(recovery.document)); setChartSeriesDrafts(recovery.chartSeriesDrafts || {}); setSourceName(recovery.sourceDraft?.name||''); setSourceText(recovery.sourceDraft?.text||''); setSelectedSlide(recovery.document.slides[0]?.id || ''); setStage(recovery.sourceDraft?.text.trim()||recovery.sourceDraft?.name.trim()?'materials':recovery.document.slides.length?'edit':'materials'); setRecovery(undefined); }}>恢复草稿</button><button className="presentation-button small" onClick={() => downloadText(`${document.title}-本地草稿.json`, JSON.stringify(recovery, null, 2))}><Download size={13}/>下载</button><button className="presentation-button small" onClick={() => setDiscardDraft(true)}>使用已保存版本</button></div>}
    {discardDraft && recovery && <Dialog title="放弃本地草稿？" onClose={() => setDiscardDraft(false)}>
      <p>这会移除 {prettyDate(recovery.savedAt)} 的未保存草稿。可先下载备份。</p>
      <footer>
        <button className="presentation-button" onClick={() => setDiscardDraft(false)}>取消</button>
        <button className="presentation-button" onClick={() => downloadText(`${document.title}-本地草稿.json`, JSON.stringify(recovery, null, 2))}>下载备份</button>
        <button className="presentation-button danger" onClick={() => {
          try { localStorage.removeItem(draftKey(document.id)); }
          catch { setDiscardDraft(false); notifyError('无法移除草稿，请先下载备份。'); return; }
          setDiscardDraft(false); setRecovery(undefined);
        }}>放弃草稿</button>
      </footer>
    </Dialog>}
    {conflict && <div className="presentation-conflict" role="alert"><CircleAlert size={18}/><div><strong>检测到外部修改；本地编辑已保留</strong><p>本地基线 {file?.hash.slice(0, 10)} · 磁盘版本 {conflict.hash.slice(0, 10)}。先比较双方内容，再载入磁盘版本并手动整合。</p></div><button className="presentation-button small" onClick={() => setCompareOpen(true)}>比较内容</button><button className="presentation-button small" onClick={backupDraft}><Download size={13}/>下载本地备份</button><button className="presentation-button small" disabled={disabled} onClick={() => setReloadOpen(true)}>载入磁盘版本</button></div>}
    {readingJobs && <div className="presentation-retry presentation-list-retry" role="status"><LoaderCircle size={14} className="presentation-spin"/>正在读取任务记录…</div>}
    {jobReadError && <div className="presentation-retry presentation-list-retry" role="alert"><span>任务记录读取失败。{jobReadError}</span><button className="presentation-button small" disabled={!!busy} onClick={() => void refreshJobs()}><RefreshCw size={13}/>重试任务记录</button></div>}
    {job && (jobActive || ['failed', 'interrupted', 'cancelled'].includes(job.status) || pollStopped) && <div className={`presentation-job-bar ${job.status}`} role="status">
      {jobActive ? <LoaderCircle size={17} className={pollStopped ? '' : 'presentation-spin'}/> : <CircleAlert size={17}/>}
      <div><strong>{statusLabels[job.status]} · {job.kind === 'outline' ? '大纲生成' : job.kind === 'slide' ? '单页重写' : 'PPTX 生成'}{job.model && ` · ${job.model.label}`}</strong>
        <p>{pollStopped ? '自动查询已暂停。可手动刷新状态。' : job.error || job.phase}</p>
      </div>
      {!recovery && pageToFix && <button className="presentation-button small" onClick={() => openSlidePage(pageToFix)}>查看第 {pageToFix} 页</button>}
      {outlineToRecover && <button className="presentation-button small" disabled={!canStartJob} onClick={() => void startJob('outline', false, outlineToRecover.id)}>恢复上次大纲</button>}
      {failedOutline && !outlineToRecover && !document.slides.length && <button className="presentation-button small" disabled={!canStartJob} onClick={() => requestOutline(true)}>改用手动大纲</button>}
      {failedOutline && (stage === 'outline' || stage === 'edit') && <button className="presentation-button small" disabled={!canStartJob} onClick={() => requestOutline(true)}>手动建立大纲</button>}
      {jobActive && <>
        <button className="presentation-button small" disabled={!!busy} onClick={() => void refreshJobs()}><RefreshCw size={13}/>刷新状态</button>
        <button className="presentation-button small" disabled={!!busy} onClick={() => void cancelJob()}>取消任务</button>
      </>}
    </div>}
    <div className="presentation-stage-body" inert={!!recovery}>{stage === 'materials' ? sourcePanel : stage === 'style' ? stylePanel : <>
      {stage === 'outline' ? <div className="presentation-review-banner">
        <div><h2>审阅大纲</h2><p>检查每页的结论、材料和讲稿，可以直接编辑。</p></div>
        <label className="presentation-checkbox"><input type="checkbox" checked={reviewed} disabled={disabled} onChange={event => setReviewed(event.target.checked)}/><span>我已检查当前大纲</span></label>
        <button className="presentation-button primary" disabled={!canStartJob || !reviewed || !document.slides.length} onClick={() => void startJob('export')}><Presentation size={14}/>确认大纲并生成 PPTX</button>
      </div> : <div className="presentation-editor-toolbar">
        <div><span className="presentation-editor-count">{document.slides.length} 页</span><span className={`presentation-preview-state ${exportCurrent ? 'current' : ''}`}>{dirty ? '有待保存的修改' : exportCurrent ? 'PPTX 已生成' : '可审阅并生成 PPTX'}</span></div>
        <div>
          <button className={`presentation-button ${exportCurrent ? '' : 'primary'}`} disabled={!!busy || !document.slides.length} onClick={() => { setReviewed(false); switchStage('outline'); }}><Presentation size={14}/>审阅并导出</button>
          {exportCurrent && successfulExport?.downloadUrl && <a className="presentation-button primary" href={successfulExport.downloadUrl} download><Download size={14}/>下载 PPTX</a>}
        </div>
      </div>}
      {displayChecks.length > 0 && <details className="presentation-checks" open={stage === 'outline' && displayChecks.some(check => check.status !== 'passed')}>
        <summary>检查记录（{displayChecks.length} 项）</summary>
        <ul>{displayChecks.map((check, index) => <li key={`${check.code}-${index}`} className={check.status}>
          <span>{check.status === 'passed' ? <CheckCircle2 size={14}/> : <CircleAlert size={14}/>}</span>
          <strong>{check.status === 'passed' ? '通过' : check.status === 'warning' ? '待检查' : check.status === 'not_run' ? '待执行' : '失败'}</strong>
          <p>{hasPage(check.slide) ? <button className="presentation-check-page" onClick={() => openSlidePage(check.slide!)}>第 {check.slide} 页</button> : check.slide ? `原第 ${check.slide} 页（当前稿无此页） · ` : null}{check.message}</p>
        </li>)}</ul>
      </details>}
      {stage === 'outline' && document.slides.length > 0 && <details className="presentation-readable-outline" open={showReadableOutline} onToggle={event => setShowReadableOutline(event.currentTarget.open)}>
        <summary>查看完整大纲</summary>
        {showReadableOutline && <><button className="presentation-button small" onClick={() => downloadText(`${document.title}-可读大纲.md`, readablePresentationOutline(document))}><Download size={13}/>下载可读大纲</button>
        <pre>{readablePresentationOutline(document)}</pre></>}
      </details>}
      <div className="presentation-editor"><aside className="presentation-outline"><header><strong>页面大纲</strong><button className="presentation-icon-button" disabled={disabled} aria-label="添加幻灯片" onClick={addSlide}><Plus size={16}/></button></header><ol>{document.slides.map((slide, index) => <li key={slide.id} className={activeSlide?.id === slide.id ? 'active' : ''}><button className="presentation-outline-select" aria-current={activeSlide?.id === slide.id ? 'true' : undefined} onClick={() => setSelectedSlide(slide.id)}><span className="presentation-outline-number">{String(index + 1).padStart(2, '0')}</span><span><small>{slide.section} · {layouts[slide.layout]}</small><strong>{slide.title || slide.titleEn || '未命名页面'}</strong></span></button><div className="presentation-outline-actions"><button aria-label={`上移第 ${index + 1} 页`} disabled={disabled || index === 0} onClick={() => moveSlide(index, index - 1)}><ArrowUp size={13}/></button><button aria-label={`下移第 ${index + 1} 页`} disabled={disabled || index === document.slides.length - 1} onClick={() => moveSlide(index, index + 1)}><ArrowDown size={13}/></button><button aria-label={`删除第 ${index + 1} 页`} disabled={disabled} onClick={() => setDeleteSlideId(slide.id)}><Trash2 size={12}/></button></div></li>)}</ol></aside>
      <main className="presentation-preview-workspace">{activeSlide ? <><div className="presentation-preview-caption"><span>第 {slideIndex + 1} 页 / 共 {document.slides.length} 页</span><span>{dirty ? '结构化内容预览' : exportCurrent && successfulExport?.previewUrls?.[slideIndex] ? '生成预览' : '模板内容预览'} · {layouts[activeSlide.layout]}</span></div><PresentationPreview document={document} slide={activeSlide} index={slideIndex} style={style} previewUrl={exportCurrent ? successfulExport?.previewUrls?.[slideIndex] : undefined} savedPreviewUrl={!dirty && file ? `${endpoint(document.id)}/slides/${encodeURIComponent(activeSlide.id)}/preview.svg?expectedHash=${encodeURIComponent(file.hash)}` : undefined}/><p className="presentation-preview-disclaimer">模板内容预览用于检查结构与文字；PowerPoint / WPS 的字体和换行需在打开导出文件后确认。</p><div className="presentation-preview-summary"><p>{activeSlide.keyMessage || '在编辑区填写本页想让听众记住的一句话。'}</p>{activeSlide.sourceIds.length > 0 && <small>材料依据：{activeSlide.sourceIds.map(id => document.sources.find(source => source.id === id)?.name || id).join('、')}</small>}</div><div className="presentation-slide-navigation"><button className="presentation-button small" disabled={slideIndex === 0} onClick={() => setSelectedSlide(document.slides[slideIndex - 1].id)}><ArrowLeft size={13}/>上一页</button><span>{String(slideIndex + 1).padStart(2, '0')}</span><button className="presentation-button small" disabled={slideIndex === document.slides.length - 1} onClick={() => setSelectedSlide(document.slides[slideIndex + 1].id)}>下一页<ArrowRight size={13}/></button></div></> : <div className="presentation-no-slides"><Presentation size={30}/><h3>从一页开始</h3><p>添加页面后，在编辑区填写标题、内容与讲稿。</p><button className="presentation-button primary" disabled={disabled} onClick={addSlide}><Plus size={14}/>添加第一页</button></div>}</main>
      <aside className="presentation-inspector"><nav aria-label="当前页面编辑器"><button className={inspector === 'content' ? 'active' : ''} onClick={() => setInspector('content')}>页面内容</button><button className={inspector === 'notes' ? 'active' : ''} onClick={() => setInspector('notes')}>讲稿备注</button><button className={inspector === 'sources' ? 'active' : ''} onClick={() => setInspector('sources')}>材料依据</button></nav>{activeSlide ? <fieldset className="presentation-form-fieldset presentation-inspector-fields" disabled={disabled}>{inspector === 'notes' ? <><div className="presentation-inspector-intro"><h3>第 {slideIndex + 1} 页讲稿</h3><p>每页保留四项备注，导出到 PowerPoint 演讲者备注。</p></div><Suspense fallback={<p role="status">正在打开讲稿编辑器…</p>}>{Object.entries(noteLabels).map(([key, label]) => <label className="presentation-field" key={key}><span>{label}</span><ResearchTextEditor key={`${activeSlide.id}:${key}`} aria-label={label} disabled={disabled} rows={key === 'speech' ? 7 : 3} value={activeSlide.notes[key as keyof typeof noteLabels]} onChange={value => updateSlide({ notes: { ...activeSlide.notes, [key]: value } })}/></label>)}</Suspense></> : inspector === 'sources' ? <><div className="presentation-inspector-intro"><h3>本页材料依据</h3><p>选中来源，方便检查页面内容的证据。</p></div>{document.sources.length ? document.sources.map(source => <label className="presentation-checkbox presentation-source-check" key={source.id}><input type="checkbox" checked={activeSlide.sourceIds.includes(source.id)} onChange={event => updateSlide({ sourceIds: event.target.checked ? [...activeSlide.sourceIds, source.id] : activeSlide.sourceIds.filter(id => id !== source.id) })}/><span>{source.name}<small>{source.text.slice(0, 110) || source.kind}</small></span></label>) : <p className="presentation-help">尚未接入材料。返回“整理材料”补充来源。</p>}<button className="presentation-button small" onClick={() => switchStage('materials')}>管理全部材料</button></> : <><div className="presentation-inspector-pair"><label className="presentation-field"><span>所属章节</span><select value={activeSlide.section} onChange={event => updateSlide({ section: event.target.value as PresentationSection })}>{sections.map(section => <option key={section}>{section}</option>)}</select></label><label className="presentation-field"><span>版式</span><select value={activeSlide.layout} onChange={event => updateSlide({ layout: event.target.value as PresentationLayout })}>{Object.entries(layouts).filter(([key]) => !style || style.layouts.includes(key as PresentationLayout)).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label></div><label className="presentation-field"><span>中文标题 / 主标题</span><textarea rows={2} value={activeSlide.title} onChange={event => updateSlide({ title: event.target.value })}/></label><label className="presentation-field"><span>英文标题</span><textarea rows={2} className="presentation-english-input" value={activeSlide.titleEn} onChange={event => updateSlide({ titleEn: event.target.value })}/></label><label className="presentation-field"><span>本页核心信息</span><textarea rows={3} value={activeSlide.keyMessage} placeholder="听众应记住的一句话" onChange={event => updateSlide({ keyMessage: event.target.value })}/></label><div className="presentation-block-editor-list">{activeSlide.blocks.map((block, index) => <section className="presentation-block-editor" key={block.id}><header><strong>内容块 {index + 1}</strong><div><button className="presentation-icon-button" aria-label={`上移内容块 ${index + 1}`} disabled={disabled || index === 0} onClick={() => { const blocks = [...activeSlide.blocks]; [blocks[index - 1], blocks[index]] = [blocks[index], blocks[index - 1]]; updateSlide({ blocks }); }}><ArrowUp size={12}/></button><button className="presentation-icon-button" aria-label={`下移内容块 ${index + 1}`} disabled={disabled || index === activeSlide.blocks.length - 1} onClick={() => { const blocks = [...activeSlide.blocks]; [blocks[index + 1], blocks[index]] = [blocks[index], blocks[index + 1]]; updateSlide({ blocks }); }}><ArrowDown size={12}/></button><button className="presentation-icon-button" aria-label={`删除内容块 ${index + 1}`} onClick={() => updateSlide({ blocks: activeSlide.blocks.filter(item => item.id !== block.id) })}><Trash2 size={12}/></button></div></header><label className="presentation-field"><span>内容类型</span><select value={block.type} onChange={event => updateBlock(block.id, { type: event.target.value as PresentationBlock['type'], ...(event.target.value === 'case' ? { verbatim: true } : {}) })}><option value="text">文字</option><option value="table">数据表格</option><option value="steps">方法流程</option><option value="image">图片</option><option value="case">英文案例（保留原文）</option><option value="chart">数据图表</option></select></label><label className="presentation-field"><span>内容块标题 <small>选填</small></span><input value={block.title || ''} onChange={event => updateBlock(block.id, { title: event.target.value })}/></label>{document.language !== 'zh' && <label className="presentation-field"><span>内容块英文标题 <small>选填</small></span><input className="presentation-english-input" value={block.titleEn || ''} onChange={event => updateBlock(block.id, { titleEn: event.target.value })}/></label>}
        {block.type === 'table' ? <><label className="presentation-field"><span>表头 <small>用 Tab 或 | 分隔列</small></span><input value={(block.headers || []).join(' | ')} onChange={event => updateBlock(block.id, { headers: event.target.value.split(/\t|\s*\|\s*/) })}/></label><label className="presentation-field"><span>表格内容 <small>每行一条，用 Tab 或 | 分隔列</small></span><textarea rows={6} value={(block.rows || []).map(row => row.join(' | ')).join('\n')} onChange={event => updateBlock(block.id, { rows: event.target.value.split('\n').map(row => row.split(/\t|\s*\|\s*/)) })}/></label></>
          : block.type === 'steps' ? <label className="presentation-field"><span>流程步骤 <small>每行：步骤标题 | 步骤说明</small></span><textarea rows={6} value={(block.steps || []).map(step => `${step.title}${step.text !== undefined ? ` | ${step.text}` : ''}`).join('\n')} onChange={event => updateBlock(block.id, { steps: event.target.value.split('\n').map(line => { const [title, ...text] = line.split(/\s*\|\s*/); return { title, text: text.join(' | ') }; }) })}/></label>
          : block.type === 'image' ? <><label className="presentation-field"><span>图片素材</span><select value={block.assetId || ''} onChange={event => updateBlock(block.id, { assetId: event.target.value || undefined })}><option value="">选择已导入的图片</option>{document.sources.filter(source => /\.(?:png|jpe?g|webp)$/i.test(source.assetId || '')).map(source => <option key={source.id} value={source.assetId}>{source.name}</option>)}</select></label><p className="presentation-help">在“整理材料”上传图片后即可在这里关联。</p></>
          : block.type === 'chart' ? <><label className="presentation-field"><span>横轴标签 <small>用 | 分隔</small></span><input value={(block.labels || []).join(' | ')} onChange={event => updateBlock(block.id, { labels: event.target.value.split(/\t|\s*\|\s*/) })}/></label><label className="presentation-field"><span>数据系列 <small>每行：系列名 | 数值 | 数值</small></span><textarea rows={5} value={chartSeriesDrafts[seriesKey(activeSlide.id, block.id)] ?? formatSeries(block)} onChange={event => { const raw = event.target.value; setChartSeriesDrafts(current => ({ ...current, [seriesKey(activeSlide.id, block.id)]: raw })); setReviewed(false); setNotice(''); const parsed = parseSeries(raw, block.labels?.length || 0); if (!parsed.error) updateBlock(block.id, { series: parsed.series }); }}/>{chartSeriesDrafts[seriesKey(activeSlide.id, block.id)] !== undefined && parseSeries(chartSeriesDrafts[seriesKey(activeSlide.id, block.id)], block.labels?.length || 0).error && <small className="presentation-field-error" role="alert">{parseSeries(chartSeriesDrafts[seriesKey(activeSlide.id, block.id)], block.labels?.length || 0).error}预览保留最近有效数值。</small>}</label></>
          : <><label className="presentation-field"><span>{block.type === 'case' ? '英文案例原文' : '正文 / 主内容'}</span><textarea rows={6} className={block.type === 'case' ? 'presentation-english-input' : ''} value={block.text || ''} onChange={event => updateBlock(block.id, { text: event.target.value })}/></label>{block.type !== 'case' && document.language !== 'zh' && <label className="presentation-field"><span>英文正文</span><textarea rows={5} className="presentation-english-input" value={block.textEn || ''} onChange={event => updateBlock(block.id, { textEn: event.target.value })}/></label>}{block.type === 'case' && <p className="presentation-help">此块按原文展示。中英双语模式也不会自动替换案例内容。</p>}</>}
        <label className="presentation-field"><span>图注 / 内容说明 <small>选填</small></span><textarea rows={2} value={block.caption || ''} onChange={event => updateBlock(block.id, { caption: event.target.value })}/></label>{document.sources.length > 0 && <details className="presentation-block-source-links"><summary>内容依据 · {block.sourceIds?.length || 0} 份材料</summary>{document.sources.map(source => <label className="presentation-checkbox" key={source.id}><input type="checkbox" checked={!!block.sourceIds?.includes(source.id)} onChange={event => updateBlock(block.id, { sourceIds: event.target.checked ? [...(block.sourceIds || []), source.id] : (block.sourceIds || []).filter(id => id !== source.id) })}/><span>{source.name}</span></label>)}</details>}</section>)}</div><button className="presentation-add-block" onClick={() => updateSlide({ blocks: [...activeSlide.blocks, newBlock()] })}><Plus size={14}/>添加内容块</button><div className="presentation-regenerate"><h4><Layers3 size={14}/>按要求重写当前页</h4><label className="presentation-field"><span>修改要求</span><textarea rows={3} maxLength={10000} placeholder="例如：减少文字，保留关键实验条件与结果" value={regenerateInstruction} onChange={event => setRegenerateInstruction(event.target.value)}/></label>{pluginMode?<button className="presentation-button small" disabled={disabled || !regenerateInstruction.trim()} onClick={() => handOffPresentation('slide')}><Layers3 size={13}/>交给宿主重写本页</button>:<>{modelPicker}{modelNotice}<button className="presentation-button small" disabled={!canStartJob || !modelReady || !regenerateInstruction.trim()} onClick={() => void startJob('slide')}><Layers3 size={13}/>保存并重写本页</button></>}</div></>}</fieldset> : <p className="presentation-help">选择或添加一个页面开始编辑。</p>}</aside></div>
      <section className="presentation-export-panel"><div><Download size={19}/><div>
        <h3>{successfulExport ? '最近生成的演示文件' : '尚未生成 PPTX'}</h3>
        <p>{successfulExport ? `${prettyDate(successfulExport.finishedAt || successfulExport.createdAt)} · ${exportCurrent ? '与当前内容一致' : '已有内容修改，可重新导出'}` : '在“确认大纲”中生成可编辑的 PowerPoint 文件。'}</p>
      </div></div><div>
        {successfulExport?.downloadUrl && !exportCurrent && <a className="presentation-button" href={successfulExport.downloadUrl} download><Download size={14}/>下载上次 PPTX</a>}
        <button className="presentation-button small" onClick={backupDraft}>下载内容备份</button>
        <button className="presentation-icon-button" disabled={!!busy || readingJobs} aria-label="刷新生成记录" onClick={() => void refreshJobs()}><RefreshCw size={14}/></button>
      </div></section>
    </>}</div>
    {resourceSearchOpen && <Dialog title="从资料库接入材料" error={error} busy={!!busy} onClose={() => setResourceSearchOpen(false)}><label className="presentation-field"><span>搜索名称、路径或内容</span><input data-initial-focus value={resourceQuery} placeholder="输入论文或材料名称" onChange={event => setResourceQuery(event.target.value)}/></label>{resourceError && <p className="presentation-error-text" role="alert">{resourceError}</p>}<div className="presentation-resource-results">{resourceLoading ? <p><LoaderCircle size={16} className="presentation-spin"/>正在搜索…</p> : resources.length ? resources.map(resource => <button key={resource.id} disabled={!!busy} onClick={() => void addSource({ resourceId: resource.id })}><FileText size={17}/><span><strong>{resource.name}</strong><small>{resource.path}</small>{resource.searchMatch ? <SearchExcerpt match={resource.searchMatch}/> : resource.snippet && <p>{resource.snippet}</p>}</span><Plus size={15}/></button>) : <p>未找到可用材料。可输入更具体的文件名，或直接上传。</p>}</div></Dialog>}
    {replaceOutline && <Dialog title="替换当前大纲" error={error} busy={!!busy} onClose={() => setReplaceOutline(undefined)}>
      <p>{replaceOutline === 'manual' ? '这会用手动编辑模板替换当前页面。' : '生成成功后会替换当前全部页面。'}如需保留当前编辑，可先下载备份。</p>
      <footer><button className="presentation-button" disabled={!!busy} onClick={backupDraft}>下载内容备份</button><button className="presentation-button" disabled={!!busy} onClick={() => setReplaceOutline(undefined)}>取消</button><button className="presentation-button primary" disabled={!canStartJob} onClick={() => void startJob('outline', replaceOutline === 'manual')}>开始替换</button></footer>
    </Dialog>}
    {compareOpen && conflict && <Dialog title="比较本地与磁盘内容" onClose={() => setCompareOpen(false)}><p className="presentation-help">当前编辑不会被替换。先下载本地备份，再载入磁盘版本并手动合并需要保留的内容。</p><div className="presentation-compare"><label className="presentation-field"><span>本地编辑 · 基线 {file?.hash.slice(0, 10)}</span><textarea readOnly rows={18} value={JSON.stringify(document, null, 2)}/></label><label className="presentation-field"><span>磁盘版本 · {conflict.hash.slice(0, 10)}</span><textarea readOnly rows={18} value={JSON.stringify(conflict.document, null, 2)}/></label></div><footer><button className="presentation-button" onClick={backupDraft}><Download size={14}/>下载本地内容</button><button className="presentation-button primary" onClick={() => setCompareOpen(false)}>继续编辑</button></footer></Dialog>}
    {reloadOpen && <Dialog title="载入最新磁盘版本" error={error} busy={!!busy} onClose={() => setReloadOpen(false)}><p>当前本地编辑会保留为浏览器草稿。建议同时下载内容备份，以便载入后手动整合。</p><footer><button className="presentation-button" onClick={backupDraft}><Download size={14}/>先下载本地备份</button><button className="presentation-button primary" disabled={!!busy} onClick={() => void reloadDisk()}>载入磁盘版本</button></footer></Dialog>}
    {leaveOpen && <Dialog title="当前演示有未保存修改" error={error} busy={!!busy} onClose={() => resolveLeave(false)}><p>{pendingSource?'尚有未接入的文字材料，可以继续编辑并接入，或随演示保留为本地草稿。':'可以保存到项目后离开，或将当前内容保留为本地草稿。'}</p><footer><button className="presentation-button" disabled={!!busy} onClick={() => resolveLeave(false)}>继续编辑</button><button className="presentation-button" disabled={!!busy} onClick={() => { persistDraftNow(); resolveLeave(true); }}>保留草稿并离开</button><button className="presentation-button primary" disabled={disabled || !!conflict} onClick={() => void run('正在保存', async () => { if (await saveDocument()) { if(pendingSource)persistDraftNow();resolveLeave(true); } })}><Save size={14}/>{pendingSource?'保存演示并保留材料草稿':'保存并离开'}</button></footer></Dialog>}
    {removeSourceId && <Dialog title="移除演示材料" error={error} busy={!!busy} onClose={() => { if (!busy) setRemoveSourceId(''); }}><p>从当前演示移除“{document.sources.find(source => source.id === removeSourceId)?.name}”？原始文件保留；若仍被页面、内容块或图片引用，请先移除相应引用。</p><footer><button className="presentation-button" disabled={!!busy} onClick={() => setRemoveSourceId('')}>取消</button><button className="presentation-button danger" disabled={disabled} onClick={() => void removeSource()}><Trash2 size={14}/>移除材料</button></footer></Dialog>}
    {deleteSlideId && <Dialog title="删除幻灯片" onClose={() => setDeleteSlideId('')}><p>删除“{document.slides.find(slide => slide.id === deleteSlideId)?.title || '未命名页面'}”？此修改会在保存后写入项目。</p><footer><button className="presentation-button" onClick={() => setDeleteSlideId('')}>取消</button><button className="presentation-button danger" onClick={removeSlide}><Trash2 size={14}/>删除页面</button></footer></Dialog>}
  </section>;
}
