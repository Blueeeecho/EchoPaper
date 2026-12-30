import { useCallback, useRef, useState } from 'react';
import { CheckCircle2, LoaderCircle, Sparkles, Square } from 'lucide-react';
import type { Resource } from '../../shared/workspace-types';
import { paperTitle } from '../../shared/resource-order';
import { api, json } from '../api';

export interface BatchEnrichState {
  running: boolean;
  total: number;
  done: number;
  matched: number;
  failed: number;
  currentTitle: string;
  stopped: boolean;
  completedNotice: string;
}

export function useBatchEnrich(
  papers: readonly Resource[],
  options: {
    onPaperUpdated?: (resource: Resource) => void;
    onFinished?: () => Promise<void> | void;
    onError?: (msg: string) => void;
  } = {},
) {
  const [state, setState] = useState<BatchEnrichState>({
    running: false,
    total: 0,
    done: 0,
    matched: 0,
    failed: 0,
    currentTitle: '',
    stopped: false,
    completedNotice: '',
  });
  const abortRef = useRef<AbortController | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const start = useCallback(async (force = false) => {
    if (abortRef.current) return;
    const targets = papers.filter(
      p => p.kind === 'file' && !p.missing && /\.pdf$/i.test(p.name) && (force || !p.bib?.verifiedAt),
    );
    if (!targets.length) {
      setState({
        running: false,
        total: 0,
        done: 0,
        matched: 0,
        failed: 0,
        currentTitle: '',
        stopped: false,
        completedNotice: `当前列表 ${papers.length} 篇 PDF 均已完成书目元数据补全。`,
      });
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    let done = 0;
    let matched = 0;
    let failed = 0;
    let cursor = 0;
    const total = targets.length;

    setState({
      running: true,
      total,
      done: 0,
      matched: 0,
      failed: 0,
      currentTitle: paperTitle(targets[0]),
      stopped: false,
      completedNotice: '',
    });

    const worker = async () => {
      while (!controller.signal.aborted) {
        const idx = cursor++;
        if (idx >= targets.length) break;
        const target = targets[idx];
        const title = paperTitle(target);
        setState(prev => ({ ...prev, currentTitle: title }));
        try {
          const res = await api<{ resource: Resource; matched: boolean }>(
            `/api/workspace/resources/${encodeURIComponent(target.id)}/enrich`,
            { ...json('POST', { expectedRevision: target.revision }), signal: controller.signal, timeoutMs: 45000 },
          );
          if (res.matched) matched++;
          optionsRef.current.onPaperUpdated?.(res.resource);
        } catch {
          if (controller.signal.aborted) break;
          failed++;
        }
        done++;
        setState(prev => ({ ...prev, done, matched, failed }));
      }
    };

    try {
      const concurrency = Math.min(2, total);
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      const stopped = controller.signal.aborted;
      setState({
        running: false,
        total,
        done,
        matched,
        failed,
        currentTitle: '',
        stopped,
        completedNotice: stopped
          ? `已手动停止补全：已完成 ${done}/${total} 篇（成功匹配 ${matched} 篇${failed ? `，失败 ${failed} 篇` : ''}）。`
          : `元数据补全完成：共处理 ${done} 篇，权威源匹配 ${matched} 篇${failed ? `，失败 ${failed} 篇` : ''}。`,
      });
      await optionsRef.current.onFinished?.();
    } catch (err: any) {
      optionsRef.current.onError?.(err?.message || '批量补全元数据失败。');
    } finally {
      abortRef.current = null;
    }
  }, [papers]);

  const dismiss = useCallback(() => {
    setState(prev => ({ ...prev, completedNotice: '' }));
  }, []);

  return { state, start, stop, dismiss };
}

export function BatchEnrichButton({
  enrich,
  disabled,
}: {
  enrich: ReturnType<typeof useBatchEnrich>;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={`academic-secondary topic-processing-entry ${enrich.state.running ? 'is-enabled' : ''}`}
      disabled={disabled || enrich.state.running}
      title="按 DOI / arXiv / 标题从 OpenAlex、Crossref、DBLP 逐篇补全作者、机构、会议与锁定引用键"
      onClick={() => void enrich.start(false)}
    >
      {enrich.state.running ? <LoaderCircle size={13} className="spin" /> : <Sparkles size={13} />}
      <span>{enrich.state.running ? `补全中 ${enrich.state.done}/${enrich.state.total}` : '补全元数据'}</span>
    </button>
  );
}

export function BatchEnrichProgress({
  enrich,
}: {
  enrich: ReturnType<typeof useBatchEnrich>;
}) {
  const { state, stop, dismiss } = enrich;
  if (!state.running && !state.completedNotice) return null;
  const pct = state.total > 0 ? Math.min(100, Math.round((state.done / state.total) * 100)) : 0;

  if (state.running) {
    return (
      <div className="enrich-progress-bar" role="status" aria-live="polite">
        <div className="enrich-progress-top">
          <span className="enrich-progress-title">
            <LoaderCircle size={13} className="spin" />
            <strong>正在补全文献元数据</strong>
            <span>{state.done} / {state.total}（{pct}%）</span>
            <small>已匹配 {state.matched}{state.failed ? ` · 失败 ${state.failed}` : ''}</small>
          </span>
          <button type="button" className="enrich-progress-stop" onClick={stop}>
            <Square size={11} />停止
          </button>
        </div>
        <div className="enrich-progress-track" aria-hidden="true">
          <div className="enrich-progress-fill" style={{ width: `${pct}%` }} />
        </div>
        {state.currentTitle && <p className="enrich-progress-current">当前：{state.currentTitle}</p>}
      </div>
    );
  }

  return (
    <div className="enrich-progress-bar is-done" role="status">
      <div className="enrich-progress-top">
        <span className="enrich-progress-title">
          <CheckCircle2 size={14} />
          <span>{state.completedNotice}</span>
        </span>
        <span className="enrich-progress-actions">
          {state.total === 0 && (
            <button type="button" className="enrich-progress-dismiss" onClick={() => void enrich.start(true)}>全部重查</button>
          )}
          <button type="button" className="enrich-progress-dismiss" onClick={dismiss}>知道了</button>
        </span>
      </div>
    </div>
  );
}
