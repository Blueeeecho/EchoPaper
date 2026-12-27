import {lazy,Suspense,useState} from 'react';
import {ArrowRight,ArrowUpRight,BookOpen,CalendarDays,CheckCircle2,FileText,FolderOpen,NotebookPen,Bookmark} from 'lucide-react';
import {RESEARCH_STAGES,type WorkspaceOverview} from '../../shared/workspace-types';
import {STAGE_LABELS,type Project} from '../../shared/types';
import {prettyDate} from '../api';
import ContinueReading from './ContinueReading';
import ViewBoundary from './ViewBoundary';
import {continueResearch,researchContextKey} from './researchContext';
import {readSession,workspaceSessionKey} from '../workspaceSession';
import {calendarWorkPath,resumeWork,todayWork,upcomingPaperDeadlines} from './todayWork';
import ResearchSurface from './ResearchSurface';
import './research-launch.css';

const workViews={
 writing:'论文写作',reviews:'审稿与回复',submissions:'投稿快照',history:'版本记录',settings:'论文设置',backups:'备份与恢复',
};
const dayLabel=new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric',timeZone:'Asia/Shanghai'});
const weekdayLabel=new Intl.DateTimeFormat('zh-CN',{weekday:'short',timeZone:'Asia/Shanghai'});
const ConferenceCountdown=lazy(()=>import('./ConferenceCountdown'));

