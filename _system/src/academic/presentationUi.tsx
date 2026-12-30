import {useEffect,useRef,useState,type ReactNode} from 'react';
import {X} from 'lucide-react';
import {api} from '../api';
import type {PresentationLanguage,PresentationJob,StylePack} from '../../shared/presentation-types';

export const activeStatuses = ['queued', 'running'];
export const statusLabels: Record<PresentationJob['status'], string> = { queued: '等待执行', running: '正在执行', succeeded: '已完成', failed: '失败', cancelled: '已取消', interrupted: '已中断' };
export const jobLabels = { outline: '生成大纲', slide: '单页重写', export: '导出 PPTX' };
export const languageLabels: Record<PresentationLanguage, string> = { zh: '中文', en: '英文', 'zh-en': '中英双语' };

export function Dialog({ title, children, onClose, error, busy }: { title: string; children: ReactNode; onClose: () => void; error?: string; busy?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    (ref.current?.querySelector<HTMLElement>('[data-initial-focus]:not(:disabled)') || ref.current)?.focus();
    return () => { if (previous?.isConnected && previous !== document.body) previous.focus(); };
  }, []);
  return <div className="presentation-modal-backdrop"><div className="presentation-modal" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref} onKeyDown={event => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); if (!busy) onClose(); }
    if (event.key === 'Tab') {
      const fields = Array.from(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),a[href],[tabindex="0"]') || []);
      const first = fields[0], last = fields.at(-1);
      if (first && ((!fields.includes(document.activeElement as HTMLElement)) || (!event.shiftKey && document.activeElement === last) || (event.shiftKey && document.activeElement === first))) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); }
    }
  }}><header><h2>{title}</h2><button className="presentation-icon-button" aria-label={`关闭${title}`} disabled={busy} onClick={onClose}><X size={17}/></button></header>{error && <p className="presentation-error-text" role="alert">{error}</p>}{children}</div></div>;
}

export function usePresentationStyles(enabled=true) {
  const [styles,setStyles]=useState<StylePack[]>([]);
  const [readingStyles,setReadingStyles]=useState(true);
  const [styleError,setStyleError]=useState('');
  const [revision,setRevision]=useState(0);
  const loadedRevision=useRef<number>(undefined);
  useEffect(()=>{
    if(!enabled||loadedRevision.current===revision)return;
    const abort=new AbortController();
    setReadingStyles(true);
    setStyleError('');
    void api<{styles:StylePack[]}>('/api/presentation-styles',{signal:abort.signal,timeoutMs:12000}).then(result=>{
      if(abort.signal.aborted)return;
      setStyles(result.styles);
      loadedRevision.current=revision;
    }).catch(error=>{
      if(!abort.signal.aborted)setStyleError(error.message);
    }).finally(()=>{
      if(!abort.signal.aborted)setReadingStyles(false);
    });
    return()=>abort.abort();
  },[enabled,revision]);
  return {styles,readingStyles,styleError,retryStyles:()=>setRevision(value=>value+1)};
}
