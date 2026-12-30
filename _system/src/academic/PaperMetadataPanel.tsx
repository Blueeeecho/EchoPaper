import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy, ExternalLink, Languages, LoaderCircle, Pencil, Sparkles } from 'lucide-react';
import type { PaperBibliography, ReadingStatus } from '../../shared/literature-types';
import type { Resource } from '../../shared/workspace-types';
import { api, json } from '../api';
import { loadTranslationAdapters } from '../translationAdapters';

const STATUS_LABELS: Record<ReadingStatus, string> = {
  unread: '未读',
  skimming: '粗读',
  deep_read: '精读',
  cited: '已引用',
};

function editableFields(resource: Resource) {
  const bib = resource.bib;
  return {
    citekey: bib?.citekey || '', venue: bib?.venue || resource.venue || '', year: bib?.year || resource.year || '',
    doi: bib?.doi || '', arxivId: bib?.arxivId || '', authors: bib?.authors?.join(', ') || '',
    affiliations: bib?.affiliations?.join('; ') || '',
  };
}
const fieldLabels = { citekey: '引用键', venue: '会议或期刊', year: '年份', doi: 'DOI', arxivId: 'arXiv ID', authors: '作者', affiliations: '机构' };
const fields = Object.keys(fieldLabels) as Array<keyof typeof fieldLabels>;