export default function ResearchLaunch({overview,papers,loading,onNavigate,registerGuard}:{overview?:WorkspaceOverview;papers:Project[];loading:boolean;onNavigate:(path:string)=>void;registerGuard?:(guard:(()=>Promise<boolean>)|undefined)=>void}){
 const [showConferences,setShowConferences]=useState(false);
 const topics=(overview?.topics||[]).filter(topic=>!topic.archived).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
 const work=todayWork(topics);
 const today=new Date(work.day+'T12:00:00Z');
 const resume=resumeWork(papers,readSession(workspaceSessionKey));
 const rememberedId=readSession<{topicId?:string}>(researchContextKey)?.topicId;
 const remembered=topics.find(topic=>topic.id===rememberedId);
 const orderedTopics=remembered?[remembered,...topics.filter(topic=>topic!==remembered)]:topics;
 const recentTopic=orderedTopics[0];
 const resumePath=resume?.path||(recentTopic?'/topics?topic='+encodeURIComponent(recentTopic.id):'/topics');
 const resumeTitle=resume?resume.paper.title:recentTopic?.title;
 const resumeWriting=resume&&resume.view!=='writing'?'/papers/'+encodeURIComponent(resume.paper.id)+'/writing':undefined;
 const resumeAction=resume?(resume.view==='writing'?'继续写作':workViews[resume.view]):'打开课题';
 const resumeInfo=resume&&(resume.view==='writing'&&resume.file?resume.file:STAGE_LABELS[resume.paper.stage]+' · '+prettyDate(resume.paper.lastEditedAt||resume.paper.updatedAt));
 const calendarPath='/progress?day='+work.day;
 const recent=papers.filter(paper=>!paper.archived&&!paper.trashed&&paper.id!==resume?.paper.id)
  .sort((a,b)=>(b.lastEditedAt||b.updatedAt).localeCompare(a.lastEditedAt||a.updatedAt)).slice(0,3);
 const deadlines=upcomingPaperDeadlines(papers);

 return <section className="academic-page academic-home research-launch">
  <header className="academic-home-intro">
   <h1>研究总览</h1>
   <time dateTime={work.day} title="北京时间"><CalendarDays size={15}/>{dayLabel.format(today)} <span>{weekdayLabel.format(today)}</span></time>
  </header>

  {loading?<p className="research-quiet-message" role="status">正在读取工作台…</p>:<>
   <div className="research-overview-grid">
    <div className="home-main-column">
     {overview&&!resumeTitle&&<section className="today-resume home-welcome" aria-label="开始研究">
      <ResearchSurface/>
      <span className="home-resume-label"><FolderOpen size={16}/>研究课题</span>
      <h2>建立第一个课题</h2>
      <p className="home-resume-info">把文献、实验记录和论文收在一起。</p>
      <div className="home-resume-actions">
       <button className="home-resume-open" onClick={()=>onNavigate('/topics')}>进入课题<ArrowRight size={16}/></button>
      </div>
     </section>}
     {resumeTitle&&<section className="today-resume" aria-label="继续工作">
      <ResearchSurface/>
      <span className="home-resume-label"><Bookmark size={15} aria-hidden="true"/>{resume?(resume.restored?'上次打开':'最近编辑'):remembered?'上次课题':'最近课题'}</span>
      <h2 title={resumeTitle}>{resumeTitle}</h2>
      {resumeInfo&&<p className="home-resume-info"><FileText size={14}/><span title={resumeInfo}>{resumeInfo}</span></p>}
      <div className="home-resume-actions">
       <button className="home-resume-open" onClick={()=>onNavigate(resumePath)} aria-label={resumeAction+' · '+resumeTitle}>
        {resumeAction}<ArrowRight size={16}/>
       </button>
       {resumeWriting&&<button className="home-direct-write" onClick={()=>onNavigate(resumeWriting)}>继续写作<ArrowRight size={14}/></button>}
      </div>
     </section>}

     {overview&&resumeTitle&&<section className="research-projects" aria-label="当前课题和近期进展">
      <header className="academic-section-title">
       <h2>当前课题 <span>{topics.length}</span></h2>
       <button onClick={()=>onNavigate('/topics')}>全部课题<ArrowUpRight size={13}/></button>
      </header>
      {topics.length?<ul className="research-project-list">
       {orderedTopics.slice(0,4).map(topic=>{
        const latest=topic.progressEntries?.filter(entry=>!entry.supersededBy&&entry.kind!=='task').at(-1);
        const nextStep=latest?.nextStep?.trim();
        const query='?topic='+encodeURIComponent(topic.id);
        const topicPath='/topics'+query;
        const next=continueResearch(topic,papers);
        const action=topic.stage==='experiments'||topic.stage==='results'?'实验与结果':topic.stage==='writing'?next.label:'打开课题';
        return <li key={topic.id}>
         <article data-stage={topic.stage}>
          <header>
           <span className="home-topic-stage"><FolderOpen size={18} aria-hidden="true"/>{topic.stage?RESEARCH_STAGES[topic.stage]:'研究课题'}</span>
           <button onClick={()=>onNavigate(calendarWorkPath(topic.id,work.day))} aria-label={topic.title+'的今日进展'}><NotebookPen size={14}/>记录进展</button>
          </header>
          <h3><button className="home-topic-title" title={topic.title} onClick={()=>onNavigate(topicPath)}>{topic.title}</button></h3>
          {(nextStep||topic.description)&&<p className="home-topic-context" title={nextStep||topic.description}>{nextStep&&<strong>下一步</strong>}{nextStep||topic.description}</p>}
          <footer>
           <button onClick={()=>onNavigate('/library'+query)} aria-label={topic.title+'的资料库，'+topic.resourceIds.length+' 份资料'}><BookOpen size={14}/>{topic.resourceIds.length} 份资料</button>
           {topic.paperIds.length>0&&<small>{topic.paperIds.length} 篇论文</small>}
           <button className="home-topic-action" onClick={()=>onNavigate(next.path)} aria-label={action+' · '+topic.title}>{action}<ArrowRight size={14}/></button>
          </footer>
         </article>
        </li>;
       })}
      </ul>:<div className="research-start">
       <div><h3>还没有研究课题</h3><p>建立课题后，可以在这里打开相关资料、记录进展和继续实验。</p></div>
       <button className="academic-primary" onClick={()=>onNavigate('/topics')}>进入课题<ArrowRight size={14}/></button>
      </div>}
      {work.records.length>0&&<section className="home-recent-progress">
       <header className="academic-section-title"><h2>最近进展</h2></header>
       <div className="research-recent-logs">{work.records.slice(0,2).map(entry=><button key={entry.entryId} onClick={()=>onNavigate(calendarWorkPath(entry.topicId,entry.day))}>
        <span>{entry.topicTitle}<time dateTime={entry.day}>{entry.day.slice(5).replace('-','/')}</time></span><p>{entry.headline.length>90?entry.headline.slice(0,90)+'…':entry.headline}</p>
       </button>)}</div>
      </section>}
     </section>}
    </div>

    <aside className="research-reference-column" aria-label="今日工作与最近文献">
     <section className="research-today">
      <header className="academic-section-title">
       <h2>今日工作</h2>
       <button onClick={()=>onNavigate(calendarPath)}>工作日历<ArrowUpRight size={13}/></button>
      </header>
      <div className="home-agenda">
       {overview&&(work.tasks.length>0?<section className="today-tasks">
        <h3>待办 <span>{work.tasks.length}</span></h3>
        <ul>{work.tasks.slice(0,3).map(task=><li key={task.topicId+':'+task.id}>
         <button onClick={()=>onNavigate(calendarWorkPath(task.topicId,task.day))}>
          <span className="today-task-dot" aria-hidden="true"/><span><strong>{task.text}</strong><small>{task.topicTitle}</small></span><ArrowUpRight size={14}/>
         </button>
        </li>)}</ul>
        {work.tasks.length>3&&<button className="today-more" onClick={()=>onNavigate(calendarPath)}>查看全部待办<ArrowRight size={14}/></button>}
       </section>:<p className="home-tasks-clear"><CheckCircle2 size={16}/>今天暂无待办</p>)}
       {deadlines.length>0&&<section className="today-deadlines">
        <h3>投稿截止 <span>北京时间</span></h3>
        <ul>{deadlines.map(item=>{
         const title=item.paper.title;
         const [date,clock]=item.label.split(' ');
         const [year,month,day]=date.split('-');
         return <li key={item.paper.id}>
          <button onClick={()=>onNavigate('/papers/'+encodeURIComponent(item.paper.id)+'/settings')} title={title} aria-label={title+'，投稿截止 '+item.label+' 北京时间'}>
           <time dateTime={item.at} className="home-deadline-date"><span>{Number(month)}月</span><b>{day}</b></time>
           <strong>{title}</strong>
           <span className="home-deadline-clock">{year} · {clock}</span>
          </button>
          <a href={item.sourceUrl} target="_blank" rel="noreferrer" aria-label={'查看来源 · '+title}>查看来源<ArrowUpRight size={12}/></a>
         </li>;
        })}</ul>
       </section>}
      </div>
     </section>
     <ContinueReading onNavigate={onNavigate} registerGuard={registerGuard}/>
     {recent.length>0&&<section className="research-writing-recent">
      <header className="academic-section-title"><h2>近期论文</h2><button onClick={()=>onNavigate('/papers')}>全部论文<ArrowUpRight size={13}/></button></header>
      {recent.map(paper=><button className="academic-recent-item" key={paper.id} onClick={()=>onNavigate('/papers/'+encodeURIComponent(paper.id)+'/writing')}>
       <FileText size={16}/><span><strong title={paper.title}>{paper.title}</strong><small>{STAGE_LABELS[paper.stage]} · {prettyDate(paper.lastEditedAt||paper.updatedAt)}</small></span><ArrowUpRight size={14}/>
      </button>)}
     </section>}
    </aside>
   </div>
   <details className="research-conferences" onToggle={event=>setShowConferences(event.currentTarget.open)}>
    <summary>会议与投稿时间线</summary>
    {showConferences&&<ViewBoundary fallback={<p className="research-quiet-message" role="alert">会议面板暂时无法打开。请刷新页面后重试。</p>}>
     <Suspense fallback={<p className="research-quiet-message" role="status">正在打开会议面板…</p>}><ConferenceCountdown papers={papers}/></Suspense>
    </ViewBoundary>}
   </details>
  </>}
 </section>;
}
