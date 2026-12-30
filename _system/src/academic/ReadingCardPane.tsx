import { workspaceSession as sessionStorage } from '../workspaceScope';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Eye, FileEdit, Image, LoaderCircle, RefreshCw, Sparkles } from 'lucide-react';
import type { ReadingCardResponse, ReadingStatus } from '../../shared/literature-types';
import type { Resource } from '../../shared/workspace-types';
import { api, downloadText, json } from '../api';
import AiMarkdown from '../components/StyledMarkdown';
import ResearchTextEditor from './ResearchTextEditor';
import PaperMetadataPanel from './PaperMetadataPanel';

import './reading-card-pane.css';

const sections = [
  { id: 'notes', label: '随记', heading: '## 作者与 Agent 批注' },
  { id: 'quick-read', label: '粗读', heading: '## 粗读速记（Quick Read）' },
  { id: 'deep-read', label: '精读', heading: '## 深读拆解（Deep Read）' },
] as const;
type Section = typeof sections[number]['id'] | 'full';

// Only expose section editing for intact cards. Leave nonstandard files editable verbatim.
function splitCard(text: string) {
  const spans = new Map<Section, { start: number; end: number; prefix: string }>();
  const header = /^---\r?\n(?:[^\n]*\n)*?---\r?\n\s*<!-- echopaper:sync:start -->/.exec(text);
  const syncEnd = '<!-- echopaper:sync:end -->';
  let cursor = text.indexOf(syncEnd);
  if (!header || cursor < header[0].length || text.lastIndexOf(syncEnd) !== cursor ||
      text.split('<!-- echopaper:sync:start -->').length !== 2 || text.split('<!-- echopaper:persist:').length !== 7) return null;
  cursor += syncEnd.length;
  for (const { id, heading } of [sections[1], sections[2], sections[0]]) {
    const open = `<!-- echopaper:persist:${id}:start -->`, close = `<!-- echopaper:persist:${id}:end -->`;
    const offset = text.indexOf(open, cursor);
    if (offset < 0 || text.slice(cursor, offset).trim()) return null;
    let start = offset + open.length;
    let end = text.indexOf(close, start);
    if (end < 0) return null;
    if (text[start] === '\n') start++;
    if (end > start && text[end - 1] === '\n') end--;
    const block = text.slice(start, end);
    const standard = block === heading || block.startsWith(heading + '\n\n');
    if (standard) start += heading.length + (block === heading ? 0 : 2);
    spans.set(id, { start, end, prefix: block === heading ? '\n\n' : '' });
    cursor = text.indexOf(close, end) + close.length;
  }
  return spans;
}

const STATUS_LABELS: Record<ReadingStatus, string> = {
  unread: '未读',
  skimming: '粗读',
  deep_read: '精读',
  cited: '已引用',
};

