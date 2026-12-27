import {useEffect,useState} from 'react';
import {ArrowUpRight,FileText,FolderOpen} from 'lucide-react';
import type {FileEntry,Project} from '../../shared/types';
import {safeWorkFile} from '../../shared/research-targets';
import {api} from '../api';
import HubDialog from './HubDialog';
import {academicPath,type PaperEvidenceIntent} from './navigation';

type Props={
 intent:PaperEvidenceIntent; title:string; paperIds:string[];
 onNavigate:(path:string)=>void; onClose:()=>void;
};

export function EvidenceDestination({intent,title,paperIds,onNavigate,onClose}:Props){
 const [papers,setPapers]=useState<Project[]>();
 const [chosen,setChosen]=useState('');
 const [files,setFiles]=useState<{paper:string;paths:string[]}>();
 const [error,setError]=useState('');
 const [attempt,setAttempt]=useState(0);
 const paper=papers?.find(p=>p.id===chosen)??(papers?.length===1?papers[0]:undefined);
 const paths=files?.paper===paper?.id?files?.paths:undefined;
 useEffect(()=>{
  const controller=new AbortController();
  setError('');
  void api<{projects:Project[]}>('/api/projects',{signal:controller.signal}).then(result=>{
   if(controller.signal.aborted)return;
   const linked=result.projects.filter(p=>!p.archived&&!p.trashed&&paperIds.includes(p.id));
   setPapers(linked);
  }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
  return()=>controller.abort();
 },[paperIds,attempt]);
 useEffect(()=>{
  if(!paper)return;
  const controller=new AbortController();
  setError('');setFiles(undefined);
  void api<{files:FileEntry[]}>('/api/projects/'+encodeURIComponent(paper.id)+'/files',{signal:controller.signal}).then(result=>{
   if(controller.signal.aborted)return;
   const mains=new Set(paper.targets.map(t=>t.main));
   const available=result.files.filter(f=>f.type==='file'&&safeWorkFile(f.path)&&f.path.startsWith('manuscript/')&&!/\/00_core\.tex$/i.test(f.path)&&/\.(?:tex|md|txt)$/i.test(f.path))
    .map(f=>f.path).sort((a,b)=>Number(mains.has(b))-Number(mains.has(a))||a.localeCompare(b));
   setFiles({paper:paper.id,paths:available});
  }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
  return()=>controller.abort();
 },[paper]);
 return <HubDialog title="选择论文使用位置" onClose={onClose}>
  <div className="ep-destination">
   <p className="ep-destination-lead"><span>论文证据 · v{intent.revision}</span><strong>{title}</strong></p>
   {papers&&papers.length>1&&<label>关联论文<select aria-label="选择关联论文" value={chosen} onChange={e=>setChosen(e.target.value)}>
    <option value="">选择一篇论文…</option>
    {papers.map(p=><option value={p.id} key={p.id}>{p.title||p.id} · {p.id}</option>)}
   </select></label>}
   {error?<p role="alert">{error} <button type="button" className="academic-secondary" onClick={()=>{setFiles(undefined);setPapers(undefined);setAttempt(n=>n+1);}}>重试</button></p>
    :!papers||paper&&!paths?<p role="status">正在读取论文…</p>
    :!papers.length?<><p>课题还没有可用的论文。</p><button className="academic-primary" onClick={()=>onNavigate(academicPath({section:'topics',topicId:intent.topicId}))}>前往课题关联论文 <ArrowUpRight size={14}/></button></>
    :paper&&paths&&<>
     {papers.length===1&&<h3><FolderOpen size={15}/>{paper.title||paper.id}</h3>}
     {paths.length?<><p>打开正文文件后，核对用途和位置再保存关联。</p>
      <div className="ep-file-targets">{paths.map(file=><button key={file} type="button" onClick={()=>onNavigate(academicPath({section:'papers',paperId:paper.id,paperView:'writing',paperFile:file,paperEvidence:intent}))}>
       <FileText size={15}/><span>{file.slice('manuscript/'.length)}</span>{paper.targets.some(t=>t.main===file)&&<small>编译入口</small>}<ArrowUpRight size={14}/>
      </button>)}</div></>:<p>没有可用的正文文件。请先在写作区核对稿件。</p>}
    </>}
  </div>
 </HubDialog>;
}
