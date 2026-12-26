import {useEffect,useState} from 'react';
import {api} from '../api';
import {portableWorkspace} from '../workspaceScope';
import type {ResearchTopic} from '../../shared/workspace-types';

export default function PaperOwnerSelect({value,onChange}:{value:string;onChange:(id:string)=>void}) {
  const [topics,setTopics]=useState<ResearchTopic[]>([]);
  const [error,setError]=useState('');
  useEffect(()=>{
    if(!portableWorkspace) return;
    const controller = new AbortController();
    void api<{topics:ResearchTopic[]}>('/api/workspace/topics',{signal:controller.signal})
      .then(result=>setTopics(result.topics.filter(t=>!t.archived)))
      .catch(err=>{if(!controller.signal.aborted)setError(err.message);});
    return ()=>controller.abort();
  },[]);
  if (!portableWorkspace) return null;
  return <label><span>所属科研项目</span>
    <select value={value} onChange={e=>onChange(e.target.value)}>
      <option value="">用论文标题新建科研项目</option>
      {value&&!topics.some(t=>t.id===value)&&<option value={value}>当前项目</option>}
      {topics.map(t=><option key={t.id} value={t.id}>{t.title}</option>)}
    </select>
    {error&&<small role="alert">{error}</small>}
  </label>;
}
