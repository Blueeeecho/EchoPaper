import {useCallback,useEffect,useRef,useState} from 'react';
import {AlertCircle,Check,LoaderCircle,RefreshCw,Settings2} from 'lucide-react';
import HubDialog from './HubDialog';
import {MODEL_CONFIG_EVENT,OCR_CONFIG_EVENT,openModelSettings} from '../modelSettings';
import type {ReadingProgress,ReadingProcessingSnapshot,ReadingSettings,ReadingStatus} from '../../shared/reading-processing';
import {api,json} from '../api';
import {subscribeWorkspaceEvents} from '../workspaceEvents';
import './reading-processing.css';

export function canRetryReading(status?:ReadingStatus):boolean {
 return status?.stage==='failed'&&!status.lockedService&&!status.error?.includes('接单状态未知');
}

export function readingStatusText(status:ReadingStatus,enabled=true):string {
 if(status.stage==='complete')return status.appendix?'正文及附录已缓存':'正文已缓存';
 if(status.stage==='ocr')return status.pageCount?`OCR 已识别 ${status.pageCount} 页`:'OCR 处理中';
 if(status.stage==='translating')return `翻译 ${status.done}/${status.total} 段`;
 if(status.stage==='queued'){
  if(!enabled)return '已暂停';
  if(!status.error)return '排队中';
  const seconds=Math.max(0,Math.ceil(((status.retryAt??0)-Date.now())/1000));
  return seconds>60?`${Math.ceil(seconds/60)} 分钟后自动重试`:seconds?`${seconds} 秒后自动重试`:'等待自动重试';
 }
 if(status.stage==='failed'){
  if(status.lockedService)return '等待钥匙串授权';
  if(!canRetryReading(status))return '请核对 OCR 任务';
  return enabled?'处理失败，可重试':'处理失败，自动处理已暂停';
 }
 if(status.stage==='stale')return '原文已更新，待缓存';
 return status.total?`已缓存 ${status.done}/${status.total} 段`:'尚未缓存';
}

