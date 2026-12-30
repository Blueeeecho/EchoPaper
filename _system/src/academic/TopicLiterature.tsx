import {lazy,Suspense,useEffect,useState} from 'react';
import {Files,Search} from 'lucide-react';
import type {ResearchTopic,WorkspaceOverview,ResourcePage,Resource} from '../../shared/workspace-types';
import {api} from '../api';
import {PaperCardModal,ResourceReader} from './ReadingPanels';
import {BatchEnrichButton,BatchEnrichProgress,useBatchEnrich} from './BatchEnrichBar';
import {ProcessingControls,useReadingProcessing} from './ReadingProcessing';
import ReferenceList from './ReferenceList';
import {PdfImportButton,PdfImportFeedback,type PdfImporter} from './PdfImport';
import {resourceGroup} from '../../shared/resource-kind';

const LiteratureAnalysisPanel=lazy(()=>import('./LiteratureAnalysisPanel'));
const LiteratureSearchPane=lazy(()=>import('./LiteratureSearchPane'));
const TopicKnowledgeGraph=lazy(()=>import('./TopicKnowledgeGraph'));

export default function TopicLiterature({topic,overview,onRefresh,onError,starred,onToggleStar,starDisabled,priorityUnavailable,onRetryPriority,onFiles,onOpenPaper,onOpenTopicNote,importer,onReaderGuard}:{topic:ResearchTopic;overview?:WorkspaceOverview;onRefresh:()=>Promise<void>;onError:(s:string)=>void;starred?:Set<string>;onToggleStar?:(file:Resource)=>void;starDisabled?:boolean;priorityUnavailable?:boolean;onRetryPriority?:()=>void;onFiles?:(files:Resource[])=>void;onOpenPaper:(file:Resource,page?:number)=>void;onOpenTopicNote?:(file:Resource)=>void;importer:PdfImporter;onReaderGuard?:(guard:(()=>Promise<boolean>)|undefined)=>void}){
 const [message,setMessage]=useState(''),[resources,setResources]=useState<ResourcePage>(),[workspaceView,setWorkspaceView]=useState<'collect'|'notes'|'analyze'|'graph'|'search'>('collect'),[reading,setReading]=useState<Resource>(),[inspected,setInspected]=useState<Resource>();
 const [resourceError,setResourceError]=useState(''),[retry,setRetry]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();
  setResourceError('');
  void api<ResourcePage>(`/api/workspace/resources?topicId=${encodeURIComponent(topic.id)}&limit=1000&deduplicate=true`,{signal:controller.signal,timeoutMs:30000})
   .then(value=>{if(!controller.signal.aborted)setResources(value);})
   .catch((error:Error)=>{if(!controller.signal.aborted)setResourceError(error.message);});
  return()=>controller.abort();
 },[topic.id,topic.revision,topic.resourceIds.join(','),retry]);
 useEffect(()=>{if(importer.busy)setWorkspaceView('collect');},[importer.busy]);
 const linkedIds=new Set(topic.resourceIds);
 const files=(resources?.resources||overview?.resources||[]).filter(r=>linkedIds.has(r.id)),roots=resources?.roots||overview?.roots||[];
 const loadingResources=!resources&&!resourceError&&topic.resourceIds.length>0;
 useEffect(()=>{onFiles?.(files);},[resources,topic.revision,topic.resourceIds.join(',')]);
 function openNote(file:Resource){const source=roots.find(root=>root.id===file.rootId);if(onOpenTopicNote&&source?.path.replace(/\\/g,'/').endsWith(`/workspace/research-notes/${topic.id}/课题笔记`))onOpenTopicNote(file);else setReading(file);}
 const papers=files.filter(f=>f.kind==='file'&&resourceGroup(f.name)==='paper'),notes=files.filter(f=>f.kind!=='file'||resourceGroup(f.name)!=='paper');
 const batchEnrich=useBatchEnrich(papers,{
  onPaperUpdated:next=>{
   setResources(prev=>prev?{...prev,resources:prev.resources.map(r=>r.id===next.id?next:r)}:prev);
   setInspected(cur=>cur?.id===next.id?next:cur);
  },
  onFinished:async()=>{setRetry(v=>v+1);await onRefresh().catch(()=>{});},
  onError,
 });
 const processing=useReadingProcessing(papers.map(paper=>paper.id));
 const [searchOpened,setSearchOpened]=useState(false);
 const [analysisOpened,setAnalysisOpened]=useState(false);
 return <section className="topic-literature">
 <header className="topic-literature-head">
  <nav className="topic-literature-tabs" aria-label="文献工作区视图">
   <button aria-pressed={workspaceView==='collect'} onClick={()=>setWorkspaceView('collect')}>文献<span>{papers.length}</span></button>
   <button aria-pressed={workspaceView==='notes'} onClick={()=>setWorkspaceView('notes')}>笔记与整理<span>{notes.length}</span></button>
   <button aria-pressed={workspaceView==='graph'} onClick={()=>setWorkspaceView('graph')}>知识关系图</button>
   <button aria-pressed={workspaceView==='analyze'} onClick={()=>{setAnalysisOpened(true);setWorkspaceView('analyze');}}>文献分析</button>
   <button aria-pressed={workspaceView==='search'} onClick={()=>{setSearchOpened(true);setWorkspaceView('search');}}><Search size={13}/>在线检索与导入</button>
  </nav>
  <div className="topic-literature-actions" hidden={workspaceView!=='collect'}>
   {papers.length>0&&<BatchEnrichButton enrich={batchEnrich} disabled={importer.busy}/>}
   <PdfImportButton importer={importer}/>
  </div>
 </header>
 <PdfImportFeedback importer={importer} showDestination={workspaceView==='collect'&&papers.length===0}/>
 {message&&<p role="status" className="topic-literature-message">{message}</p>}
 {resourceError&&<div role="alert" className="academic-inline-error">文献列表读取失败。{resourceError}<button onClick={()=>setRetry(value=>value+1)}>重试</button></div>}
 {workspaceView==='collect'&&(priorityUnavailable||resources?.priorityUnavailable&&starDisabled)&&<div role="status" className="academic-inline-error">重点文献标记暂不可用。<button onClick={()=>{onRetryPriority?.();setRetry(value=>value+1);}}>重新读取</button></div>}
 <div hidden={workspaceView!=='collect'}>
  <BatchEnrichProgress enrich={batchEnrich}/>
  <ProcessingControls processing={processing} resourceIds={papers.map(paper=>paper.id)}/>
  {papers.length>0?<ReferenceList topicId={topic.id} processing={processing} files={papers} onOpen={onOpenPaper} onDetails={setInspected} starred={starred} onToggleStar={onToggleStar} starDisabled={starDisabled}/>:loadingResources?<p role="status" className="topic-literature-message">正在读取文献…</p>:!resourceError&&<div className="topic-literature-empty"><Files size={26}/><strong>把论文 PDF 拖到这里</strong><p>也可点击“添加 PDF”，或通过“在线检索与导入”按标题或 DOI 查找文献。</p></div>}
 </div>
 <div hidden={workspaceView!=='notes'}>
  {notes.length>0?<ReferenceList topicId={topic.id} files={notes} onOpen={openNote} variant="notes"/>:<div className="topic-literature-empty"><Files size={26}/><strong>还没有笔记或整理文档</strong><p>阅读时写的笔记保存在每篇文献的阅读器中；Markdown 笔记、AI 分析报告和 .bib 等关联到本课题后会出现在这里。</p></div>}
 </div>
 <Suspense fallback={<p role="status" className="topic-literature-message">正在打开文献工具…</p>}>
 {searchOpened&&<div hidden={workspaceView!=='search'}>
  <LiteratureSearchPane key={topic.id} onOpen={onOpenPaper} topic={topic} disabled={importer.busy} onImported={onRefresh} onError={onError} onStatus={setMessage}/>
 </div>}
 {analysisOpened&&<div hidden={workspaceView!=='analyze'}><LiteratureAnalysisPanel active={workspaceView==='analyze'} key={topic.id} topic={topic} files={papers} onError={onError} onRefresh={onRefresh}/></div>}
 {workspaceView==='graph'&&<TopicKnowledgeGraph key={topic.id} topicId={topic.id} revision={topic.revision}/>}
 </Suspense>
 {reading&&<ResourceReader key={reading.id} resource={reading} initialPage={reading.searchMatch?.page} onGuardChange={onReaderGuard} onClose={()=>setReading(undefined)}/>}
 {inspected&&<PaperCardModal
  resource={inspected}
  onClose={()=>setInspected(undefined)}
  onOpenReader={onOpenPaper}
  onUpdated={next=>{setInspected(next);setResources(prev=>prev?{...prev,resources:prev.resources.map(r=>r.id===next.id?next:r)}:prev);setRetry(v=>v+1);void onRefresh().catch(()=>{});}}
  onError={onError}
 />}
 </section>;
}