export default function PaperMetadataPanel({
  resource,
  onUpdated,
  onError,
  compact = false,
  embeddedInCard = false,
  registerGuard,
}: {
  resource: Resource;
  onUpdated?: (next: Resource) => void;
  onError?: (msg: string) => void;
  compact?: boolean;
  embeddedInCard?: boolean;
  registerGuard?:(guard:(()=>boolean)|undefined)=>void;
}) {
  const [current, setCurrent] = useState<Resource>(resource);
  const [enriching, setEnriching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState('');
  const [localError, setLocalError] = useState('');
  const [abstractLang, setAbstractLang] = useState<'zh' | 'en'>('zh');
  const [translatingAbs, setTranslatingAbs] = useState(false);
  const [streamingAbsZh, setStreamingAbsZh] = useState('');
  const translateAbort = useRef<AbortController | null>(null);

  const [base, setBase] = useState(resource);
  const [draft, setDraft] = useState(() => editableFields(resource));
  const [conflict, setConflict] = useState<Resource>();
  const baseline = editableFields(base);
  const edits = fields.filter(key => draft[key] !== baseline[key]);
  const changed = editing && edits.length > 0;
  const input = (key: keyof typeof draft) => ({
    disabled: saving, value: draft[key],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => setDraft({ ...draft, [key]: event.target.value }),
  });

  useEffect(() => {
    setCurrent(prev => (prev.id !== resource.id || resource.revision >= prev.revision ? resource : prev));
  }, [resource]);

  useEffect(() => {
    translateAbort.current?.abort();
    translateAbort.current = null;
    setTranslatingAbs(false);
    setStreamingAbsZh('');
    setAbstractLang('zh');
    return () => { translateAbort.current?.abort(); };
  }, [resource.id]);

  const bib: PaperBibliography | undefined = current.bib;
  const abstractEn = bib?.abstract || current.abstract || '';
  const abstractZh = bib?.abstractZh || current.abstractZh || streamingAbsZh || '';

  function canDiscard() {
    if (saving) return false;
    if (!changed) return true;
    if (!window.confirm('书目信息尚未保存。放弃这次编辑？')) return false;
    setEditing(false);
    setConflict(undefined);
    return true;
  }
  useLayoutEffect(()=>{
    registerGuard?.(canDiscard);
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=true;};
    if(changed)window.addEventListener('beforeunload',warn);
    return()=>{registerGuard?.(undefined);window.removeEventListener('beforeunload',warn);};
  },[registerGuard,changed,saving]);
  async function translateAbstract() {
    if (!abstractEn || translatingAbs) return;
    translateAbort.current?.abort();
    const controller = new AbortController();
    translateAbort.current = controller;
    setTranslatingAbs(true);
    setLocalError('');
    setNotice('');
    setAbstractLang('zh');
    try {
      const adapters = await loadTranslationAdapters(controller.signal);
      if (!adapters.length) {
        throw new Error('尚未配置可用翻译模型，请在「设置与模型」中启用翻译来源。');
      }
      const result = await adapters[0].translate(
        { resourceId: current.id, text: abstractEn, target: 'zh-CN', source: 'pdf' },
        controller.signal,
        partial => { if (!controller.signal.aborted) setStreamingAbsZh(partial); },
      );
      if (controller.signal.aborted) return;
      const cleaned = result.trim();
      setStreamingAbsZh(cleaned);
      // Persist translated abstract to bib so future opens are instant
      try {
        const updated = await api<Resource>(
          `/api/workspace/resources/${encodeURIComponent(current.id)}`,
          json('PATCH', { expectedRevision: current.revision, bib: { abstractZh: cleaned } }),
        );
        if (controller.signal.aborted) return;
        setCurrent(prev => updated.revision >= prev.revision ? updated : prev);
        onUpdated?.(updated);
      } catch {
        if (!controller.signal.aborted) setLocalError('译文仅在本次查看中可用，未写入书目。');
      }
    } catch (e: any) {
      if (!controller.signal.aborted) {
        const msg = e?.message || '摘要翻译失败。';
        setLocalError(msg);
        onError?.(msg);
      }
    } finally {
      if (translateAbort.current === controller) translateAbort.current = null;
      setTranslatingAbs(false);
    }
  }

  function openEdit() {
    setBase(current);
    setDraft(editableFields(current));
    setConflict(undefined);
    setEditing(true);
    setLocalError('');
    setNotice('');
  }

  function reviewLatest(keep: boolean) {
    if (!conflict) return;
    const merged = editableFields(conflict);
    if (keep) for (const key of edits) merged[key] = draft[key];
    setBase(conflict);
    setDraft(merged);
    setConflict(undefined);
    setLocalError('');
  }

  async function enrich() {
    setEnriching(true); setLocalError(''); setNotice('');
    try {
      const res = await api<{ resource: Resource; matched: boolean }>(
        `/api/workspace/resources/${encodeURIComponent(current.id)}/enrich`,
        json('POST', { expectedRevision: current.revision }),
      );
      setCurrent(res.resource);
      onUpdated?.(res.resource);
      setNotice(res.matched ? `已补全（来源：${res.resource.bib?.verifiedSource || '权威源'}）` : '未在外部库匹配到，已提取本地标识');
    } catch (e: any) {
      const msg = e.message || '元数据补全失败。';
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setEnriching(false);
    }
  }

  async function changeStatus(readingStatus: ReadingStatus) {
    setLocalError('');
    try {
      const updated = await api<Resource>(
        `/api/workspace/resources/${encodeURIComponent(current.id)}`,
        json('PATCH', { expectedRevision: current.revision, bib: { readingStatus } }),
      );
      setCurrent(updated);
      onUpdated?.(updated);
    } catch (e: any) {
      const msg = e.message || '更新阅读状态失败。';
      setLocalError(msg);
      onError?.(msg);
    }
  }

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (saving || conflict || !changed || base.id !== current.id) return;
    setSaving(true); setLocalError(''); setNotice('');
    try {
      const patch = Object.fromEntries(edits.map(key => [
        key, key === 'authors' || key === 'affiliations'
          ? draft[key].split(key === 'authors' ? /[,，;；]/ : /[;；]/).map(s => s.trim()).filter(Boolean)
          : draft[key].trim() || null,
      ]));
      const updated = await api<Resource>(
        `/api/workspace/resources/${encodeURIComponent(base.id)}`,
        json('PATCH', { expectedRevision: base.revision, bib: patch }),
      );
      setCurrent(prev => updated.revision >= prev.revision ? updated : prev);
      onUpdated?.(updated);
      setEditing(false);
      setNotice('书目元数据已保存并刷新 BibTeX');
    } catch (e: any) {
      if (e.status === 409) {
        try {
          const latest = await api<Resource>(`/api/workspace/resources/${encodeURIComponent(base.id)}`);
          setConflict(latest);
          setCurrent(prev => latest.revision >= prev.revision ? latest : prev);
          onUpdated?.(latest);
        } catch { setLocalError('未能读取最新书目。已保留编辑，请稍后重试。'); }
      } else {
        const msg = e.message || '保存元数据失败。';
        setLocalError(msg);
        onError?.(msg);
      }
    } finally {
      setSaving(false);
    }
  }

  async function copyBibtex() {
    if (!bib?.bibtex) return;
    try {
      await navigator.clipboard.writeText(bib.bibtex);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setLocalError('无法访问剪贴板，请手动选中下方 BibTeX 复制。');
    }
  }

  const venueDisplay = [bib?.venue || current.venue, bib?.year || current.year].filter(Boolean).join(' ');

  return <section className={`paper-meta-panel ${compact ? 'is-compact' : ''}`} aria-label="文献元数据">
    {(abstractZh || abstractEn) && (
      <div className="paper-abstract-box">
        <div className="paper-abstract-head">
          <strong>摘要</strong>
          <div className="paper-abstract-controls">
            {!abstractZh && abstractEn && (
              <button
                type="button"
                className="paper-meta-btn"
                disabled={translatingAbs}
                onClick={() => void translateAbstract()}
              >
                {translatingAbs ? <LoaderCircle size={12} className="spin" /> : <Languages size={12} />}
                <span>{translatingAbs ? '翻译中…' : '翻译为中文'}</span>
              </button>
            )}
            <div className="paper-lang-switch" role="group" aria-label="摘要语言">
              <button
                type="button"
                aria-pressed={abstractLang === 'zh'}
                onClick={() => setAbstractLang('zh')}
              >
                中文
              </button>
              <button
                type="button"
                aria-pressed={abstractLang === 'en'}
                disabled={!abstractEn}
                onClick={() => setAbstractLang('en')}
              >
                原文
              </button>
            </div>
          </div>
        </div>
        {abstractLang === 'zh' ? (
          abstractZh ? (
            <p className="paper-abstract-body">{abstractZh}</p>
          ) : (
            <>
              <p className="paper-abstract-hint">暂无中文摘要，显示原文</p>
              <p className="paper-abstract-body is-fallback">{abstractEn}</p>
            </>
          )
        ) : (
          <p className="paper-abstract-body">{abstractEn || abstractZh}</p>
        )}
      </div>
    )}

    {embeddedInCard&&!(abstractEn||abstractZh)&&<p className="ep-abstract-empty">暂无摘要，可阅读全文或尝试联网补全。</p>}
    {embeddedInCard&&!!current.keywords?.length&&<div className="ep-keywords">{current.keywords.slice(0,8).map((term,i)=><span key={i}>{term}</span>)}</div>}
    <header className="paper-meta-head">
      <strong>书目信息</strong>
      <div className="paper-meta-head-actions">
        {!embeddedInCard && (
          <>
            <select
              className="paper-meta-select"
              aria-label="阅读状态"
              value={bib?.readingStatus || 'unread'}
              onChange={e => void changeStatus(e.target.value as ReadingStatus)}
            >
              {(Object.entries(STATUS_LABELS) as Array<[ReadingStatus, string]>).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
            <button type="button" className="paper-meta-btn" disabled={enriching || saving} onClick={() => void enrich()}>
              {enriching ? <LoaderCircle size={12} className="spin" /> : <Sparkles size={12} />}
              <span>{bib?.verifiedAt ? '重新补全' : '联网补全'}</span>
            </button>
          </>
        )}
        <button type="button" className="paper-meta-btn" disabled={saving} onClick={() => editing ? canDiscard()&&setEditing(false) : openEdit()}>
          <Pencil size={12} /><span>{editing ? '取消' : '编辑'}</span>
        </button>
      </div>
    </header>

    {localError && <p className="paper-meta-err" role="alert">{localError}</p>}
    {notice && <p className="paper-meta-notice" role="status">{notice}</p>}

    {editing ? (
      <form className="paper-meta-form" onSubmit={e => void saveEdit(e)}>
        <label>引用键 (citekey)<input {...input('citekey')} placeholder="如 smith2025agent" /></label>
        <div className="paper-meta-grid">
          <label>会议/期刊<input {...input('venue')} placeholder="NeurIPS / ACL / arXiv" /></label>
          <label>年份<input {...input('year')} placeholder="2025" /></label>
        </div>
        <div className="paper-meta-grid">
          <label>DOI<input {...input('doi')} placeholder="10.xxxx/..." /></label>
          <label>arXiv ID<input {...input('arxivId')} placeholder="2401.12345" /></label>
        </div>
        <label>作者（逗号分隔）<input {...input('authors')} placeholder="Alice Smith, Bob Lee" /></label>
        <label>机构（分号分隔）<input {...input('affiliations')} placeholder="MIT; Stanford University" /></label>
        {conflict && <div className="academic-metadata-conflict" role="alert">
          <strong>书目已更新，请与上方编辑内容比较。</strong>
          {fields.filter(key => editableFields(conflict)[key] !== baseline[key]).map(key =>
            <p key={key}>磁盘中的{fieldLabels[key]}为 {editableFields(conflict)[key] || '空'}</p>)}
          <button type="button" className="paper-meta-btn" onClick={() => reviewLatest(false)}>载入磁盘版本</button>
          <button type="button" className="paper-meta-btn" onClick={() => reviewLatest(true)}>已比较，保留我的修改</button>
        </div>}
        <button type="submit" className="academic-primary" disabled={saving || !!conflict || !changed}>
          <Check size={13} />{saving ? '保存中…' : '保存书目元数据'}
        </button>
      </form>
    ) : (
      <dl className="paper-meta-dl">
        <div>
          <dt>引用键</dt>
          <dd>{bib?.citekey ? <code>{bib.citekey}</code> : <span className="muted">未生成</span>}</dd>
        </div>
        <div>
          <dt>出处</dt>
          <dd>
            {venueDisplay || <span className="muted">未识别</span>}
            {bib?.venueStatus === 'preprint' && <span className="paper-meta-tag">预印本</span>}
            {bib?.retracted && <span className="paper-meta-tag is-danger"><AlertTriangle size={11} />已撤稿</span>}
            {typeof bib?.citationCount === 'number' && <span className="paper-meta-tag">被引 {bib.citationCount}</span>}
          </dd>
        </div>
        <div>
          <dt>作者</dt>
          <dd>{bib?.authors?.length ? bib.authors.join(', ') : <span className="muted">未补全</span>}</dd>
        </div>
        <div>
          <dt>机构</dt>
          <dd>{bib?.affiliations?.length ? bib.affiliations.join(' · ') : <span className="muted">未补全</span>}</dd>
        </div>
        {(bib?.doi || bib?.arxivId || bib?.url) && (
          <div>
            <dt>标识与链接</dt>
            <dd className="paper-meta-links">
              {bib?.doi && <a href={`https://doi.org/${bib.doi}`} target="_blank" rel="noreferrer">DOI: {bib.doi} <ExternalLink size={11} /></a>}
              {bib?.arxivId && <a href={`https://arxiv.org/abs/${bib.arxivId}`} target="_blank" rel="noreferrer">arXiv:{bib.arxivId} <ExternalLink size={11} /></a>}
              {!bib?.doi && !bib?.arxivId && bib?.url && <a href={bib.url} target="_blank" rel="noreferrer">来源页 <ExternalLink size={11} /></a>}
            </dd>
          </div>
        )}
        <div>
          <dt>核验来源</dt>
          <dd>
            {bib?.verifiedSource
              ? `${bib.verifiedSource}${bib.verifiedAt ? ` · ${bib.verifiedAt.slice(0, 10)}` : ''}`
              : <span className="muted">本地解析</span>}
          </dd>
        </div>
      </dl>
    )}

    {bib?.bibtex && (
      <details className="paper-meta-details" open={!compact&&!embeddedInCard}>
        <summary>
          <span>BibTeX 条目</span>
          <button type="button" className="paper-meta-copy" onClick={e => { e.preventDefault(); void copyBibtex(); }}>
            {copied ? <><Check size={11} />已复制</> : <><Copy size={11} />复制</>}
          </button>
        </summary>
        <pre>{bib.bibtex}</pre>
      </details>
    )}
  </section>;
}