/** Runs `run` now, on focus/visibility, and every `ms` (if set) while the page is visible. Never overlaps; aborts on cleanup. */
export function useVisiblePoll(run:((signal:AbortSignal)=>Promise<unknown>)|null,ms:number|null,deps:unknown[]) {
 const latest=useRef(run);latest.current=run;
 const enabled=run!==null;
 useEffect(()=>{
  if(!enabled)return;
  const controller=new AbortController();let timer:number|undefined,running=false;
  const tick=async()=>{
   if(running||document.hidden||controller.signal.aborted)return;
   running=true;
   try{await latest.current?.(controller.signal);}catch{/* the callback reports its own errors */}finally{running=false;}
  };
  const stop=()=>{window.clearInterval(timer);timer=undefined;};
  const start=()=>{stop();if(ms&&!document.hidden)timer=window.setInterval(()=>void tick(),ms);};
  const wake=()=>{if(document.hidden)stop();else{void tick();start();}};
  void tick();start();
  document.addEventListener('visibilitychange',wake);window.addEventListener('focus',wake);
  return()=>{controller.abort();stop();document.removeEventListener('visibilitychange',wake);window.removeEventListener('focus',wake);};
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[enabled,ms,...deps]);
}

export function useReadingProcessing(resourceIds:string[]) {
 const ids=resourceIds.join(',');
 const [snapshot,setSnapshot]=useState<ReadingProgress>();
 const [error,setError]=useState('');
 const [pending,setPending]=useState<Partial<ReadingSettings>>();
 const [tick,setTick]=useState(0);
 const sequence=useRef(0);
 const fetchSnapshot=useCallback(async(signal?:AbortSignal)=>{
  if(!ids)return;
  const request=++sequence.current;
  try {
   const next=await api<ReadingProgress>(`/api/workspace/bilingual/processing?ids=${encodeURIComponent(ids)}&summary=1`,{signal,timeoutMs:12000});
   if(signal?.aborted||request!==sequence.current)return;
   setSnapshot(next);setError('');
  }catch(error:any){if(!signal?.aborted&&request===sequence.current)setError(error.message);}
 },[ids]);
 const latest=useRef(fetchSnapshot);
 latest.current=fetchSnapshot;
 const live=!!ids&&!!snapshot?.settings.enabled&&Object.values(snapshot.statuses).some(status=>status.stage==='queued'||status.stage==='ocr'||status.stage==='translating');
 useVisiblePoll(ids?fetchSnapshot:null,live?3000:null,[fetchSnapshot,tick]);
 useEffect(()=>{
  if(!ids)return;
  // Group page and paragraph events into one refresh per burst.
  let timer:number|undefined;
  const refresh=()=>{
   timer??=window.setTimeout(()=>{timer=undefined;setTick(value=>value+1);},250);
  };
  const unsubscribe=subscribeWorkspaceEvents({message:event=>{if(event.type==='reading.processing')refresh();},reconnect:refresh});
  return()=>{unsubscribe();window.clearTimeout(timer);};
 },[ids]);
 async function update(method:'PUT'|'POST',body:object,change:Partial<ReadingSettings>={}){
  if(pending)return;
  setPending(change);setError('');
  try{
   const result=await api<Pick<ReadingProgress,'settings'|'revision'>>('/api/workspace/bilingual/processing',json(method,body));
   if(result.settings)setSnapshot(current=>current&&current.revision<=result.revision?{...current,settings:result.settings,revision:result.revision}:current);
   await latest.current();
  }catch(error:any){
   if(error.status===409)await latest.current();
   setError(error.message);
  }finally{setPending(undefined);}
 }
 async function settings(change:Partial<ReadingSettings>){
  if(snapshot)await update('PUT',{expectedRevision:snapshot.revision,...change},change);
 }
 const enqueue=(resourceIds:string[])=>update('POST',{resourceIds});
 // Show the user's selection immediately. A failed update reveals the last confirmed settings.
 const displayed=pending&&snapshot?{...snapshot,settings:{...snapshot.settings,...pending}}:snapshot;
 return {snapshot:displayed,error,busy:!!pending,settings,enqueue};
}
export type ReadingProcessing=ReturnType<typeof useReadingProcessing>;

function useProcessingChoices(expanded:boolean){
 const [choices,setChoices]=useState<ReadingProcessingSnapshot['choices']>();
 const [error,setError]=useState('');
 const [revision,setRevision]=useState(0);
 const retry=useCallback(()=>setRevision(n=>n+1),[]);
 useEffect(()=>{
  if(!expanded)return;
  const controller=new AbortController();
  setError('');setChoices(undefined);
  void api<ReadingProcessingSnapshot>('/api/workspace/bilingual/processing',{signal:controller.signal,timeoutMs:12000})
   .then(result=>{if(!controller.signal.aborted)setChoices(result.choices);})
   .catch(()=>{if(!controller.signal.aborted)setError('处理来源暂时无法读取。');});
  window.addEventListener(MODEL_CONFIG_EVENT,retry);
  window.addEventListener(OCR_CONFIG_EVENT,retry);
  return()=>{
   controller.abort();
   window.removeEventListener(MODEL_CONFIG_EVENT,retry);
   window.removeEventListener(OCR_CONFIG_EVENT,retry);
  };
 },[expanded,revision,retry]);
 return {choices,error,retry};
}

export function ProcessingControls({processing,resourceIds,pageOnly=false,inactive=false}:{
 processing:ReadingProcessing;resourceIds:string[];pageOnly?:boolean;inactive?:boolean
}){
 const [expanded,setExpanded]=useState(false);
 const {snapshot,error,busy,settings,enqueue}=processing;
 const statuses=Object.values(snapshot?.statuses??{});
 const cached=statuses.filter(status=>status.stage==='complete').length;
 const active=statuses.find(status=>status.stage==='ocr'||status.stage==='translating');
 const activeCount=statuses.filter(status=>status.stage==='ocr'||status.stage==='translating').length;
 const pending=statuses.filter(status=>status.stage==='queued').length;
 const failed=snapshot?.settings.enabled?resourceIds.filter(id=>canRetryReading(snapshot.statuses[id])):[];
 const retrying=statuses.filter(status=>status.stage==='queued'&&status.error).length;
 const remaining=resourceIds.filter(id=>{
  const status=snapshot?.statuses[id];
  return !status||status.stage==='uncached'||status.stage==='stale'||canRetryReading(status);
 });
 const sources=useProcessingChoices(expanded);
 const engines=sources.choices?.engines??[];
 const translations=sources.choices?.translations??[];
 const engineId=snapshot?.settings.engineId??'';
 const translationId=snapshot?.settings.translationSourceId??translations[0]?.id??'';
 return <div className="reading-processing" inert={inactive}>
  <div className="reading-processing-bar">
   <label><input type="checkbox" checked={snapshot?.settings.enabled??false} disabled={!snapshot||busy} onChange={event=>void settings({enabled:event.target.checked})}/>自动 OCR 与翻译</label>
   <span className="reading-processing-summary" role="status">
    {active?<><LoaderCircle size={12} className="spin"/>{activeCount>1?`同时处理 ${activeCount} 篇`:readingStatusText(active)}</>:<><Check size={12}/>{pageOnly&&'本页 '}{cached}/{resourceIds.length} 篇已缓存</>}
    {pending>retrying&&<span> · {pending-retrying} 篇排队</span>}
    {retrying>0&&<span> · {retrying} 篇{snapshot?.settings.enabled?'等待自动重试':'已暂停'}</span>}
   </span>
   {failed.length>0&&<button disabled={busy} onClick={()=>void enqueue(failed)}
    title="只重试当前列表中处理失败的文献，保留已有缓存">
    <RefreshCw size={12}/>重试{pageOnly?'本页':''}失败项（{failed.length}）
   </button>}
   <button className="processing-settings" title="选择 OCR 引擎和翻译模型" aria-label="处理设置" aria-haspopup="dialog" aria-expanded={expanded} onClick={()=>setExpanded(true)}><Settings2 size={14}/><span>处理设置</span></button>
  </div>
  {snapshot?.lockedService&&<p className="processing-error" role="status">
   钥匙串需要授权，已保留进度。测试{snapshot.lockedService==='ocr'?' OCR 凭据':'翻译连接'}后，请重新开启自动处理。{' '}
   <button onClick={()=>openModelSettings(snapshot.lockedService,engineId)}>{snapshot.lockedService==='ocr'?'打开 OCR 设置':'打开翻译设置'}</button>
  </p>}
  {expanded&&<HubDialog title="处理设置" onClose={()=>setExpanded(false)} closeDisabled={busy} initialFocus=".processing-source-field select">
   <div className="reading-processing-options">
   {sources.error&&<p className="processing-error" role="alert">{sources.error} <button onClick={sources.retry}>重试</button></p>}
   {!sources.choices&&!sources.error&&<span role="status">正在读取处理来源…</span>}
   {sources.choices&&<div className="processing-source-selectors">
    <label className="processing-source-field">OCR 引擎
     <select aria-label="自动 OCR 引擎" value={engineId} disabled={!snapshot||busy} onChange={event=>void settings({engineId:event.target.value})}>
      {!engines.some(engine=>engine.id===engineId)&&<option value={engineId} disabled>请选择 OCR 引擎</option>}
      {engines.map(engine=><option key={engine.id} value={engine.id}>{engine.label}{engine.configured?'':' · 未配置'}</option>)}
     </select>
    </label>
    <label className="processing-source-field">翻译模型
     <select aria-label="自动翻译模型" value={translationId} disabled={!snapshot||busy||!translations.length} onChange={event=>void settings({translationSourceId:event.target.value})}>
      {!translations.some(source=>source.id===translationId)&&<option value={translationId} disabled>{translationId?'所选来源已停用，请重新选择':'请先在设置中启用翻译来源'}</option>}
      {translations.map(source=><option key={source.id} value={source.id}>{source.label} · {source.model}{source.configured?'':' · 未配置'}</option>)}
     </select>
    </label>
   </div>}
   <label><input type="checkbox" checked={snapshot?.settings.translateAppendix??false} disabled={!snapshot||busy} onChange={event=>void settings({translateAppendix:event.target.checked})}/>自动翻译包含附录</label>
   {snapshot?.parallelism&&<small>OCR {snapshot.parallelism.ocr} 路 · 翻译 {snapshot.parallelism.translation} 路并发{snapshot.parallelism.throttled?' · 繁忙冷却中，稳定后逐步提速':' · 稳定时自动提速'}{snapshot.parallelism.ocrMax&&snapshot.parallelism.translationMax?` · 上限 ${snapshot.parallelism.ocrMax}/${snapshot.parallelism.translationMax}`:''}</small>}
   <small>更改会自动保存。认证失败或额度耗尽时暂停，已处理的内容会保留。</small>
   {error&&<p role="alert" className="processing-error">{error}</p>}
   <button disabled={busy||!snapshot?.settings.enabled||!remaining.length} onClick={()=>void enqueue(remaining)}><RefreshCw size={12}/>{pageOnly?'缓存本页文献':'缓存已有文献'}{remaining.length?`（${remaining.length}）`:''}</button>
   {!snapshot?.settings.enabled&&<small>请先勾选「自动 OCR 与翻译」。</small>}
   </div>
  </HubDialog>}
  {!expanded&&error&&<p role="alert" className="processing-error">{error}</p>}
 </div>;
}

export function ProcessingBadge({status,enabled}:{status?:ReadingStatus;enabled?:boolean}) {
 if(!status||(status.stage==='uncached'&&!status.total))return null;
 const label=readingStatusText(status,enabled);
 return <span className={`processing-badge is-${status.stage}`} title={status.error??label}>
  {status.stage==='complete'?<Check size={11}/>:status.stage==='ocr'||status.stage==='translating'?<LoaderCircle size={11} className="spin"/>:status.stage==='failed'?<AlertCircle size={11}/>:null}
  {label}
 </span>;
}
