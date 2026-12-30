import {Suspense,use,useState,type ComponentType,type ReactNode} from 'react';
import HubDialog from './HubDialog';

type PanelSource<P extends object> = Promise<ComponentType<P> | null>;

function PanelContent<P extends object>({source,props,error}:{
 source:PanelSource<P>;props:P;error:ReactNode;
}){
 const Panel=use(source);
 return Panel?<Panel {...props}/>:error;
}

// Share one pending import across tabs. Only a failed import is retried.
// The route, selection and editor guards stay mounted while a panel loads.
function readingPanel<P extends object>(
 title:string,
 load:()=>Promise<{default:ComponentType<P>}>,
 modal:(props:P)=>boolean,
){
 let cached:PanelSource<P>|undefined;
 const request=()=>cached??=load().then(module=>module.default,()=>{cached=undefined;return null;});
 return function ReadingPanel(props:P & {onClose:()=>unknown}){
  const [source,setSource]=useState(request);
  const close=()=>void props.onClose();
  const notice=(failed:boolean)=>{
   const content=<div className="academic-form">
    {failed?<p role="alert">{title}加载失败，请检查工作台连接后重试。</p>:<p role="status">正在打开{title}…</p>}
    <footer>
     <button type="button" className="academic-secondary" onClick={close}>返回</button>
     {failed&&<button type="button" className="academic-primary" onClick={()=>setSource(request())}>重试</button>}
    </footer>
   </div>;
   return modal(props)?<HubDialog title={title} onClose={close}>{content}</HubDialog>:content;
  };
  return <Suspense fallback={notice(false)}>
   <PanelContent source={source} props={props} error={notice(true)}/>
  </Suspense>;
 };
}

export const PaperCardModal=readingPanel('文献卡',()=>import('./PaperCardModal'),()=>true);
export const ResourceReader=readingPanel('阅读器',()=>import('./ResourceReader'),props=>!props.embedded);
export const ReadingNotes=readingPanel('阅读摘录与笔记',()=>import('./ReadingNotes'),()=>false);
