import {validReadingResourceId,type ReadingIndex,type ReadingIndexItem,type ReadingSource} from '../../shared/reading';
import type {ResourcePage} from '../../shared/workspace-types';
import {api} from '../api';

export interface ReadingPaper {item:ReadingIndexItem;resource?:ReadingSource;name:string;sourceUnavailable:boolean}

// An older running service ignores the "sources" query. Page its catalog instead
// of opening and checking every original file just to find the display titles.
async function catalogSources(items:ReadingIndexItem[],sources:Map<string,ReadingSource>,signal:AbortSignal){
 const wanted=new Set(items.map(item=>item.resourceId));
 for(let offset=0;wanted.size;){
  const page=await api<ResourcePage>(`/api/workspace/resources?limit=250&offset=${offset}`,{signal,timeoutMs:15000});
  signal.throwIfAborted();
  for(const resource of page.resources)if(wanted.delete(resource.id))sources.set(resource.id,resource);
  offset+=page.resources.length;
  if(!page.resources.length||!(offset<page.total))break;
 }
}

export async function readingPapers(topicResourceIds:readonly string[]|undefined,signal:AbortSignal){
 const allowed=topicResourceIds?new Set(topicResourceIds.filter(validReadingResourceId)):undefined;
 const ids=allowed?[...allowed]:undefined;
 const items:ReadingIndexItem[]=[];
 const sources=new Map<string,ReadingSource>();
 let incomplete=false;
 // Limit long query strings for large topics. Empty scopes must never query the whole library.
 for(let start=0;start<(ids?.length??1);start+=128){
  signal.throwIfAborted();
  const params=new URLSearchParams({sources:'1'});
  if(ids)params.set('ids',ids.slice(start,start+128).join(','));
  const result=await api<ReadingIndex>('/api/workspace/reading?'+params,{signal,timeoutMs:15000});
  signal.throwIfAborted();
  for(const item of result.documents)if(!allowed||allowed.has(item.resourceId))items.push(item);
  incomplete||=!!result.incomplete;
  if(!result.sources){
   // The old endpoint already returned the entire list, including out-of-scope notes.
   try{await catalogSources(items,sources,signal);}
   catch{signal.throwIfAborted();incomplete=true;}
   break;
  }
  for(const resource of result.sources)sources.set(resource.id,resource);
 }
 if(ids&&ids.length>128)items.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
 const papers:ReadingPaper[]=items.map(item=>{
  const resource=sources.get(item.resourceId);
  const sourceUnavailable=!resource&&incomplete;
  const name=resource?.title||resource?.name||item.document.notes[0]?.sourcePath?.split(/[\\/]/).pop()||(sourceUnavailable?'来源暂不可用':'已失联的资料');
  return {item,resource,name,sourceUnavailable};
 });
 return {papers,incomplete};
}
