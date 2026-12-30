import {lazy,Suspense,useCallback,useEffect,useRef,useState} from 'react';
import {ArrowRight,CircleAlert,FileText,LoaderCircle,Plus,Presentation,RefreshCw,Search,ChevronRight} from 'lucide-react';
import {api,json,prettyDate} from '../api';
import type {PresentationFile,PresentationSummary} from '../../shared/presentation-types';
import type {ResearchTopic,Resource,ResourcePage,SourceRoot} from '../../shared/workspace-types';
import type {Project} from '../../shared/types';
import {resourceLocation} from '../../shared/resource-order';
import {readList,useListMemory} from './directoryVisit';
import {paperPresentations} from './paperPresentationEntry';
import {Dialog,activeStatuses,jobLabels,languageLabels,statusLabels,usePresentationStyles} from './presentationUi';
import {templateCoverUrl} from './templateCover';
import './presentations.css';

const PresentationEditor=lazy(()=>import('./Presentations'));

export interface PresentationWorkspaceProps {
  presentationId?:string;
  directoryRevision?:number;
  paperId?:string;
  topic?:Pick<ResearchTopic,'id'|'title'>;
  sourceResourceIds?:string[];
  selectedResources?:Resource[];
  initialStyleId?:string;
  initialStyleVersion?:string;
  onNavigate:(path:string)=>void;
  onDirtyGuard?:(guard:(()=>Promise<boolean>)|undefined)=>void;
  onError?:(message:string)=>void;
}
type DirectorySnapshot={presentations:PresentationSummary[];unavailable?:string[]};
type AttachmentWarning={id:string;message:string};
const titleKey=(item:PresentationSummary)=>item.title.trim().replace(/\s+/g,' ').toLocaleLowerCase();
const needsAttention=(item:PresentationSummary)=>item.latestJob?.status==='failed'||item.latestJob?.status==='interrupted';
const editorPath=(id:string,paperId?:string)=>`/presentations/${encodeURIComponent(id)}${paperId?`?paper=${encodeURIComponent(paperId)}`:''}`;

export default function PresentationWorkspace(props:PresentationWorkspaceProps){
  const warning=useRef<AttachmentWarning>(undefined);
  const takeAttachmentWarning=useCallback((id:string)=>{
    if(warning.current?.id!==id)return;
    const message=warning.current.message;
    warning.current=undefined;
    return message;
  },[]);
  if(props.presentationId)return <Suspense fallback={<section className="presentations-root"><div className="presentation-loading" role="status"><LoaderCircle className="presentation-spin"/>正在打开演示编辑器…</div></section>}>
    <PresentationEditor key={props.presentationId} presentationId={props.presentationId} paperId={props.paperId}
      onNavigate={props.onNavigate} onError={props.onError} onDirtyGuard={props.onDirtyGuard} takeAttachmentWarning={takeAttachmentWarning}/>
  </Suspense>;
  return <PresentationDirectory {...props} onAttachmentWarning={next=>{warning.current=next;}}/>;
}

