import {moveTabFocus} from './tabFocus';
import {publication,PublicationBadge} from './PublicationBadge';
import { lazy, Suspense, useEffect, useLayoutEffect, useState, useRef, useCallback, type ReactNode } from 'react';
import {
  AlertTriangle,
  BookOpenText,
  Check,
  Copy,
  FileText,
  FolderCog,
  Image,
  LoaderCircle,
  Maximize2,
  NotebookPen,
  Sparkles,
  X,
} from 'lucide-react';
import type { HeroFigureMeta, ReadingStatus } from '../../shared/literature-types';
import type { Resource } from '../../shared/workspace-types';
import { paperTitle } from '../../shared/resource-order';
import { api, json } from '../api';
import PaperMetadataPanel from './PaperMetadataPanel';
import CardFigure from './CardFigure';

const STATUS_LABELS: Record<ReadingStatus, string> = {
  unread: '未读',
  skimming: '粗读',
  deep_read: '精读',
  cited: '已引用',
};

const ReadingCardPane = lazy(() => import('./ReadingCardPane'));

export type PaperCardTab = 'overview' | 'notes' | 'file';

export default function PaperCardModal({
  resource,
  initialTab = 'overview',
  inReader = false,
  fileTabContent,
  onClose: requestClose,
  registerGuard,
  onOpenReader,
  onJumpToPage,
  onUpdated,
  onError,
}: {
  resource: Resource;
  initialTab?: PaperCardTab;
  inReader?: boolean;
  fileTabContent?: ReactNode;
  onClose: () => void | Promise<boolean | Resource>;
  registerGuard?: (guard: (() => Promise<boolean>) | undefined) => void;
  onOpenReader?: (resource: Resource, page?: number) => void;
  onJumpToPage?: (page: number) => void;
  onUpdated?: (next: Resource) => void;
  onError?: (msg: string) => void;
}) {
  const noteGuard=useRef<(()=>Promise<boolean>)|undefined>(undefined);
  const metaGuard=useRef<(()=>boolean)|undefined>(undefined);
  const registerNoteGuard=useCallback((guard:(()=>Promise<boolean>)|undefined)=>{noteGuard.current=guard;},[]);
  const registerMetaGuard=useCallback((guard:(()=>boolean)|undefined)=>{metaGuard.current=guard;},[]);
  const closing=useRef(false);
  const panel=useRef<HTMLElement>(null);
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement;
    panel.current?.focus({preventScroll:true});
    return()=>{if(previous?.isConnected)previous.focus({preventScroll:true});};
  },[]);
  // External navigation checks the same child editors without recursively closing the card.
  async function checkEditors() {
    if (noteGuard.current && !await noteGuard.current()) { setTab('notes'); return false; }
    if (metaGuard.current && !metaGuard.current()) { setTab('overview'); return false; }
    return true;
  }
  async function leave(close: boolean): Promise<Resource | false> {
    if (closing.current || enriching || changing) return false;
    closing.current = true;
    const node = panel.current;
    if (node) node.inert = true;
    try {
      if (!await checkEditors()) return false;
      if (!close) return current;
      const result = await requestClose();
      if (result === false) { if (fileTabContent) setTab('file'); return false; }
      return typeof result === 'object' && result.revision >= current.revision ? result : current;
    } finally {
      if (node) node.inert = false;
      closing.current = false;
    }
  }
  useLayoutEffect(() => {
    registerGuard?.(async () => !!await leave(false));
    return () => registerGuard?.(undefined);
  });
  const onClose = () => leave(true);
  async function readAt(page?: number) {
    const saved = await onClose();
    if (!saved) return;
    if (page && onJumpToPage) onJumpToPage(page);
    else onOpenReader?.(saved, page);
  }
  const [changing,setChanging]=useState(false);
  const [current, setCurrent] = useState<Resource>(resource);
  const [tab, setTab] = useState<PaperCardTab>(initialTab);
  const [notesOpened, setNotesOpened] = useState(initialTab === 'notes');
  const [enriching, setEnriching] = useState(false);
  const [copied, setCopied] = useState(false);
  const [figures, setFigures] = useState<HeroFigureMeta[]>(() => (resource.heroFigure?.hasImage ? [resource.heroFigure] : []));
  const body = useRef<HTMLDivElement>(null);
  const tabScroll = useRef({overview:0,notes:0,file:0});
  const strip = useRef<HTMLDivElement>(null);
  const lightbox = useRef<HTMLDivElement>(null);
  const [figIndex, setFigIndex] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [localError, setLocalError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    setCurrent(prev => (prev.id !== resource.id || resource.revision >= prev.revision ? resource : prev));
    if (resource.heroFigure?.hasImage) {
      setFigures(prev => (prev.length ? prev : [resource.heroFigure!]));
    }
  }, [resource]);

  useEffect(() => {
    let active = true;
    setFigIndex(0);
    setLightboxOpen(false);
    setFigures(resource.heroFigure?.hasImage ? [resource.heroFigure] : []);
    void Promise.all([
      api<Resource>(`/api/workspace/resources/${encodeURIComponent(resource.id)}`).catch(() => undefined),
      api<{ figures: HeroFigureMeta[] }>(`/api/workspace/resources/${encodeURIComponent(resource.id)}/hero-figure?list=1`).catch(() => undefined),
    ]).then(([fresh, figRes]) => {
      if (!active) return;
      if (fresh) setCurrent(prev=>fresh.revision>=prev.revision?fresh:prev);
      if (figRes?.figures?.length) {
        setFigures(figRes.figures);
      } else if (fresh?.heroFigure?.hasImage) {
        setFigures([fresh.heroFigure]);
      }
    });
    return () => { active = false; };
  }, [resource.id]);

  const step = useCallback((delta:number) => {
    if (figures.length > 1) setFigIndex(i => (i + delta + figures.length) % figures.length);
  },[figures.length]);
  const onStep = figures.length > 1 ? step : undefined;

  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = tabScroll.current[tab];
  }, [tab]);
  useLayoutEffect(() => {
    const row = strip.current;
    const active = row?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!row || !active || tab !== 'overview') return;
    // Only pan the filmstrip. scrollIntoView would also move the surrounding dialog.
    const cell = active.getBoundingClientRect(), frame = row.getBoundingClientRect();
    if (cell.left < frame.left) row.scrollLeft += cell.left - frame.left - 2;
    else if (cell.right > frame.right) row.scrollLeft += cell.right - frame.right + 2;
  }, [tab,figIndex,figures.length]);
  useLayoutEffect(() => {
    if (!lightboxOpen) return;
    const previous = document.activeElement as HTMLElement;
    lightbox.current?.querySelector('button')?.focus({preventScroll:true});
    return () => { if (previous?.isConnected) previous.focus({preventScroll:true}); };
  },[lightboxOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (lightboxOpen && onStep && !e.defaultPrevented && !e.isComposing && !e.altKey && !e.metaKey && !e.ctrlKey &&
          (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        e.stopPropagation();
        onStep(e.key === 'ArrowLeft' ? -1 : 1);
        return;
      }
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && e.keyCode!==229) {
        if (document.querySelector('.academic-dialog-backdrop')) return;
        e.preventDefault();
        e.stopPropagation();
        if (lightboxOpen) { setLightboxOpen(false); return; }
        onClose();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onClose, lightboxOpen, onStep]);

  const bib = current.bib;
  const activeFigure = figures[figIndex] || (current.heroFigure?.hasImage ? current.heroFigure : undefined);
  const showHero = !!activeFigure?.hasImage;
  const heroSrc = activeFigure
    ? `/api/workspace/resources/${encodeURIComponent(current.id)}/hero-figure?layoutId=${encodeURIComponent(activeFigure.layoutId)}`
    : '';
  const venue=publication(current);

  async function enrichNow() {
    setEnriching(true); setLocalError(''); setNotice('');
    try {
      const res = await api<{ resource: Resource; matched: boolean }>(
        `/api/workspace/resources/${encodeURIComponent(current.id)}/enrich`,
        json('POST', { expectedRevision: current.revision }),
      );
      setCurrent(res.resource);
      onUpdated?.(res.resource);
      setNotice(res.matched ? `已从权威源补全（引用键：${res.resource.bib?.citekey || '已生成'}）` : '未在外部库匹配到，已保留本地识别信息');
    } catch (e: any) {
      const msg = e.message || '元数据补全失败。';
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setEnriching(false);
    }
  }

  async function changeStatus(readingStatus: ReadingStatus) {
    setChanging(true);setLocalError('');
    try {
      const updated = await api<Resource>(
        `/api/workspace/resources/${encodeURIComponent(current.id)}`,
        json('PATCH', { expectedRevision: current.revision, bib: { readingStatus } }),
      );
      setCurrent(updated);
      onUpdated?.(updated);
    } catch (e: any) {
      setLocalError(e.message || '更新阅读状态失败。');
    } finally {setChanging(false);}
  }

  async function copyBib() {
    if (!bib?.bibtex) return;
    try {
      await navigator.clipboard.writeText(bib.bibtex);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setLocalError('无法访问剪贴板，请在下方 BibTeX 框中手动复制。');
    }
  }

  return (
    <div
      className="paper-card-backdrop"
      onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <section ref={panel} inert={lightboxOpen} tabIndex={-1} className="paper-card-modal ep-card" onKeyDown={e=>{
        if(e.key!=='Tab')return;
        const nodes=[...e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]),select,input,textarea,a[href],summary,[tabindex="0"]')].filter(n=>n.getClientRects().length&&!n.matches(':disabled'));
        if(e.shiftKey&&(e.target===nodes[0]||e.target===panel.current)){e.preventDefault();nodes.at(-1)?.focus();}
        else if(!e.shiftKey&&e.target===nodes.at(-1)){e.preventDefault();nodes[0]?.focus();}
      }} role="dialog" aria-modal="true" aria-label={`文献卡 · ${paperTitle(current)}`}>
        <header className="paper-card-header">
          <div className="paper-card-heading">
            <div className="paper-card-title-row">
              <h2>{paperTitle(current)}</h2>
            </div>
            {current.titleZh && <p className="paper-card-title-zh">{current.titleZh}</p>}
            <div className="paper-card-badges">
              <PublicationBadge value={venue}/>
              {!!bib?.authors?.length&&<span className="ep-byline" title={bib.authors.join(', ')}>{bib.authors.slice(0,3).join(', ')}{bib.authors.length>3?' 等':''}</span>}
              {typeof bib?.citationCount === 'number' && <span className="paper-card-badge">被引 {bib.citationCount}</span>}
              {bib?.retracted && <span className="paper-card-badge is-danger"><AlertTriangle size={11} />已撤稿</span>}

            </div>
          </div>
          <div className="paper-card-top-actions">
            <select
              className="paper-card-status-select"
              aria-label="阅读状态" disabled={changing||enriching}
              value={bib?.readingStatus || 'unread'}
              onChange={e => void changeStatus(e.target.value as ReadingStatus)}
            >
              {(Object.entries(STATUS_LABELS) as Array<[ReadingStatus, string]>).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
            <button type="button" className="academic-secondary" disabled={enriching||changing} onClick={() => void enrichNow()}>
              {enriching ? <LoaderCircle size={13} className="spin" /> : <Sparkles size={13} />}
              <span>{enriching ? '补全中…' : '联网补全'}</span>
            </button>
            {bib?.bibtex && (
              <button type="button" className="academic-secondary" onClick={() => void copyBib()}>
                {copied ? <Check size={13} /> : <Copy size={13} />}
                <span>{copied ? '已复制' : '复制 BibTeX'}</span>
              </button>
            )}
            {!inReader && onOpenReader && !current.missing && (
              <button type="button" className="academic-primary" onClick={() => { void readAt(); }}>
                <BookOpenText size={13} /><span>阅读全文</span>
              </button>
            )}
          </div>
          <button type="button" className="paper-card-close" aria-label="关闭文献卡" onClick={()=>void onClose()}>
            <X size={18} />
          </button>
        </header>

        <nav className="paper-card-tabs" role="tablist" onKeyDown={moveTabFocus} aria-label="文献卡视图">
          <button type="button" role="tab" tabIndex={tab==='overview'?0:-1} aria-selected={tab === 'overview'} onClick={() => setTab('overview')}>
            <FileText size={14} /><span>文献概览</span>
          </button>
          <button type="button" role="tab" tabIndex={tab==='notes'?0:-1} aria-selected={tab === 'notes'} onClick={() => { setNotesOpened(true); setTab('notes'); }}>
            <NotebookPen size={14} /><span>阅读笔记</span>
          </button>
          {fileTabContent && (
            <button type="button" role="tab" tabIndex={tab==='file'?0:-1} aria-selected={tab === 'file'} onClick={() => setTab('file')}>
              <FolderCog size={14} /><span>文件与课题</span>
            </button>
          )}
        </nav>

        {localError && <div className="paper-card-alert" role="alert">{localError}</div>}
        {notice && <div className="paper-card-notice" role="status">{notice}</div>}

        <div className="paper-card-body" ref={body} onScroll={e=>{tabScroll.current[tab]=e.currentTarget.scrollTop;}}>
          <div hidden={tab!=='overview'}>
            <div className={`paper-card-overview ${showHero ? 'has-hero' : ''}`}>
              {showHero && activeFigure ? (
                <figure className="paper-card-hero-box">
                  <div className="paper-card-hero-head">
                    <span><Image size={13} />{figIndex === 0 ? '文献插图' : `插图 ${figIndex + 1}`} · 第 {activeFigure.page} 页</span>
                    <div className="paper-card-hero-actions">
                      {figures.length > 1 && (
                        <span className="paper-card-fig-pager"><small>{figIndex + 1}/{figures.length}</small></span>
                      )}
                      <button
                        type="button"
                        className="paper-meta-btn"
                        title="放大查看插图"
                        onClick={() => setLightboxOpen(true)}
                      >
                        <Maximize2 size={11} /><span>放大</span>
                      </button>
                      {(onJumpToPage || (!inReader && onOpenReader)) && (
                        <button
                          type="button"
                          className="paper-meta-btn"
                          onClick={() => {
                            void readAt(activeFigure.page);
                          }}
                        >
                          定位 p.{activeFigure.page}
                        </button>
                      )}
                    </div>
                  </div>
                  <CardFigure figure={activeFigure} resource={current} src={heroSrc}
                    onOpen={()=>setLightboxOpen(true)} onStep={onStep}/>
                  {figures.length>1&&<div className="ep-filmstrip" ref={strip} role="group" aria-label="插图预览">
                    {figures.map((figure,i)=><button key={figure.layoutId} aria-label={'查看插图 '+(i+1)} aria-pressed={i===figIndex} onClick={()=>setFigIndex(i)}>
                      <img loading="lazy" alt="" onError={e=>{e.currentTarget.style.visibility='hidden';}} src={'/api/workspace/resources/'+encodeURIComponent(current.id)+'/hero-figure?layoutId='+encodeURIComponent(figure.layoutId)}/>
                      <span>第 {figure.page} 页</span>
                    </button>)}
                  </div>}
                  <figcaption tabIndex={activeFigure.caption ? 0 : undefined} key={heroSrc}>{activeFigure.caption}</figcaption>
                </figure>
              ) : null}
              <div className="paper-card-meta-col">
                <PaperMetadataPanel
                  key={current.id}
                  resource={current}
                  registerGuard={registerMetaGuard}
                  embeddedInCard
                  onUpdated={next => { setCurrent(prev => next.revision >= prev.revision ? next : prev); onUpdated?.(next); }}
                  onError={msg => { setLocalError(msg); onError?.(msg); }}
                />
              </div>
            </div>
          </div>

          <div hidden={tab !== 'notes'} className="paper-card-notes-wrap">
            {notesOpened && <Suspense fallback={<p role="status">正在打开阅读笔记…</p>}>
            <ReadingCardPane
              key={current.id}
              resource={current}
              registerGuard={registerNoteGuard}
              hideMetadataHeader
              onJumpToPage={p => {
                void readAt(p);
              }}
              onResourceUpdated={next => { setCurrent(prev => next.revision >= prev.revision ? next : prev); onUpdated?.(next); }}
            />
            </Suspense>}
          </div>

          {fileTabContent && tab === 'file' && (
            <div className="paper-card-file-wrap">{fileTabContent}</div>
          )}
        </div>
      </section>
      {lightboxOpen && showHero && activeFigure && (
        <div
          className="paper-card-lightbox" ref={lightbox}
          onKeyDown={e=>{
            if(e.key!=='Tab')return;
            const nodes=e.currentTarget.querySelectorAll<HTMLElement>('button,[tabindex="0"]');
            if(e.shiftKey&&e.target===nodes[0]){e.preventDefault();nodes[nodes.length-1]?.focus();}
            else if(!e.shiftKey&&e.target===nodes[nodes.length-1]){e.preventDefault();nodes[0]?.focus();}
          }}
          role="dialog"
          aria-modal="true"
          aria-label="放大查看插图"
          onMouseDown={e => { if (e.target === e.currentTarget) setLightboxOpen(false); }}
        >
          <div className="paper-card-lightbox-inner">
            <header>
              <span>{figIndex === 0 ? '文献插图' : `插图 ${figIndex + 1}`} · 第 {activeFigure.page} 页</span>
              <div>
                {figures.length > 1 && <span className="paper-card-fig-pager">{figIndex+1} / {figures.length}</span>}
                <button type="button" className="paper-card-close" aria-label="关闭放大图" onClick={() => setLightboxOpen(false)}><X size={18} /></button>
              </div>
            </header>
            <CardFigure figure={activeFigure} resource={current} src={heroSrc} onStep={onStep}/>
            <p tabIndex={activeFigure.caption?0:undefined} key={heroSrc}>{activeFigure.caption}</p>
          </div>
        </div>
      )}
    </div>
  );
}
