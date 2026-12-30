import { requestHostTask } from '../hostHandoff';
import {pluginMode} from '../workbenchMode';
import {useCallback,useEffect,useRef,useState} from 'react';
import {ArrowUpRight,BookOpen,Check,Download,Play,RefreshCw,Square,Table2} from 'lucide-react';
import type {ResearchTopic,Resource} from '../../shared/workspace-types';
import {ANALYSIS_FIELDS,type AnalysisField,type AnalysisFile,type ArticleAnalysis,type LiteratureFact,type ResearchDirection} from '../../shared/literature-analysis';
import {api,json,downloadText,prettyDate} from '../api';
import HubDialog from './HubDialog';
import {useVisiblePoll} from './ReadingProcessing';
import './literature-analysis.css';
import './literature-workflow.css';
import {literatureSelection} from './literatureSelection';
type Evidence={article:ArticleAnalysis;fact:LiteratureFact};
export default function LiteratureAnalysisPanel({topic,files,onError,onRefresh,active=true}:{topic:ResearchTopic;files:Resource[];onError:(s:string)=>void;onRefresh:()=>Promise<void>;active?:boolean}){
 const [analysis,setAnalysis]=useState<AnalysisFile>(),[selected,setSelected]=useState<string[]>([]),[view,setView]=useState<'table'|'directions'>('table'),[focus,setFocus]=useState(''),[models,setModels]=useState<{id:string;label:string}[]>([]),[model,setModel]=useState(''),[busy,setBusy]=useState(false),[status,setStatus]=useState(''),[error,setError]=useState(''),[evidence,setEvidence]=useState<Evidence[]>([]),[recording,setRecording]=useState(''),[articlePage,setArticlePage]=useState(0),[directionLimit,setDirectionLimit]=useState(3),[answer,setAnswer]=useState<{answer:string;path:string}>(),[remote,setRemote]=useState<{filename:string;phase:string;running:boolean}>();
 const abort=useRef<AbortController|undefined>(undefined);const pdfs=files.filter(f=>!f.missing&&f.kind==='file'&&f.name.toLowerCase().endsWith('.pdf')).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN',{numeric:true}));
 const [reading,setReading]=useState(active);
 const readRequest=useRef<AbortController|undefined>(undefined);
 const wasRunning=useRef(false),hasLoaded=useRef(false);
 const load=useCallback(async()=>{
  if(readRequest.current||abort.current)return;
  const controller=new AbortController();
  readRequest.current=controller;
  setReading(true);
  try{
   const file=await api<AnalysisFile>(`/api/workspace/topics/${topic.id}/analysis`,{signal:controller.signal});
   if(!controller.signal.aborted){hasLoaded.current=true;setAnalysis(file);setError('');return true;}
  }catch(error){
   if(!controller.signal.aborted)setError(error instanceof Error?error.message:'无法读取文献分析。');
  }finally{
   if(readRequest.current===controller){readRequest.current=undefined;setReading(false);}
  }
 },[topic.id]);
 useEffect(()=>{
  setSelected([]);setEvidence([]);setFocus('');setAnswer(undefined);setAnalysis(undefined);setRemote(undefined);setError('');setStatus('');
  wasRunning.current=false;hasLoaded.current=false;
  const controller=new AbortController();
  if(!pluginMode)void api<{models:{id:string;label:string}[];defaultModel:string|null}>('/api/ai/config',{signal:controller.signal}).then(c=>{
   if(!controller.signal.aborted){setModels(c.models);setModel(c.defaultModel||'');}
  }).catch(()=>{});
  return()=>{controller.abort();abort.current?.abort();};
 },[topic.id]);
 useEffect(()=>{
  if(!active){setReading(false);setEvidence([]);return;}
  if(!hasLoaded.current)void load();
  return()=>{
   readRequest.current?.abort();
   readRequest.current=undefined;
  };
 },[active,load]);
 useVisiblePoll(!pluginMode&&active&&!busy?async signal=>{
  try{
   const progress=await api<{filename:string;phase:string;running:boolean}>(`/api/workspace/topics/${topic.id}/analysis/status`,{signal});
   if(signal.aborted)return;
   setRemote(progress.running?progress:undefined);
   if(progress.running||wasRunning.current){
    const loaded=await load();
    if(!signal.aborted)wasRunning.current=progress.running||!loaded;
   }
  }catch{/* Older service versions retain manual refresh. */}
 }:null,5000,[topic.id]);
 const articles=(analysis?.document.articles||[]).filter(a=>topic.resourceIds.includes(a.resourceId)).sort((a,b)=>a.filename.localeCompare(b.filename,'zh-CN',{numeric:true}));
 const selection=literatureSelection(pdfs,articles,selected),filteredArticles=selection.selectedIds.length?articles.filter(a=>selection.selectedIds.includes(a.resourceId)):articles,resultPages=Math.max(1,Math.ceil(filteredArticles.length/5)),currentPage=Math.min(articlePage,resultPages-1),shown=filteredArticles.slice(currentPage*5,currentPage*5+5),directions=shown.flatMap(a=>a.directions.map((d,i)=>({a,d,i})));
 useEffect(()=>{setArticlePage(0);setDirectionLimit(3);},[selected.join('|')]);
 const askReason=remote?.running?'后台正在分析，请完成后再提问':reading?'正在读取文献分析记录':!analysis?'请先载入文献分析记录':!selection.selectedIds.length?'先在左侧选择本次提问的文献':!focus.trim()?'请输入要回答的研究问题':'';
 const readReason=remote?.running?'后台正在分析':reading?'正在读取文献分析记录':!analysis?'请先载入文献分析记录':!selection.selectedIds.length?'先选择要分析的文献':!selection.pendingIds.length?'所选文献版本均已分析，可直接浏览或提问':'';
 async function run(forceReanalyze=false){if(pluginMode||abort.current||readRequest.current||!selection.selectedIds.length||!analysis)return;setBusy(true);setError('');setEvidence([]);const controller=new AbortController();abort.current=controller;let current=analysis,completed=0;try{for(const [index,id]of selection.selectedIds.entries()){if(controller.signal.aborted)break;const file=pdfs.find(f=>f.id===id);if(!file)continue;if(!forceReanalyze&&current.document.articles.some(a=>a.resourceId===id&&a.sourceHash===file.hash))continue;setStatus(`正在阅读 ${index+1} / ${selected.length}：${file.title||file.name}`);const resource=await api<Resource>(`/api/workspace/resources/${id}`,{signal:controller.signal});current=await api<AnalysisFile>(`/api/workspace/topics/${topic.id}/analysis`,{...json('POST',{resourceId:id,sourceHash:resource.hash,expectedHash:current.hash,forceReanalyze,model:model||undefined}),signal:controller.signal});setAnalysis(current);completed++;}setStatus(`已完成 ${completed} 篇文献分析`);}catch(e:any){if(e.name==='AbortError')setStatus(`已停止，保留已完成的 ${completed} 篇分析`);else{setError(e.message);setStatus(`已保留前 ${completed} 篇分析结果`);}}finally{setBusy(false);abort.current=undefined;}}
 async function ask(){if(pluginMode||abort.current||readRequest.current||!analysis||!selection.selectedIds.length||!focus.trim())return;setBusy(true);setError('');setAnswer(undefined);setStatus('正在检索本地全文并汇总已有证据，不重新分析论文');const controller=new AbortController();abort.current=controller;try{const result=await api<{answer:string;path:string}>(`/api/workspace/topics/${topic.id}/analysis/question`,{...json('POST',{resourceIds:selection.selectedIds,question:focus,expectedHash:analysis.hash,model:model||undefined}),signal:controller.signal});setAnswer(result);setStatus('回答已保存，原有文献分析保持不变');}catch(e:any){if(e.name==='AbortError')setStatus('问答已停止');else setError(e.message);}finally{setBusy(false);abort.current=undefined;}}
 function handOffLiterature(){
  const selectedFiles=pdfs.filter(file=>selection.selectedIds.includes(file.id));
  if(!selectedFiles.length)return;
  const question=focus.trim();
  const task=[
   question?'请根据所列文献回答研究问题。':'请阅读所列文献，整理可核验的对比表与候选研究方向。',
   '课题：'+topic.title+'（'+topic.id+'）',
   ...(question?['研究问题：'+question]:[]),
   '文献：',...selectedFiles.map(file=>'- '+(file.title||file.name)+'（资料 ID '+file.id+'，资料目录 ID '+file.rootId+'，相对路径 '+file.path+'）'),
   '如需通过本机工作台定位原文，使用 GET /api/workspace/resources/<资料 ID>/raw。',
   '仅读取需要核对的资料，将结果回复到本会话。标注引句与 PDF 页码，区分作者主张、实验结果和待验证推断，并说明无法核验的内容。'
  ].join('\n');
  requestHostTask({kind:question?'question':'analysis',text:task});
 }
 async function record(article:ArticleAnalysis,direction:ResearchDirection){setRecording(direction.id);try{const current=(await api<{topics:ResearchTopic[]}>('/api/workspace/topics')).topics.find(t=>t.id===topic.id);if(!current)throw Error('课题不存在。');await api(`/api/workspace/topics/${topic.id}/progress`,json('POST',{expectedRevision:current.revision,content:`候选研究方向（模型推断，尚待查新）\n${direction.question}\n依据：${direction.rationale}\n来源：${article.title}`,nextStep:direction.experiment}));setStatus('研究线索已记录到进度日志');await onRefresh();}catch(e:any){onError(e.message);}finally{setRecording('');}}
 function exportCsv(){const cols=Object.entries(ANALYSIS_FIELDS) as [AnalysisField,string][];const values=[['论文',...cols.map(([,v])=>v),'候选研究方向'],...filteredArticles.map(a=>[a.title,...cols.map(([k])=>a.facts.filter(f=>f.field===k).map(f=>`${f.value} [PDF p.${f.page}，${f.verified?'引用已匹配':'引用待核对'}] 原文：${f.quote}`).join('\n')),a.directions.map(d=>`${d.question}\n依据：${d.rationale}\n实验：${d.experiment}`).join('\n\n')])];const safe=(s:string)=>`"${(/^[=+@\-\t\r]/.test(s)?"'":'')+s.replaceAll('"','""')}"`;downloadText('文献对比.csv','\ufeff'+values.map(row=>row.map(safe).join(',')).join('\r\n'));}
 return <section className="lit-analysis"><header className="lit-heading"><div><h3>文献分析<span>{articles.length} 篇已分析</span></h3><p>从创新、方法与证据中，发现值得继续追问的问题。</p></div><div className="lit-export"><button disabled={!shown.length} onClick={exportCsv}><Download size={14}/>表格 CSV</button><button disabled={!articles.length} onClick={()=>downloadText('文献分析.json',JSON.stringify(analysis?.document,null,2))}>JSON</button><button aria-label="重新载入文献分析" disabled={busy||reading} onClick={()=>void load()}><RefreshCw size={14}/></button></div></header>
 <div className="lit-selection-summary" role="status"><strong>本次操作范围：{selection.selectedIds.length} / {pdfs.length} 篇 PDF</strong><span>{selection.selectedIds.length?`结果仅显示所选范围；其中 ${selection.pendingIds.length} 篇尚未分析或版本需核对。`:`尚未选择；下方浏览全部 ${articles.length} 篇已有分析，不会自动发送给模型。`}</span>{selection.selectedIds.length>0&&<button disabled={busy} onClick={()=>setSelected([])}>清空选择</button>}</div><div className="lit-setup"><div className="lit-papers"><header><strong>选择文献</strong><button disabled={busy||!pdfs.length} onClick={()=>setSelected(selected.length===pdfs.length?[]:pdfs.map(f=>f.id))}>{selected.length===pdfs.length&&pdfs.length?'取消全选':'全选'}</button></header>{pdfs.length?pdfs.map(f=>{const a=articles.find(a=>a.resourceId===f.id);return <label key={f.id}><input type="checkbox" checked={selected.includes(f.id)} disabled={busy} onChange={()=>setSelected(s=>s.includes(f.id)?s.filter(id=>id!==f.id):[...s,f.id])}/><BookOpen size={15}/><span>{f.title||f.name}</span><small>{a?(f.hash&&a.sourceHash!==f.hash?'原文已变更':'已分析'):'未分析'}</small></label>;}):<p>先拖入相关论文 PDF，或从检索结果下载文献。</p>}</div>{pluginMode?<div className="lit-question"><label>研究问题（选填）<textarea rows={2} maxLength={3000} value={focus} onChange={e=>setFocus(e.target.value)} placeholder="例如：创新点是否依赖特定模型？"/></label><div><button type="button" className="academic-primary" disabled={!selection.selectedIds.length} onClick={handOffLiterature}>{focus.trim()?'交给宿主回答':'交给宿主分析'}</button></div><small>选择范围也可筛选下方已保存的分析。</small></div>:<div className="lit-question"><label>向所选文献提问<textarea rows={2} maxLength={3000} value={focus} disabled={busy} onChange={e=>setFocus(e.target.value)} placeholder="例如：创新点是否依赖特定模型？哪些数据集可以复用？"/></label><div><select aria-label="文献阅读模型" value={model} disabled={busy} onChange={e=>setModel(e.target.value)}><option value="">使用默认助手模型</option>{models.map(m=><option key={m.id} value={m.id}>{m.label}</option>)}</select>{busy?<button className="academic-secondary" onClick={()=>abort.current?.abort()}><Square size={13}/>停止</button>:<><button className="academic-primary" disabled={!!askReason} title={askReason||"调用所选模型回答；仅发送已选文献的相关材料"} aria-describedby="lit-action-help" onClick={()=>void ask()}>基于已有内容回答</button><button className="academic-secondary" disabled={!!readReason} title={readReason||"调用所选模型分析未读或原文版本已变化的文献"} aria-describedby="lit-action-help" onClick={()=>void run()}><Play size={14}/>分析未读或已变更文献</button><button className="academic-secondary" disabled={reading||!selection.selectedIds.length||!analysis||remote?.running} title="调用所选模型重新读取所有已选文献，将更新其分析记录" onClick={()=>void run(true)}>重新阅读全文分析</button></>}</div><p id="lit-action-help" className="lit-action-help">{busy?"任务执行中；停止会保留已完成的分析。":askReason||"回答与分析按钮会调用上方所选模型；浏览、筛选和导出不会调用模型。"}{!busy&&selection.selectedIds.length>0&&readReason&&<span> · {readReason}</span>}</p><small>普通提问复用已有分析与本地全文检索片段，不更新文献分析。首次分析或明确重新分析才发送全文；重读会更新该篇分析。</small></div>}</div>
 {remote?.running&&!busy&&<div className="lit-status" role="status"><span className="lit-pulse"/>后台正在{remote.phase==='extracting'?'提取全文':remote.phase==='saving'?'保存结果':'阅读'}：{remote.filename||'所选文献'} · 已完成的分析会自动显示</div>}
 {reading&&<div className="lit-status" role="status">正在载入文献分析…</div>}
 {(status||error)&&<div className={`lit-status ${error?'error':''}`} role={error?'alert':'status'}>{busy&&<span className="lit-pulse"/>}{error||status}{error&&<button disabled={busy||reading} onClick={()=>void load()}>重新载入分析</button>}</div>}
 {answer&&<section className="lit-answer" aria-label="文献问答结果"><h4>文献问答</h4><div style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{answer.answer}</div><small>已保存：{answer.path}</small></section>}
 {!articles.length?analysis&&!reading&&<div className="lit-analysis-empty"><BookOpen size={30}/><h4>暂无文献分析</h4><p>{pluginMode?'选择文献后可交给宿主分析。':'选中文献开始分析后，可以查看对比表和候选研究方向。'}</p></div>:<><div className="lit-result-bar"><nav aria-label="文献分析视图"><button aria-pressed={view==='table'} onClick={()=>setView('table')}><Table2 size={15}/>文献对比</button><button aria-pressed={view==='directions'} onClick={()=>setView('directions')}>研究方向<span>{shown.reduce((s,a)=>s+a.directions.length,0)}</span></button></nav><small>{`当前 ${shown.length} / ${filteredArticles.length} 篇 · 每页 5 篇`}</small></div>
 {filteredArticles.length>5&&<div className="lit-result-pagination"><span>按文献编号排序</span><button aria-label="上一页分析" disabled={currentPage===0} onClick={()=>{setArticlePage(currentPage-1);setDirectionLimit(3);}}>上一页</button><span>{currentPage+1} / {resultPages}</span><button aria-label="下一页分析" disabled={currentPage>=resultPages-1} onClick={()=>{setArticlePage(currentPage+1);setDirectionLimit(3);}}>下一页</button></div>}
 {shown.length===0?<div className="lit-no-data">所选文献尚未分析。</div>:view==='table'?<div className="lit-table-scroll" role="region" aria-label="文献对比表" tabIndex={0}><table><thead><tr><th>论文 / 来源</th>{Object.entries(ANALYSIS_FIELDS).map(([k,v])=><th key={k}>{v}</th>)}</tr></thead><tbody>{shown.map(a=><tr key={a.resourceId}><th><strong>{a.title}</strong><small>{a.filename}</small><small>{a.pageCount} 页 · {a.model}</small><small>{prettyDate(a.analyzedAt)}</small></th>{Object.keys(ANALYSIS_FIELDS).map(key=><td key={key}>{a.facts.filter(f=>f.field===key).slice(0,3).map(f=><button className={`lit-fact ${f.verified?'':'unverified'}`} key={f.id} onClick={()=>setEvidence([{article:a,fact:f}])}><span>{f.value}</span><small>{f.verified?<Check size={11}/>:null}PDF p.{f.page} · {f.verified?'引用已匹配':'待核对'}</small></button>)}{a.facts.filter(f=>f.field===key).length>3&&<button className="lit-more-facts" onClick={()=>setEvidence(a.facts.filter(f=>f.field===key).map(fact=>({article:a,fact})))}>查看全部 {a.facts.filter(f=>f.field===key).length} 条</button>}{!a.facts.some(f=>f.field===key)&&<span className="lit-unspecified">未提取到明确说明</span>}</td>)}</tr>)}</tbody></table></div>:<div className="lit-directions">{directions.slice(0,directionLimit).map(({a,d,i})=><article key={d.id}><header><span>{String(i+1).padStart(2,'0')}</span><small>候选方向 · 模型推断 · 尚待查新</small></header><h4>{d.question}</h4><p>{d.rationale}</p><div className="lit-experiment"><strong>最小验证实验</strong><p>{d.experiment}</p></div><footer><button onClick={()=>setEvidence(a.facts.filter(f=>d.factIds.includes(f.id)).map(fact=>({article:a,fact})))}>查看 {d.factIds.length} 条依据<ArrowUpRight size={13}/></button><button disabled={!!recording} onClick={()=>void record(a,d)}>{recording===d.id?'记录中…':'记录为选题线索'}</button></footer><small className="lit-direction-source">来源：{a.title}</small></article>)}{directions.length>directionLimit&&<button className="lit-more-directions academic-secondary" onClick={()=>setDirectionLimit(n=>n+3)}>再显示 3 个方向（共 {directions.length} 个）</button>}{!shown.some(a=>a.directions.length)&&<p>本次分析没有生成有依据的候选方向。</p>}</div>}
 <p className="lit-footnote">创新点为作者主张；“引用已匹配”只表示原文文字与页码匹配。</p></>}
 {active&&evidence.length>0&&<HubDialog title="原文证据" onClose={()=>setEvidence([])}><div className="lit-analysis-evidence">{evidence.map(({article:a,fact:f})=><article key={a.resourceId+f.id}><small>{ANALYSIS_FIELDS[f.field]} · {f.verified?'引用已匹配':'引用待核对'}</small><h5>{f.value}</h5><blockquote>{f.quote}</blockquote><p>{a.title}</p><p>分析于 {prettyDate(a.analyzedAt)} · 原文版本 {a.sourceHash.slice(0,12)}{files.find(f=>f.id===a.resourceId)?.hash!==a.sourceHash?' · 请核对当前文件版本':''}</p><a href={`/api/workspace/resources/${a.resourceId}/raw#page=${f.page}`} target="_blank" rel="noreferrer">打开原文 · PDF 第 {f.page} 页<ArrowUpRight size={13}/></a></article>)}</div></HubDialog>}
 </section>;
}
