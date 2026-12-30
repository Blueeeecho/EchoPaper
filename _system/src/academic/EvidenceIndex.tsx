import {useEffect, useRef, useState} from 'react';
import {ListChecks, Search} from 'lucide-react';
import type {EvidenceReviewBatch, ResearchEntry, SourceCheckState} from '../../shared/research-entries';
import {api} from '../api';

const stateLabels:Record<SourceCheckState,string> = {
  current:'版本一致', changed:'来源变化', unavailable:'来源不可用', unlinked:'未关联来源',
};
type Report = {revision:number; at:string; states:Map<string,SourceCheckState>};
type Filter = 'all'|'attention'|'unlinked'|'used'|'unused'|'supports'|'mixed'|'refutes'|'unassessed';

function matches(entry:ResearchEntry, query:string, filter:Filter, report?:Report) {
  switch(filter) {
    case 'attention': if(!['changed','unavailable'].includes(report?.states.get(entry.id)??''))return false; break;
    case 'unlinked': if(entry.sources.length)return false; break;
    case 'used': if(!entry.usages?.length)return false; break;
    case 'unused': if(entry.usages?.length)return false; break;
    case 'all': break;
    default: if(entry.state!==filter)return false;
  }
  if(!query)return true;
  return [entry.title,entry.question,entry.protocol,entry.observation,entry.conclusion,entry.limitations,
    ...entry.sources.map(s=>s.label),...(entry.usages??[]).flatMap(u=>[u.label,u.path,u.location])]
    .some(value=>value?.toLocaleLowerCase().includes(query));
}

// Only the selected item is normally checked. A manual review walks active
// evidence in bounded requests and publishes a single, revision-checked result.
export function useEvidenceIndex(topicId:string,revision:number,entries:ResearchEntry[], enabled:boolean) {
  const [query,setQuery]=useState('');
  const [filter,setFilter]=useState<Filter>('all');
  const [snapshot,setSnapshot]=useState<Report>();
  const [checked,setChecked]=useState<number>();
  const [error,setError]=useState('');
  const request=useRef<AbortController|null>(null);
  const report=enabled&&snapshot?.revision===revision?snapshot:undefined;
  const running=checked!==undefined;
  const scope=filter==='attention'&&!report?'all':filter;
  const q=query.trim().toLocaleLowerCase();
  const filtering=enabled&&(!!q||scope!=='all');
  const visible=filtering?entries.filter(e=>matches(e,q,scope,report)):entries;

  function clear() {setQuery('');setFilter('all');}
  function cancel() {
    request.current?.abort();
    request.current=null;
    setChecked(undefined);
  }
  useEffect(()=>{
    setChecked(undefined);setError('');setSnapshot(undefined);
    setFilter(f=>f==='attention'?'all':f);
    return ()=>{request.current?.abort();request.current=null;};
  },[topicId,revision,enabled]);

  async function review(afterReview:()=>void) {
    if(request.current||!enabled||!entries.length)return;
    const controller=new AbortController();
    request.current=controller;
    const {signal}=controller;
    const expected=new Map(entries.map(e=>[e.id,e.revision]));
    const states=new Map<string,SourceCheckState>();
    setError('');setChecked(0);
    const changed='课题内容已变化，请刷新后重新核对。';
    try {
      while(states.size<expected.size) {
        const batch=await api<EvidenceReviewBatch>(
          '/api/workspace/topics/'+encodeURIComponent(topicId)+'/evidence-review?revision='+revision+'&offset='+states.size,
          {signal});
        if(signal.aborted)return;
        if(batch.revision!==revision||batch.total!==expected.size||!batch.items.length)throw Error(changed);
        for(const item of batch.items) {
          if(expected.get(item.id)!==item.revision||states.has(item.id)||!Object.hasOwn(stateLabels,item.state))throw Error(changed);
          states.set(item.id,item.state);
        }
        setChecked(states.size);
      }
      setSnapshot({revision,states,at:new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})});
      afterReview();
    } catch(e) {
      if(!signal.aborted){setError(e instanceof Error?e.message:'核对未完成。');setSnapshot(undefined);}
    } finally {
      if(request.current===controller){request.current=null;setChecked(undefined);}
    }
  }

  const statuses=report?[...report.states.values()]:[];
  const changed=statuses.filter(s=>s==='changed').length;
  const missing=statuses.filter(s=>s==='unavailable').length;
  const unlinked=statuses.filter(s=>s==='unlinked').length;
  const flagged=changed+missing;
  function badge(entry:ResearchEntry) {
    const status=report?.states.get(entry.id);
    return status&&status!=='current'?<span className="ep-check-badge" data-state={status}>{stateLabels[status]}</span>:null;
  }
  const controls=(afterReview:()=>void,open:(entry:ResearchEntry)=>void)=>(
    <div className="ep-evidence-tools">
      <label><Search size={15}/><input type="search" aria-label="搜索论文证据" placeholder="搜索标题、观察或来源"
        value={query} onChange={e=>setQuery(e.target.value)}
        onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&e.keyCode!==229&&visible.length)open(visible[0]);}}/></label>
      <select aria-label="筛选论文证据" value={scope} onChange={e=>setFilter(e.target.value as Filter)}>
        <option value="all">全部证据</option>
        {report&&<option value="attention">来源需复核 · {flagged}</option>}
        <option value="unlinked">未关联来源</option>
        <option value="used">已用于论文</option>
        <option value="unused">未用于论文</option>
        <optgroup label="主张判断">
          <option value="unassessed">待核查</option>
          <option value="supports">支持该主张</option>
          <option value="mixed">部分支持</option>
          <option value="refutes">不支持该主张</option>
        </optgroup>
      </select>
      <button type="button" className="academic-secondary" onClick={()=>running?cancel():void review(afterReview)}>
        <ListChecks size={16}/>{running?'停止核对':'核对全部来源'}
      </button>
    </div>
  );
  function showFlagged(open:(entry:ResearchEntry)=>void) {
    setQuery('');
    if(scope==='attention'){setFilter('all');return;}
    setFilter('attention');
    const first=entries.find(e=>matches(e,'','attention',report));
    if(first)open(first);
  }
  const summary=(open:(entry:ResearchEntry)=>void)=>running?<p role="status" className="ep-review-results">正在核对当前课题来源 · {checked} / {entries.length}</p>:
    error?<p role="alert" className="academic-inline-error">未完成来源核对。{error}</p>:report?
    <div className="ep-review-results" role="status" data-warning={flagged>0}>
      <strong>{report.at} 核对 {statuses.length} 条</strong>
      <span>版本一致 {statuses.length-flagged-unlinked}</span><span>来源变化 {changed}</span>
      <span>不可用 {missing}</span><span>未关联 {unlinked}</span>
      {flagged>0&&<button type="button" onClick={()=>showFlagged(open)}>
        {scope==='attention'?'显示全部':'查看需复核的 '+flagged+' 条'}
      </button>}
    </div>:null;
  return {filtering,visible,clear,badge,controls,summary};
}
