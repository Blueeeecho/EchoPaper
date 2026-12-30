import { workspaceLocal as localStorage } from '../workspaceScope';
import type {Resource} from '../../shared/workspace-types';

export const MAX_OPEN_PAPER_TABS=8;
export const WORKBENCH_TABS_KEY='echopaper:workbench-tabs:v1';

export interface OpenPaperTab {
 resource:Resource;
 openedAt:number;
 initialPage?:number;
 excerptId?:string;
}

export interface WorkbenchReadingState {
 tabs:OpenPaperTab[];
 activeTabId:string|null;
 dockOpen:boolean;
}

export interface OpenPaperTabOptions {
 initialPage?:number;
 excerptId?:string;
 activate?:boolean;
 openDock?:boolean;
}

export function emptyWorkbenchReadingState():WorkbenchReadingState{
 return {tabs:[],activeTabId:null,dockOpen:false};
}

/** Keep durable catalog metadata for a tab while dropping transient search snippets. */
function sanitizeTabResource(resource:Resource):Resource{
 const clean:Resource={
  id:resource.id,
  rootId:resource.rootId,
  path:resource.path,
  name:resource.name,
  kind:resource.kind,
  size:resource.size,
  modifiedAt:resource.modifiedAt,
  tags:Array.isArray(resource.tags)?[...resource.tags]:[],
  missing:Boolean(resource.missing),
  revision:resource.revision,
 };
 if(resource.hash!==undefined)clean.hash=resource.hash;
 if(resource.title!==undefined)clean.title=resource.title;
 if(resource.titleZh!==undefined)clean.titleZh=resource.titleZh;
 if(resource.venue!==undefined)clean.venue=resource.venue;
 if(resource.year!==undefined)clean.year=resource.year;
 if(Array.isArray(resource.keywords))clean.keywords=[...resource.keywords];
 return clean;
}

/** Search and excerpt jumps are transient. Reopening a tab resumes its reading position. */
export function openPaperTab(state:WorkbenchReadingState,resource:Resource,options:OpenPaperTabOptions={},now=Date.now()):WorkbenchReadingState{
 if(!resource?.id)return state;
 const activate=options.activate!==false;
 const tabs=state.tabs.map(tab=>activate?{...tab,initialPage:undefined,excerptId:undefined}:tab);
 const existing=tabs.findIndex(tab=>tab.resource.id===resource.id);
 const next:OpenPaperTab={resource:sanitizeTabResource(resource),openedAt:now};
 if(activate&&options.initialPage)next.initialPage=options.initialPage;
 if(activate&&options.excerptId)next.excerptId=options.excerptId;
 if(existing>=0){
  if(!activate){next.initialPage=tabs[existing].initialPage;next.excerptId=tabs[existing].excerptId;}
  tabs[existing]=next;
 }else{
  if(tabs.length>=MAX_OPEN_PAPER_TABS){
   const oldest=tabs.filter(t=>t.resource.id!==state.activeTabId).sort((a,b)=>a.openedAt-b.openedAt)[0];
   tabs.splice(tabs.indexOf(oldest),1);
  }
  tabs.push(next);
 }
 return {tabs,activeTabId:activate?resource.id:state.activeTabId??resource.id,dockOpen:options.openDock??(activate||state.dockOpen)};
}

export function focusPaperTab(state:WorkbenchReadingState,id:string,options:{openDock?:boolean}={},now=Date.now()):WorkbenchReadingState{
 const tab=state.tabs.find(t=>t.resource.id===id);
 return tab?openPaperTab(state,tab.resource,options,now):state;
}

export function closePaperTab(state:WorkbenchReadingState,id:string):WorkbenchReadingState{
 const index=state.tabs.findIndex(tab=>tab.resource.id===id);
 if(index<0)return state;
 const tabs=state.tabs.filter(tab=>tab.resource.id!==id);
 if(!tabs.length)return emptyWorkbenchReadingState();
 const activeTabId=state.activeTabId===id?tabs[Math.min(index,tabs.length-1)].resource.id:state.activeTabId;
 return {...state,tabs,activeTabId};
}

/** Cycle forward or backward through open reading tabs when the dock is open. */
export function cyclePaperTab(state:WorkbenchReadingState,direction:1|-1):WorkbenchReadingState{
 if(state.tabs.length<2)return state;
 const currentIndex=state.tabs.findIndex(tab=>tab.resource.id===state.activeTabId);
 const baseIndex=currentIndex>=0?currentIndex:0;
 const nextIndex=(baseIndex+direction+state.tabs.length)%state.tabs.length;
 const target=state.tabs[nextIndex];
 return target?focusPaperTab(state,target.resource.id,{openDock:true}):state;
}

function isValidResource(value:unknown):value is Resource{
 if(!value||typeof value!=='object')return false;
 const record=value as Record<string,unknown>;
 return typeof record.id==='string'&&record.id.length>0
  &&typeof record.rootId==='string'
  &&typeof record.path==='string'
  &&typeof record.name==='string'
  &&record.kind==='file';
}

function defaultStorage():Pick<Storage,'getItem'|'setItem'>|null{
 try{return typeof localStorage!=='undefined'?localStorage:null;}catch{return null;}
}

/** Restore persisted workbench reading tabs with validation and stale-ID cleanup. */
export function readWorkbenchReadingState(storage:Pick<Storage,'getItem'>|null=defaultStorage()):WorkbenchReadingState{
 try{
  const raw=storage?.getItem(WORKBENCH_TABS_KEY);
  if(!raw)return emptyWorkbenchReadingState();
  const parsed=JSON.parse(raw) as Record<string,unknown>|null;
  if(!parsed||typeof parsed!=='object'||!Array.isArray(parsed.tabs))return emptyWorkbenchReadingState();
  const seen=new Set<string>();
  const tabs:OpenPaperTab[]=[];
  for(const item of parsed.tabs){
   if(!item||typeof item!=='object')continue;
   const entry=item as Record<string,unknown>;
   if(!isValidResource(entry.resource)||seen.has(entry.resource.id))continue;
   seen.add(entry.resource.id);
   tabs.push({
    resource:sanitizeTabResource(entry.resource),
    openedAt:typeof entry.openedAt==='number'&&Number.isFinite(entry.openedAt)?entry.openedAt:0,
   });
   if(tabs.length>=MAX_OPEN_PAPER_TABS)break;
  }
  if(!tabs.length)return emptyWorkbenchReadingState();
  const has=(id:unknown):id is string=>typeof id==='string'&&seen.has(id);
  const activeTabId=has(parsed.activeTabId)?parsed.activeTabId:tabs[0].resource.id;
  return {
   tabs,
   activeTabId,
   dockOpen:Boolean(parsed.dockOpen),
  };
 }catch{
  return emptyWorkbenchReadingState();
 }
}

/** Persist workbench reading tabs cleanly, ignoring storage quota/privacy failures. */
export function writeWorkbenchReadingState(state:WorkbenchReadingState,storage:Pick<Storage,'setItem'>|null=defaultStorage()):void{
 try{
  storage?.setItem(WORKBENCH_TABS_KEY,JSON.stringify({
   tabs:state.tabs.map(tab=>({resource:sanitizeTabResource(tab.resource),openedAt:tab.openedAt})),
   activeTabId:state.activeTabId,
   dockOpen:state.dockOpen,
  }));
 }catch{/* Storage preferences are optional. */}
}