function PresentationDirectory({
  directoryRevision=0,paperId,topic,sourceResourceIds,selectedResources,initialStyleId,initialStyleVersion,
  onNavigate,onDirtyGuard,onError,onAttachmentWarning,
}: PresentationWorkspaceProps&{onAttachmentWarning:(warning:AttachmentWarning)=>void}){
  const [snapshot,setSnapshot]=useState<DirectorySnapshot>();
  const [reading,setReading]=useState(true);
  const [listError,setListError]=useState('');
  const [retry,setRetry]=useState(0);
  const [previous]=useState(()=>readList('presentations'));
  const [deckQuery,setDeckQuery]=useState(previous?.query??'');
  const [deckFilter,setDeckFilter]=useState(previous?.filter??'all');
  const directoryRoot=useRef<HTMLElement>(null);
  useListMemory('presentations',{paperId,query:deckQuery,filter:deckFilter},!!snapshot,directoryRoot);

  useEffect(()=>{
    const abort=new AbortController();
    setReading(true);
    setListError('');
    void api<DirectorySnapshot>('/api/presentations',{signal:abort.signal,timeoutMs:12000}).then(result=>{
      if(!abort.signal.aborted)setSnapshot(result);
    }).catch(error=>{
      if(!abort.signal.aborted)setListError(error.message);
    }).finally(()=>{
      if(!abort.signal.aborted)setReading(false);
    });
    return()=>abort.abort();
  },[directoryRevision,retry,paperId]);

  const [createOpen,setCreateOpen]=useState(false);
  const [createTitle,setCreateTitle]=useState('');
  const [createStyleKey,setCreateStyleKey]=useState('');
  const [createError,setCreateError]=useState('');
  const [creating,setCreating]=useState(false);
  const creatingRef=useRef(false);
  const mounted=useRef(false);
  const [paper,setPaper]=useState<Project>();
  const [paperError,setPaperError]=useState('');
  const [usePaper,setUsePaper]=useState(!!paperId);
  const currentPaper=paper?.id===paperId?paper:undefined;
  const {styles,readingStyles,styleError,retryStyles}=usePresentationStyles(createOpen);
  const creationStyle=createStyleKey?styles.find(item=>`${item.id}@${item.version}`===createStyleKey):styles[0];
  const [includedIds,setIncludedIds]=useState<string[]>([]);
  const [libraryLabels,setLibraryLabels]=useState<Map<string,Resource>>(new Map());
  const [libraryRoots,setLibraryRoots]=useState<SourceRoot[]>([]);
  const [resolving,setResolving]=useState(false);

  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    onDirtyGuard?.(async()=>{
      if(!creatingRef.current)return true;
      onError?.('正在新建演示，请等待创建完成。');
      return false;
    });
    return()=>onDirtyGuard?.(undefined);
  },[onDirtyGuard,onError]);

  useEffect(()=>{
    const abort=new AbortController();
    setPaper(undefined);setPaperError('');setCreateOpen(false);setCreateTitle('');setUsePaper(!!paperId);
    if(paperId)void api<Project>(`/api/projects/${encodeURIComponent(paperId)}`,{signal:abort.signal,timeoutMs:12000}).then(value=>{
      if(abort.signal.aborted)return;
      if(value.trashed||!value.targets.length)throw Error('该论文不可用或尚未配置主稿入口。');
      setPaper(value);
      setCreateTitle(title=>title||`${value.title} 汇报`.slice(0,200));
    }).catch(error=>{if(!abort.signal.aborted)setPaperError(error.message);});
    return()=>abort.abort();
  },[paperId]);

  useEffect(()=>{
    if(!sourceResourceIds?.length){setIncludedIds([]);setResolving(false);return;}
    const controller=new AbortController(),{signal}=controller;
    const labels=new Map((selectedResources??[]).map(resource=>[resource.id,resource]));
    const missing=sourceResourceIds.filter(id=>!labels.has(id));
    setIncludedIds(sourceResourceIds);setLibraryLabels(new Map(labels));setUsePaper(false);setCreateOpen(true);
    const first=labels.get(sourceResourceIds[0]);
    const title=sourceResourceIds.length===1&&first?`${first.title||first.name.replace(/\.pdf$/i,'')} 汇报`:'文献汇报';
    setCreateTitle(title.slice(0,200));
    setResolving(missing.length>0);
    const readLabels=async()=>{
      if(!missing.length){
        const result=await api<{roots:SourceRoot[]}>('/api/workspace/roots',{signal});
        if(!signal.aborted)setLibraryRoots(result.roots);
        return;
      }
      // Only a deep link or refresh needs these labels. Keep the URL bounded for long IDs.
      for(let i=0;i<missing.length;i+=80){
        const ids=missing.slice(i,i+80);
        const params=new URLSearchParams({ids:ids.join(','),limit:String(ids.length)});
        const page=await api<ResourcePage>('/api/workspace/resources?'+params,{signal});
        signal.throwIfAborted();
        if(i===0)setLibraryRoots(page.roots);
        for(const resource of page.resources)if(ids.includes(resource.id))labels.set(resource.id,resource);
      }
      setLibraryLabels(labels);
    };
    void readLabels().catch(error=>{
      if(!signal.aborted)setCreateError('文献名称或目录暂时无法读取。'+error.message);
    }).finally(()=>{if(!signal.aborted)setResolving(false);});
    return ()=>controller.abort();
  },[sourceResourceIds,selectedResources]);
  useEffect(()=>{
    if(!initialStyleId||!initialStyleVersion)return;
    setCreateStyleKey(`${initialStyleId}@${initialStyleVersion}`);
    setCreateOpen(true);
  },[initialStyleId,initialStyleVersion]);

  const canCreate=!resolving&&!!(createTitle.trim()&&creationStyle&&(!usePaper||currentPaper)&&(!sourceResourceIds?.length||includedIds.length));
  async function create(){
    if(creatingRef.current||!canCreate||!creationStyle)return;
    creatingRef.current=true;setCreating(true);setCreateError('');
    let next:PresentationFile|undefined;
    try{
      next=await api<PresentationFile>('/api/presentations',json('POST',{
        title:createTitle.trim(),styleId:creationStyle.id,styleVersion:creationStyle.version,
        ...(includedIds.length?{sourceResourceIds:includedIds}:{}),
        ...(currentPaper?{paperId:currentPaper.id}:topic?{topicId:topic.id}:{}),
      }));
      if(usePaper&&paperId&&!next.document.sources.some(source=>source.paperId===paperId)){
        try{
          await api(`/api/presentations/${encodeURIComponent(next.document.id)}/sources`,json('POST',{paperId,expectedHash:next.hash}));
        }catch(error){
          onAttachmentWarning({id:next.document.id,message:`演示已创建，论文材料接入失败。${error instanceof Error?error.message:''}可在整理材料中重试或上传主稿 PDF。`});
        }
      }
    }catch(error){
      if(mounted.current)setCreateError(error instanceof Error?error.message:'创建失败，请重试。');
    }finally{
      creatingRef.current=false;
      if(mounted.current)setCreating(false);
    }
    if(next&&mounted.current){
      setCreateOpen(false);
      onNavigate(editorPath(next.document.id,currentPaper?.id));
    }
  }
  function closeCreation(){
    setCreateOpen(false);
    if(sourceResourceIds?.length)onNavigate('/library');
  }
  const createButton=<button className="presentation-button primary" onClick={()=>{
    setUsePaper(!!paperId&&!paperError);setCreateError('');setCreateOpen(true);
  }}><Plus size={15}/>新建演示</button>;
  const visible=paperPresentations(snapshot?.presentations??[],paperId);
  const titleCounts=new Map<string,number>();
  for(const item of visible)titleCounts.set(titleKey(item),(titleCounts.get(titleKey(item))||0)+1);
  const words=deckQuery.trim().toLocaleLowerCase().split(/\s+/);
  const matches=visible.filter(item=>{
    if(deckFilter==='attention'&&!needsAttention(item))return false;
    if(deckFilter==='empty'&&item.slideCount)return false;
    const text=[item.title,item.paperId,item.id].join(' ').toLocaleLowerCase();
    return words.every(word=>text.includes(word));
  });
  const showFilters=!!snapshot&&(visible.length>0||!!deckQuery.trim()||deckFilter!=='all');
  return <section ref={directoryRoot} className="presentations-root presentation-directory">
    <header className="presentations-heading"><div><h1>{paperId?'制作论文汇报':'演示文稿'}</h1></div>
      {(visible.length>0||listError)&&<div className="presentation-heading-actions">{createButton}</div>}
    </header>
    {paperId&&<section className="presentation-paper-context"><FileText size={17}/><div>
      <h2>{currentPaper?.title||(paperError?'论文不可用':'正在读取论文…')}</h2>
      {paperError?<p role="alert">{paperError}</p>:currentPaper&&<p>主稿 {currentPaper.targets[0]?.main||'未设置主稿'}</p>}
      <div className="presentation-paper-actions"><button className="presentation-button" onClick={()=>onNavigate(`/papers/${encodeURIComponent(paperId)}/writing`)}>返回论文</button>
        <button className="presentation-button" onClick={()=>onNavigate('/presentations')}>全部汇报</button></div>
    </div></section>}
    {snapshot?.unavailable?.length?<p className="presentation-message" role="status">部分汇报记录无法读取，原文件已保留：{snapshot.unavailable.join('、')}</p>:null}
    {listError&&<div className="presentation-retry presentation-list-retry" role="alert">
      <span>{snapshot?'刷新演示列表失败，正在显示上次读取结果。':'演示列表读取失败。'}{listError}</span>
      <button className="presentation-button small" onClick={()=>setRetry(value=>value+1)}><RefreshCw size={13}/>重试列表</button>
    </div>}
    {reading&&!snapshot&&<div className="presentation-loading" role="status"><LoaderCircle className="presentation-spin"/>正在读取演示项目…</div>}
    {showFilters&&<div className="presentation-library">
      <div className="presentation-library-tools">
        <span className="presentation-library-label" role="status">{matches.length} 份演示{reading&&<small><LoaderCircle size={13} className="presentation-spin"/>正在刷新演示列表…</small>}</span>
        <label className="presentation-deck-search"><Search size={15}/>
          <input type="search" aria-label="搜索演示" value={deckQuery} placeholder="搜索标题、论文或编号" onChange={event=>setDeckQuery(event.target.value)}/>
        </label>
        <select aria-label="筛选演示" value={deckFilter} onChange={event=>setDeckFilter(event.target.value)}>
          <option value="all">全部演示</option>
          <option value="attention">失败或中断（{visible.filter(needsAttention).length}）</option>
          <option value="empty">暂无页面（{visible.filter(item=>!item.slideCount).length}）</option>
        </select>
      </div>
      {!matches.length&&<div className="presentation-no-results">没有匹配的演示
        <button className="presentation-button small" onClick={()=>{setDeckQuery('');setDeckFilter('all');}}>清除筛选</button>
      </div>}
      <div className="presentation-deck-grid" aria-busy={reading}>{matches.map(item=>{
        const last=item.latestJob;
        const duplicate=(titleCounts.get(titleKey(item))||0)>1;
        const active=last&&activeStatuses.includes(last.status);
        const action=needsAttention(item)?'查看原因':active?'查看进度':item.slideCount?'继续编辑':'继续准备';
        return <button className="presentation-deck-card" data-draft={!item.slideCount} key={item.id} title={item.title}
          onClick={()=>onNavigate(editorPath(item.id,paperId))}>
          <span className="deck-cover">
            <span>{needsAttention(item)?<CircleAlert size={16}/>:<Presentation size={16}/>}
              {item.slideCount?`${item.slideCount} 页`:'暂无页面'}</span>
            <strong>{item.title}</strong>
          </span>
          <span className="presentation-deck-info">
            <small>{[item.paperId,duplicate&&`编号 ${item.id.slice(-8)}`,languageLabels[item.language],prettyDate(item.updatedAt)].filter(Boolean).join(' · ')}</small>
            {last&&<small className={`presentation-deck-job ${last.status}`}>上次任务 · {jobLabels[last.kind]} · {statusLabels[last.status]}</small>}
          </span>
          <span className="presentation-deck-action">{action}<ChevronRight className="presentation-deck-arrow" size={15}/></span>
        </button>;
      })}</div>
    </div>}
    {snapshot&&!showFilters&&<div className="presentation-library-empty">
      {reading&&<p className="presentation-list-refresh" role="status"><LoaderCircle size={14} className="presentation-spin"/>正在刷新演示列表…</p>}
      <Presentation size={27}/>
      <h2>{paperId?'这篇论文还没有汇报':'还没有演示文稿'}</h2>
      <p>导入论文、文字或图片，确认大纲后生成可编辑的 PowerPoint。</p>
      {!listError&&createButton}
    </div>}
    {createOpen&&<Dialog title="新建演示文稿" error={createError} busy={creating} onClose={closeCreation}>
      <form onSubmit={event=>{event.preventDefault();void create();}}>
        <label className="presentation-field"><span>汇报标题</span><input data-initial-focus required maxLength={200} placeholder="例如：可信推理研究进展" value={createTitle} disabled={creating} onChange={event=>setCreateTitle(event.target.value)}/></label>
        {topic&&<p className="presentation-help">保存到项目「{topic.title}」的汇报文件夹。</p>}
        {!!sourceResourceIds?.length&&<fieldset className="presentation-library-selection"><legend>已选文献（{includedIds.length} 篇）</legend>
          {sourceResourceIds.map(id=>{
            const resource=libraryLabels.get(id);
            return <label className="presentation-checkbox" key={id}>
              <input type="checkbox" disabled={creating} checked={includedIds.includes(id)} onChange={event=>{
                const selected=event.target.checked;
                setIncludedIds(items=>selected?sourceResourceIds.filter(item=>item===id||items.includes(item)):items.filter(item=>item!==id));
              }}/>
              <span>{resource?.title||resource?.name||(resolving?'正在读取文献…':id)}<small>{resource&&resourceLocation(resource,libraryRoots)}{resource?.missing?' · 原文件失联':''}</small></span>
            </label>;
          })}
        </fieldset>}
        <div className="presentation-create-style">
          <label className="presentation-field"><span>PPT 模板</span>
            <select aria-label="新建演示模板" value={creationStyle?`${creationStyle.id}@${creationStyle.version}`:createStyleKey} disabled={creating||!styles.length} onChange={event=>setCreateStyleKey(event.target.value)}>
              {!creationStyle&&<option value={createStyleKey} disabled>请选择可用模板</option>}
              {styles.map(item=><option key={`${item.id}@${item.version}`} value={`${item.id}@${item.version}`}>{item.name} · v{item.version}</option>)}
            </select>
          </label>
          {creationStyle&&<div className="presentation-create-style-summary">
            {creationStyle.previewUrl&&<img src={templateCoverUrl(creationStyle)} alt={`${creationStyle.name} 模板封面预览`}/>}
            <p><strong>{creationStyle.name}</strong><small>中文 {creationStyle.chineseFont} · 英文 {creationStyle.englishFont}</small></p>
          </div>}
          {(styleError||!styles.length)&&<div className="presentation-retry" role={styleError?'alert':'status'}>
            <span>{readingStyles?'正在读取 PPT 模板…':styleError||'没有可用的 PPT 模板。'}</span>
            {!readingStyles&&<button type="button" className="presentation-button small" onClick={retryStyles}><RefreshCw size={13}/>重试模板</button>}
          </div>}
        </div>
        {paperId&&<label className="presentation-checkbox"><input type="checkbox" checked={usePaper} disabled={creating} onChange={event=>setUsePaper(event.target.checked)}/>
          <span>接入当前论文材料 <small>{paperError||(currentPaper?(currentPaper.targets[0]?.main||'未设置主稿'):'正在读取论文…')}</small></span>
        </label>}
        <footer><button type="button" className="presentation-button" disabled={creating} onClick={closeCreation}>取消</button>
          <button className="presentation-button primary" disabled={creating||!canCreate}>
            {creating?<LoaderCircle className="presentation-spin" size={14}/>:<ArrowRight size={14}/>}创建并整理材料
          </button></footer>
      </form>
    </Dialog>}
  </section>;
}
