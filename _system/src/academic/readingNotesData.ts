import type {ReadingIndexItem} from '../../shared/reading';
import type {Resource} from '../../shared/workspace-types';

export interface ReadingPaper {item:ReadingIndexItem;resource?:Resource;name:string}

/** Resolve only in-scope sources. A missing original must not hide its notes. */
export async function readingPapers(
 documents:ReadingIndexItem[],
 allowed:ReadonlySet<string>|undefined,
 lookup:(id:string)=>Promise<Resource>,
 signal:AbortSignal,
):Promise<ReadingPaper[]> {
 const items=allowed?documents.filter(item=>allowed.has(item.resourceId)):documents;
 const papers:ReadingPaper[]=[];
 let cursor=0;
 async function worker(){
  while(!signal.aborted&&cursor<items.length){
   const index=cursor++;
   const item=items[index];
   const resource=await lookup(item.resourceId).catch(()=>undefined);
   const name=resource?.title||resource?.name||item.document.notes[0]?.sourcePath.split('/').pop()||'已失联的资料';
   papers[index]={item,resource,name};
  }
 }
 await Promise.all(Array.from({length:Math.min(6,items.length)},worker));
 signal.throwIfAborted();
 return papers;
}
