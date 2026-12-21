import {academicPath} from './navigation';
import {noteForTarget,noteSourceLabel,readNotebook,type RecordSummary} from './notebookRecords';
import SourceChain from './SourceChain';
import ResearchTextEditor from './ResearchTextEditor';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {ArrowUpRight,Archive,Plus,Pencil,RefreshCw} from 'lucide-react';
import {USAGE_PURPOSES,entryPath,entryStates,type ResearchEntry,type ResearchUsageInput,type ResearchEntryKind,type ResearchEntryState,type ResearchEntryVersion,type ResearchSourceStatus} from '../../shared/research-entries';
import type {ResearchTopic} from '../../shared/workspace-types';
import {normalizeWorkTarget,type ResearchWorkTarget,type WorkTargetOption} from '../../shared/research-targets';
import {api,json,downloadText} from '../api';
import HubDialog from './HubDialog';
export type EvidenceSeed={title:string;observation:string;source:ResearchWorkTarget};
type Draft={title:string;state:ResearchEntryState;question:string;protocol:string;observation:string;conclusion:string;limitations:string;sources:ResearchWorkTarget[];refreshSources:boolean;usages:ResearchUsageInput[]};
const targetKey=(t:ResearchWorkTarget)=>JSON.stringify(normalizeWorkTarget(t)||t);
const fromEntry=(kind:ResearchEntryKind,e?:ResearchEntry):Draft=>({title:e?.title||'',state:e?.state||(kind==='experiment'?'planned':'unassessed'),question:e?.question||'',protocol:e?.protocol||'',observation:e?.observation||'',conclusion:e?.conclusion||'',limitations:e?.limitations||'',sources:e?.sources.map(s=>s.target)||[],refreshSources:false,usages:(e?.usages||[]).map(({paperId,path,purpose,location})=>({paperId,path,purpose,location}))});
export default function ResearchEntries({topic,kind,entryId,entryRevision,onNavigate,onRefresh,onStatus,evidenceSeed,onSeedClosed}:{topic:ResearchTopic;kind:ResearchEntryKind;entryId?:string;entryRevision?:number;evidenceSeed?:EvidenceSeed;onSeedClosed?:()=>void;onNavigate:(path:string)=>void;onRefresh:()=>Promise<void>;onStatus:(state:{dirty:boolean;busy:boolean})=>void}){
 const entries=(topic.workEntries||[]).filter(e=>e.kind===kind).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
 const active=entries.filter(e=>!e.archived),archived=entries.filter(e=>e.archived),selected=entryId?entries.find(e=>e.id===entryId):active[0];
 const view:ResearchEntryVersion|undefined=selected&&(entryRevision&&entryRevision!==selected.revision?selected.history.find(v=>v.revision===entryRevision):selected);
 const historical=!!selected&&view?.revision!==selected.revision;
 const [editor,setEditor]=useState<{entry?:ResearchEntry;topicRevision:number;baseline:Draft;seeded?:boolean}>(),[draft,setDraft]=useState<Draft>(()=>fromEntry(kind)),[options,setOptions]=useState<WorkTargetOption[]>([]),[sourceChoice,setSourceChoice]=useState(''),[query,setQuery]=useState('');
 const [busy,setBusy]=useState(false),[committed,setCommitted]=useState<{entry:ResearchEntry}>(),[error,setError]=useState(''),[notice,setNotice]=useState(''),[sourceStatus,setSourceStatus]=useState<ResearchSourceStatus[]>(),[checking,setChecking]=useState(false);
 const alive=useRef(true),statusRequest=useRef(0),consumedSeed=useRef<EvidenceSeed>(undefined);useEffect(()=>{alive.current=true;return()=>{alive.current=false;statusRequest.current++;onStatus({dirty:false,busy:false});};},[onStatus]);
 const dirty=!!editor&&!committed&&JSON.stringify(draft)!==JSON.stringify(editor.baseline);
 const canSave=!!editor&&(dirty||editor.seeded)&&!!draft.title.trim();
 useEffect(()=>{onStatus({dirty,busy});},[dirty,busy,onStatus]);
 useEffect(()=>{if(!dirty&&!busy)return;const guard=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',guard);return()=>window.removeEventListener('beforeunload',guard);},[dirty,busy]);
 const endpoint=`/api/workspace/topics/${encodeURIComponent(topic.id)}/entries`;
 const states=entryStates(kind),name=kind==='experiment'?'实验':'论文证据';
 const fields=[['question',kind==='experiment'?'验证问题 / 假设':'要检验的主张',2],['protocol',kind==='experiment'?'方案与条件':'检验依据与比较口径',4],['observation',kind==='experiment'?'运行与观察':'观察',4],['conclusion','当前结论',3],['limitations','限制与未解决项',3]] as const;
 async function checkSources(){if(evidenceSeed||!selected||!view)return;const seq=++statusRequest.current;setChecking(true);setSourceStatus(undefined);try{const r=await api<{statuses:ResearchSourceStatus[]}>(`${endpoint}/${selected.id}/source-status?revision=${view.revision}`);if(alive.current&&seq===statusRequest.current)setSourceStatus(r.statuses);}catch(e:any){if(alive.current&&seq===statusRequest.current)setNotice(`来源暂无法核对：${e.message}`);}finally{if(alive.current&&seq===statusRequest.current)setChecking(false);}}
 useEffect(()=>{void checkSources();return()=>{statusRequest.current++;};},[selected?.id,view?.revision,topic.id]);
 async function edit(e?:ResearchEntry,seed?:EvidenceSeed){
  const baseline=fromEntry(kind,e);
  const initial=seed?{...baseline,title:seed.title.slice(0,200),observation:seed.observation,sources:[seed.source]}:baseline;
  setDraft(initial);
  setEditor({entry:e?structuredClone(e):undefined,topicRevision:topic.revision,baseline:initial,seeded:!!seed});
  setError('');setNotice('');setCommitted(undefined);setSourceChoice('');setQuery('');setOptions([]);setBusy(true);
  try{
   const r=await api<{revision:number;entry?:ResearchEntry;options:WorkTargetOption[]}>(e?`${endpoint}/${e.id}/edit-context`:`/api/workspace/topics/${encodeURIComponent(topic.id)}/work-targets`);
   if(!alive.current)return;
   if(r.entry){
    const fresh=fromEntry(kind,r.entry);
    setDraft(fresh);
    setEditor({entry:r.entry,topicRevision:r.revision,baseline:fresh});
   }else{
    setEditor(current=>current&&{...current,topicRevision:r.revision});
   }
   setOptions(r.options.filter(o=>o.target.kind!=='research-entry'||o.target.entryId!==e?.id));
  }catch(err:any){if(alive.current)setError(`来源选项暂未读取：${err.message} 已有输入保留。`);}
  finally{if(alive.current)setBusy(false);}
 }
 useEffect(()=>{
  if(kind!=='evidence'||!evidenceSeed||consumedSeed.current===evidenceSeed||editor||busy)return;
  consumedSeed.current=evidenceSeed;
  void edit(undefined,evidenceSeed);
 },[kind,evidenceSeed,editor,busy]);
 function close(){if(busy||dirty&&!window.confirm('研究条目尚未保存。放弃本次编辑？'))return;setEditor(undefined);setCommitted(undefined);setError('');onStatus({dirty:false,busy:false});onSeedClosed?.();}
 function finished(e:ResearchEntry){setEditor(undefined);setCommitted(undefined);setError('');setBusy(false);onStatus({dirty:false,busy:false});onSeedClosed?.();onNavigate(entryPath(topic.id,e));}
 async function refreshSaved(){if(!committed)return;setBusy(true);try{await onRefresh();if(alive.current)finished(committed.entry);}catch{if(alive.current)setError('条目已保存，页面刷新失败。请刷新记录，不要重复提交。');}finally{if(alive.current)setBusy(false);}}
 async function save(e:FormEvent){e.preventDefault();if(!editor||busy||committed||!canSave)return;setBusy(true);setError('');let written=false;
  try{const result=await api<{entry:ResearchEntry}>(`${endpoint}${editor.entry?'/'+editor.entry.id:''}`,json(editor.entry?'PATCH':'POST',{...draft,kind,expectedRevision:editor.topicRevision,...(editor.entry?{expectedEntryRevision:editor.entry.revision}:{})}));written=true;if(alive.current)setCommitted(result);await onRefresh();if(alive.current)finished(result.entry);}
  catch(err:any){if(alive.current)setError(written?'条目已保存，页面刷新失败。请刷新记录，不要重复提交。':`${err.message} 本地输入已保留。${err.status===409?'请下载草稿并取消，刷新最新版本后比较；不会自动覆盖。':''}`);}finally{if(alive.current)setBusy(false);}
 }
 async function archive(e:ResearchEntry){if(busy)return;setBusy(true);setNotice('');let written=false;try{await api(`${endpoint}/${e.id}`,json('PATCH',{expectedRevision:topic.revision,expectedEntryRevision:e.revision,archived:!e.archived}));written=true;await onRefresh();setNotice(e.archived?'条目已恢复':'条目已归档，历史和引用保留');}catch(err:any){setNotice(written?'归档状态已保存，页面刷新失败。请刷新工作台后核对。':err.message);}finally{if(alive.current)setBusy(false);}}
 async function openUsage(index:number){if(!selected||!view)return;try{const r=await api<{path:string}>(`${endpoint}/${selected.id}/usages/${index}/open?revision=${view.revision}`);if(alive.current)onNavigate(r.path);}catch(e:any){if(alive.current)setNotice(`使用位置无法打开：${e.message}`);}}
 async function openSource(index:number){
  if(!selected||!view)return;
  setNotice('');
  try{
   const r=await api<{path:string}>(`${endpoint}/${selected.id}/sources/${index}/open?revision=${view.revision}`);
   if(!alive.current)return;
   const note=noteForTarget(notes,view.sources[index].target);
   onNavigate(note&&note.section!=='ideation'?academicPath({section:note.section,topicId:topic.id,noteId:note.id}):r.path);
  }catch(e:any){if(alive.current)setNotice(`来源无法打开。${e.message}`);}
 }
 const primaryFields=kind==='experiment'?fields.slice(0,1):fields.slice(2,4);
 const extraFields=kind==='experiment'?fields.slice(1):fields.filter(([field])=>field!=='observation'&&field!=='conclusion');
 const fieldInput=([field,label,rows]:(typeof fields)[number])=><label key={field} className={field==='question'?'entry-wide':''}>{label}<ResearchTextEditor aria-label={label} rows={rows} maxLength={field==='protocol'||field==='observation'?50000:20000} value={draft[field]} disabled={busy||!!committed} onChange={value=>setDraft(current=>({...current,[field]:value}))}/></label>;
 const [notes,setNotes]=useState<RecordSummary[]>([]);
 const needNotes=!!editor||!!view?.sources.some(s=>s.target.kind==='resource'||s.target.kind==='topic-note');
 useEffect(()=>{
  if(!needNotes)return;
  let current=true;
  void readNotebook(topic.id,'experiments').then(value=>{if(current)setNotes(value.notes);});
  return()=>{current=false;};
 },[topic.id,needNotes]);
 function sourceLabel(target:ResearchWorkTarget,fallback:string){
  const note=noteForTarget(notes,target);
  return note?noteSourceLabel(note):fallback;
 }
 const choices=options.map(o=>({...o,label:sourceLabel(o.target,o.label)}));
 const filteredOptions=choices.filter(o=>o.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
 const rows=(list:ResearchEntry[])=>list.map(e=><button key={e.id} type="button" aria-pressed={selected?.id===e.id} onClick={()=>onNavigate(entryPath(topic.id,e))}><strong>{e.title}</strong><small>{(entryStates(e.kind) as Record<string,string>)[e.state]} · v{e.revision}</small>{(e.question||kind==='experiment')&&<span>{e.question||'尚未填写验证问题'}</span>}</button>);
 const dialog=editor&&<HubDialog title={editor.seeded?'关联为论文证据':`${editor.entry?'编辑':'新增'}${kind==='experiment'?'实验条目':name}`} onClose={close} wide><form className="academic-form entry-form" onSubmit={save}>
   <div className="entry-form-grid"><label className="entry-wide">条目标题<input aria-label="研究条目标题" required maxLength={200} value={draft.title} disabled={busy||!!committed} onChange={e=>setDraft({...draft,title:e.target.value})}/></label><label className="entry-wide">{kind==='experiment'?'实验进度':'对主张的判断'}<select aria-label="研究条目状态" disabled={busy||!!committed} value={draft.state} onChange={e=>setDraft({...draft,state:e.target.value as ResearchEntryState})}>{Object.entries(states).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
   {primaryFields.map(fieldInput)}<details className="entry-wide entry-more" open={kind==='experiment'?(!!editor.entry||extraFields.some(([field])=>!!draft[field])):undefined}><summary>{kind==='experiment'?'更多字段：方案、观察、结论、限制（可稍后补充）':'补充主张、检验依据或限制'}</summary><div className="entry-form-grid">{extraFields.map(fieldInput)}</div></details></div>
   <fieldset className="entry-source-picker"><legend>{kind==='experiment'?'来源对象（最多20项）':'来源'}</legend>{options.length>12&&<label>查找来源<input aria-label="查找条目来源" value={query} disabled={busy||!!committed} onChange={e=>setQuery(e.target.value)} placeholder="文件名、标题或条目名称"/></label>}<label>选择来源<select aria-label="选择条目来源" value={sourceChoice} disabled={busy||!!committed} onChange={e=>setSourceChoice(e.target.value)}><option value="">选择当前课题已有的对象…</option>{filteredOptions.map(o=><option key={targetKey(o.target)} value={targetKey(o.target)}>{o.group} · {o.label}</option>)}</select></label><button type="button" className="academic-secondary" disabled={busy||!!committed||!sourceChoice||draft.sources.length>=20} onClick={()=>{const o=options.find(o=>targetKey(o.target)===sourceChoice);if(o&&!draft.sources.some(s=>targetKey(s)===sourceChoice))setDraft({...draft,sources:[...draft.sources,o.target]});setSourceChoice('');}}>添加来源</button>
   <ul>{draft.sources.map((s,i)=><li key={targetKey(s)}><span>{choices.find(o=>targetKey(o.target)===targetKey(s))?.label||editor.entry?.sources.find(o=>targetKey(o.target)===targetKey(s))?.label||(editor.seeded?'实验记录':'已保存的来源')}</span><button type="button" disabled={busy||!!committed} onClick={()=>setDraft({...draft,sources:draft.sources.filter((_,j)=>i!==j)})}>移除</button></li>)}</ul>
   {editor.entry&&<label className="entry-refresh-source"><input type="checkbox" checked={draft.refreshSources} disabled={busy||!!committed} onChange={e=>setDraft({...draft,refreshSources:e.target.checked})}/>保存时重新记录来源当前版本</label>}
   </fieldset>
   {kind==='evidence'&&!!draft.usages.length&&<fieldset className="entry-usage-picker"><legend>论文使用位置</legend><small>在写作区添加关联；失效或不再使用的位置可在此解除。</small><ul>{draft.usages.map((u,i)=><li key={i}><span>{u.paperId} · {u.path}<small>{USAGE_PURPOSES[u.purpose]}{u.location?` · ${u.location}`:''}</small></span><button type="button" disabled={busy||!!committed} onClick={()=>setDraft({...draft,usages:draft.usages.filter((_,j)=>j!==i)})}>移除此位置</button></li>)}</ul></fieldset>}
   {error&&<p role="alert" className="academic-inline-error">{error}</p>}
   <footer><button type="button" className="academic-secondary" disabled={busy} onClick={close}>取消</button>{error&&!committed&&<button type="button" className="academic-secondary" onClick={()=>downloadText(`${editor.entry?.id||'new'}-entry-draft.json`,JSON.stringify({kind,...draft},null,2))}>下载草稿</button>}{committed?<button type="button" className="academic-primary" disabled={busy} onClick={()=>void refreshSaved()}>刷新记录</button>:<button className="academic-primary" disabled={busy||!canSave}>{busy?'保存中…':kind==='evidence'?'保存证据':'保存条目'}</button>}</footer>
  </form></HubDialog>;
 if(evidenceSeed)return dialog;
 return <section className="research-entries" aria-label={`${name}条目`}>
  <header className="academic-section-title"><h2>{kind==='experiment'?'实验条目':name} <span>{active.length}</span></h2>{(entries.length>0||entryId)&&<button type="button" className="academic-primary" disabled={busy} onClick={()=>void edit()}><Plus size={15}/>新增{name}</button>}</header>
  {notice&&<p role="status" className="academic-inline-error">{notice}</p>}
  {!entries.length&&!entryId?<div className="entry-empty"><strong>{kind==='experiment'?'还没有实验条目':'还没有论文证据'}</strong><p>{kind==='experiment'?'每次验证单独成条：问题、方案、观察与来源分开记录，便于复查。':'可手动添加，也可以从实验记录中选取内容关联。'}</p><button type="button" className="academic-primary" disabled={busy} onClick={()=>void edit()}><Plus size={15}/>新增{name}</button></div>:<div className="entry-workspace">
   <aside className="entry-list" aria-label={`${name}列表`}>{rows(active)}{archived.length>0&&<details><summary>已归档 · {archived.length}</summary>{rows(archived)}</details>}</aside>
   <article className="entry-detail" aria-label={`${name}条目详情`}>
    {!selected||!view?<p role="alert">指定条目或版本不可用，未打开其他条目。</p>:<><header><div><h3>{view.title}</h3><span className="entry-state">{(states as Record<string,string>)[view.state]} · v{view.revision}{view.archived?' · 已归档':''}</span></div><div><button className="academic-secondary" disabled={busy||historical||selected.archived} onClick={()=>void edit(selected)}><Pencil size={14}/>编辑</button><button className="academic-secondary" disabled={busy||historical} onClick={()=>void archive(selected)}><Archive size={14}/>{selected.archived?'恢复':'归档'}</button></div></header>
    <div className="entry-version"><label>查看版本<select aria-label="查看研究条目版本" value={view.revision} onChange={e=>onNavigate(entryPath(topic.id,selected,Number(e.target.value)))}>{[selected,...selected.history.slice().reverse()].map(v=><option key={v.revision} value={v.revision}>v{v.revision}{v.revision===selected.revision?' · 当前版本':' · 历史只读'}</option>)}</select></label>{historical&&<span>历史版本只读</span>}<small>{new Date(view.updatedAt).toLocaleString('zh-CN')}</small></div>
    {fields.filter(([field])=>kind==='experiment'||!!view[field]).map(([field,label])=><section className="entry-field" key={field}><h4>{label}</h4>{view[field]?<p>{view[field]}</p>:<p className="entry-unspecified">尚未填写</p>}</section>)}
    <section className="entry-sources"><header><h4>来源与版本</h4><button type="button" disabled={checking} onClick={()=>void checkSources()}><RefreshCw size={13}/>{checking?'核对中…':'重新核对来源'}</button></header>{!view.sources.length?<p className="entry-unspecified">尚未关联来源。</p>:<ul>{view.sources.map((s,i)=><li key={targetKey(s.target)}><strong>{sourceLabel(s.target,s.label)}</strong><small>记录于 {new Date(s.capturedAt).toLocaleString('zh-CN')}{s.version?` · 来源版本 ${s.version}`:''} · SHA256 {s.fingerprint.slice(0,12)}</small><span className={`entry-source-status ${sourceStatus?.[i]?.state||''}`}>{checking?'正在核对…':sourceStatus?.[i]?.message||'尚未核对当前内容'}</span><SourceChain status={sourceStatus?.[i]}/><button type="button" onClick={()=>void openSource(i)}>打开当前来源<ArrowUpRight size={13}/></button></li>)}</ul>}<small className="entry-provenance-note">版本指纹用于核对内容变化；来源原件仍由原位置管理。</small></section>
    {kind==='evidence'&&<section className="entry-usages"><h4>论文使用位置</h4>{view.usages?.length?<ul>{view.usages.map((u,i)=><li key={i}><strong>{u.label}</strong><p>{USAGE_PURPOSES[u.purpose]}{u.location?` · ${u.location}`:''}</p><small>记录于 {new Date(u.capturedAt).toLocaleString('zh-CN')} · SHA256 {u.fingerprint.slice(0,12)}</small><button type="button" onClick={()=>void openUsage(i)}>打开论文文件<ArrowUpRight size={13}/></button></li>)}</ul>:<p className="entry-unspecified">尚未关联论文使用位置。在论文写作的“研究 → 当前文件证据”中关联。</p>}</section>}
    </>}
   </article>
  </div>}
  {dialog}
 </section>;
}