function stripHeroFigureFromPreview(markdown: string, hideHero: boolean): string {
  let out = markdown.replace(/^---[\s\S]*?---\s*/, '');
  if (hideHero) {
    out = out.replace(/### 核心方法图（p\.\d+）\n\n!\[[^\]]*\]\([^)]*\/hero-figure\)\n\n\*[^\n]*\*\n*/g, '');
  }
  return out;
}

export default function ReadingCardPane({
  resource,
  hideMetadataHeader = false,
  onJumpToPage,
  onResourceUpdated,
  registerGuard,
}: {
  registerGuard?: (guard: (() => Promise<boolean>) | undefined) => void;
  resource: Resource;
  hideMetadataHeader?: boolean;
  onJumpToPage?: (page: number) => void;
  onResourceUpdated?: (next: Resource) => void;
}) {
  const [card, setCard] = useState<ReadingCardResponse>();
  const [draft, setDraft] = useState('');
  const [section, setSection] = useState<Section>('notes');
  const inFlight = useRef<Promise<boolean> | undefined>(undefined);
  const [conflict, setConflict] = useState<ReadingCardResponse>();
  const [reviewRequired, setReviewRequired] = useState(false);
  const [draftWarning, setDraftWarning] = useState(false);
  const url = `/api/workspace/resources/${encodeURIComponent(resource.id)}/card`;
  const key = `echopaper:card-draft:${resource.id}`;
  const [mode, setMode] = useState<'preview' | 'edit'>('edit');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [enriching, setEnriching] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [currentResource, setCurrentResource] = useState<Resource>(resource);
  const [heroBroken, setHeroBroken] = useState(false);

  useEffect(() => {
    setCurrentResource(prev => (prev.id !== resource.id || resource.revision > prev.revision ? resource : prev));
  }, [resource]);

  async function loadCard(signal?: AbortSignal) {
    setLoading(true);
    setError('');
    try {
      const data = await api<ReadingCardResponse>(url + '?template=deep', { signal, timeoutMs: 20000 });
      if (signal?.aborted) return;
      let value = data.markdown;
      setReviewRequired(false);
      setConflict(undefined);
      try {
        const cached = JSON.parse(sessionStorage.getItem(key) || 'null');
        if (typeof cached?.text === 'string' && cached.text !== value) {
          value = cached.text;
          if (cached.hash !== data.hash) setConflict(data);
          setReviewRequired(true);
        }
      } catch { setDraftWarning(true); }
      setCard(data);
      setDraft(value);
      setSection(value === data.markdown && splitCard(value) ? 'notes' : 'full');
      setHeroBroken(false);
    } catch (e: any) {
      if (!signal?.aborted) setError(e.message || '文献卡加载失败。');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    setCard(undefined);
    setDraft('');
    setNotice('');
    void loadCard(controller.signal);
    return () => controller.abort();
  }, [resource.id]);

  const dirty = card?.resourceId === resource.id && draft !== card.markdown;
  const spans = useMemo(() => splitCard(draft), [draft]);
  const span = spans?.get(section);
  const content = span ? draft.slice(span.start, span.end) : draft;
  const locked = busy || enriching || loading;

  useLayoutEffect(() => {
    if (!card || card.resourceId !== resource.id) return;
    try {
      if (dirty) sessionStorage.setItem(key, JSON.stringify({ hash: conflict ? 'conflict' : card.hash, text: draft }));
      else sessionStorage.removeItem(key);
      setDraftWarning(false);
    } catch { setDraftWarning(true); }
  }, [key, dirty, draft, card, conflict, resource.id]);

  async function write(sync: boolean): Promise<boolean> {
    if (!card || locked || conflict || card.resourceId !== resource.id) return false;
    if (sync && (dirty || !spans || !card.exists || !window.confirm(
      '更新文献卡中的书目信息、摘要、方法图和提取的事实？这些区域的手动编辑会被替换。随记、粗读和精读将保留。'
    ))) return false;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const saved = await api<ReadingCardResponse>(sync ? url + '/sync' : url, {
        ...(sync ? json('POST', { expectedHash: card.hash }) : json('PUT', { markdown: draft, expectedHash: card.hash })),
        timeoutMs: 30000,
      });
      setReviewRequired(false);
      setCard(saved);
      setDraft(saved.markdown);
      try { sessionStorage.removeItem(key); } catch { setDraftWarning(true); }
      setNotice(sync ? '已更新文献信息' : '已保存');
      return true;
    } catch (e: any) {
      if (e.status === 409) {
        try {
          const latest = await api<ReadingCardResponse>(url, { timeoutMs: 15000 });
          setConflict(latest);
          setSection('full');
          setMode('edit');
        } catch { setError('无法读取最新文献卡。请保留当前窗口，稍后重试。'); }
      } else setError(e.message || '文献卡保存失败。');
      return false;
    } finally {
      setBusy(false);
    }
  }

  function saveCard(sync = false) {
    if (inFlight.current) return inFlight.current;
    const task = write(sync).finally(() => { inFlight.current = undefined; });
    inFlight.current = task;
    return task;
  }

  useLayoutEffect(() => {
    registerGuard?.(async () => inFlight.current ?? (!dirty || (!conflict && !reviewRequired && saveCard())));
    return () => registerGuard?.(undefined);
  }, [registerGuard, dirty, draft, card, conflict, locked, reviewRequired]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  async function enrichMetadata() {
    if (dirty) {
      setError('当前卡片有未保存的编辑，请先保存后再执行联网补全。');
      return;
    }
    setEnriching(true);
    setError('');
    setNotice('');
    try {
      const res = await api<{ resource: Resource; matched: boolean }>(
        `/api/workspace/resources/${encodeURIComponent(resource.id)}/enrich`,
        json('POST', { expectedRevision: currentResource.revision }),
      );
      setCurrentResource(res.resource);
      onResourceUpdated?.(res.resource);
      setNotice(res.matched ? `已从权威源补全书目（引用键：${res.resource.bib?.citekey || '已生成'}）` : '未联网匹配到外部记录，已保留本地识别信息');
      await loadCard();
    } catch (e: any) {
      setError(e.message || '元数据补全失败。');
    } finally {
      setEnriching(false);
    }
  }

  async function updateReadingStatus(nextStatus: ReadingStatus) {
    setError('');
    try {
      const updated = await api<Resource>(
        `/api/workspace/resources/${encodeURIComponent(resource.id)}`,
        json('PATCH', { expectedRevision: currentResource.revision, bib: { readingStatus: nextStatus } }),
      );
      setCurrentResource(updated);
      onResourceUpdated?.(updated);
      setCard(prev => prev ? { ...prev, bib: updated.bib } : prev);
    } catch (e: any) {
      setError(e.message || '更新阅读状态失败。');
    }
  }

  const bib = card?.bib ?? currentResource.bib;
  const hero = card?.heroFigure ?? currentResource.heroFigure;
  const showHeroBox = Boolean(!hideMetadataHeader && hero?.hasImage && !heroBroken);

  if (loading && !card) {
    return <div className="reader-hint"><LoaderCircle size={18} className="spin" /><p>正在加载文献卡…</p></div>;
  }

  if (!card) return <div className="reader-alert inline" role="alert">{error} <button type="button" onClick={() => void loadCard()}>重试</button></div>;

  return <div className="reader-card-pane card-notebook" onKeyDownCapture={event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      event.stopPropagation();
      if (dirty && !locked && !conflict) void saveCard();
    }
  }}>
    <div className="reader-card-meta">
      {!hideMetadataHeader && <>
        <div className="reader-card-meta-row">
          {bib?.citekey && <code className="reader-card-key" title="锁定引用键">{bib.citekey}</code>}
          {bib?.venue && <span className={`reader-card-chip ${bib.venueStatus === 'preprint' ? 'is-preprint' : ''}`}>{bib.venue}{bib.year ? ` ${bib.year}` : ''}</span>}
          {typeof bib?.citationCount === 'number' && <span className="reader-card-chip">被引 {bib.citationCount}</span>}
          {bib?.retracted && <span className="reader-card-chip is-danger"><AlertTriangle size={11} />已撤稿</span>}
          <select
            className="reader-card-status"
            aria-label="阅读进度"
            value={bib?.readingStatus || 'unread'}
            onChange={e => void updateReadingStatus(e.target.value as ReadingStatus)}
          >
            {(Object.entries(STATUS_LABELS) as Array<[ReadingStatus, string]>).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </div>
        {bib?.authors?.length ? <p className="reader-card-sub">{bib.authors.slice(0, 5).join(', ')}{bib.authors.length > 5 ? ' 等' : ''}</p> : null}
        {bib?.affiliations?.length ? <p className="reader-card-sub muted">{bib.affiliations.slice(0, 3).join(' · ')}</p> : null}
      </>}
      <div className="reader-card-actions">
        {!hideMetadataHeader && (
          <button type="button" className="reader-card-btn" disabled={enriching || busy} onClick={() => void enrichMetadata()}>
            {enriching ? <LoaderCircle size={12} className="spin" /> : <Sparkles size={12} />}
            <span>联网补全</span>
          </button>
        )}
        <div className="card-notebook-sections" role="group" aria-label="阅读笔记分区">
          {spans && sections.map(item => <button key={item.id} type="button" aria-pressed={section === item.id}
            onClick={() => { setSection(item.id); setMode('edit'); }}>{item.label}</button>)}
          <button type="button" aria-pressed={!span} onClick={() => { setSection('full'); setMode('preview'); }}>完整卡片</button>
        </div>
        <span className="card-notebook-state" role="status">{busy ? '处理中…' : conflict ? '等待比较' : dirty ? reviewRequired ? '请核对草稿并手动保存' : registerGuard ? '有改动，离开时保存' : '未保存' : notice || (card.exists ? '已保存' : '尚未创建')}</span>
        <button type="button" className="reader-card-btn" onClick={() => setMode(m => m === 'preview' ? 'edit' : 'preview')}>
          {mode === 'preview' ? <><FileEdit size={13} />{span ? '编辑' : '编辑源码'}</> : <><Eye size={13} />预览</>}
        </button>
        <button type="button" className="reader-card-btn primary" disabled={locked || !!conflict || (!dirty && card.exists)} onClick={() => void saveCard()}>
          <Check size={13} />保存
        </button>
      </div>
    </div>

    {error && <div className="reader-alert inline" role="alert">{error}</div>}
    {dirty && reviewRequired && !conflict && <p className="card-notebook-help" role="status">已保留草稿。请核对内容并保存，或放弃修改后离开。</p>}
    {dirty && draftWarning && <p role="alert">本窗口无法缓存草稿，请在关闭前保存或下载。</p>}
    {conflict && <div className="card-notebook-conflict" role="alert">
      <strong>磁盘版本已变化，草稿尚未写入。</strong>
      <p>请展开磁盘内容，复制要保留的部分到下方草稿，再确认比较结果。</p>
      <details><summary>查看磁盘内容</summary><pre>{conflict.exists ? conflict.markdown : '磁盘上的文献卡已删除。'}</pre></details>
      <div className="reader-card-actions">
        <button type="button" className="reader-card-btn" onClick={() => {
          setCard(conflict); setReviewRequired(true); setConflict(undefined); setNotice('已比较，等待保存'); setMode('edit');
        }}>已比较，保留当前草稿</button>
        <button type="button" className="reader-card-btn" onClick={() => {
          if (!window.confirm('放弃当前草稿并载入磁盘内容？此操作无法撤销。')) return;
          setCard(conflict); setReviewRequired(false); setDraft(conflict.markdown); setConflict(undefined); setNotice('');
        }}>放弃草稿并重新载入</button>
      </div>
    </div>}
    {!hideMetadataHeader && (
      <details className="paper-meta-details">
        <summary>展开完整文献元数据与 BibTeX</summary>
        <PaperMetadataPanel
          compact
          resource={currentResource}
          onUpdated={next => {
            setCurrentResource(next);
            onResourceUpdated?.(next);
            setCard(prev => prev ? { ...prev, bib: next.bib } : prev);
          }}
          onError={setError}
        />
      </details>
    )}

    {showHeroBox && hero && (
      <figure className="reader-card-hero">
        <div className="reader-card-hero-head">
          <span><Image size={12} /> 核心方法图 · p.{hero.page}</span>
          {onJumpToPage && <button type="button" className="reader-page-chip" onClick={() => onJumpToPage(hero.page)}>跳至第 {hero.page} 页</button>}
        </div>
        <img
          src={`/api/workspace/resources/${encodeURIComponent(resource.id)}/hero-figure`}
          alt={hero.caption}
          onError={() => setHeroBroken(true)}
        />
        <figcaption>{hero.caption}</figcaption>
      </figure>
    )}

    {!span && <div className="card-notebook-help">
      <span>{!spans ? '卡片含自定义结构，已暂停自动区域更新。仍可编辑和保存完整 Markdown。' :
        '更新会替换书目、摘要、方法图和提取的事实。随记、粗读和精读会保留。'}</span>
      {spans && card.exists && <button type="button" className="reader-card-btn" disabled={locked || dirty || !!conflict}
        title={dirty ? '请先保存笔记' : '从资料库更新卡片中的文献信息'} onClick={() => void saveCard(true)}>
        <RefreshCw size={13} />更新文献信息
      </button>}
    </div>}
    <div className="reader-card-body">
      {mode === 'edit' ? (
        <ResearchTextEditor
          key={span ? section : 'full'}
          aria-label={span ? sections.find(item => item.id === section)!.label + '笔记' : '完整文献卡 Markdown'}
          value={content}
          disabled={locked}
          maxLength={500000 - draft.length + content.length - (span?.prefix.length || 0)}
          placeholder="记下这篇文献对你的启发、疑问，或需要核实的证据…"
          onChange={value => {
            setDraft(span ? draft.slice(0, span.start) + (value ? span.prefix : '') + value + draft.slice(span.end) : value);
            setNotice('');
          }}
        />
      ) : (
        <div className="reader-card-preview">
          <AiMarkdown text={span ? content || '这里还没有笔记。' : stripHeroFigureFromPreview(draft, showHeroBox)} />
        </div>
      )}
    </div>
    {dirty && <div className="card-notebook-recovery">
      <button type="button" onClick={() => downloadText('阅读笔记.md', draft)}>下载草稿</button>
      {!conflict && <button type="button" disabled={locked} onClick={() => {
        if (!window.confirm('放弃本次所有未保存的笔记修改？')) return;
        setDraft(card.markdown); setReviewRequired(false); setNotice(''); setError('');
      }}>放弃修改</button>}
    </div>}
  </div>;
}
