import { workspaceSession as sessionStorage } from '../workspaceScope';
import type {ResearchNoteSection,ResearchNoteSummary,ResearchNoteTrashEntry} from '../../shared/research-notes';
import type {ResearchWorkTarget} from '../../shared/research-targets';
import {api} from '../api';

export type Located<T> = T & {section:ResearchNoteSection};
export type RecordRef = Located<{id:string}>;
export type RecordSummary = Located<ResearchNoteSummary>;
export type TrashItem = Located<ResearchNoteTrashEntry>;

const notebookSections=['experiments','results'] as const;
export const noteSections=(section:ResearchNoteSection):readonly ResearchNoteSection[]=>
 section==='ideation'?['ideation']:notebookSections;
export const sectionName=(section:ResearchNoteSection)=>section==='results'?'结果':section==='experiments'?'实验':'笔记';
export const noteEndpoint=(topicId:string,section:ResearchNoteSection)=>
 `/api/workspace/topics/${encodeURIComponent(topicId)}/notes/${section}`;
export const sectionKey=(topicId:string,section:ResearchNoteSection)=>`echopaper:research-notes:${topicId}:${section}`;
// The two legacy overviews have the same API ID. Keep draft and operation keys
// in their original namespaces, including for files with identical names.
export const recordKey=({section,id}:RecordRef)=>section+':'+id;
export const draftKey=(topicId:string,note:RecordRef)=>sectionKey(topicId,note.section)+':'+note.id+':draft';
export const sameRecord=(note:RecordRef,other?:RecordRef)=>note.id===other?.id&&note.section===other.section;
export function evidenceSource(note:RecordSummary):ResearchWorkTarget {
 return note.legacy?{kind:'topic-note',field:note.section==='results'?'resultSummary':'experimentPlan'}:{kind:'resource',resourceId:note.id};
}

function selectionKey(topicId:string){return 'echopaper:research-notes:'+topicId+':notebook';}
export function rememberNote(topicId:string,note:RecordRef){
 try{
  sessionStorage.setItem(sectionKey(topicId,note.section),note.id);
  if(note.section!=='ideation')sessionStorage.setItem(selectionKey(topicId),recordKey(note));
 }catch{/* Selection is optional. */}
}
export function chooseNote<T extends RecordRef>(topicId:string,section:ResearchNoteSection,notes:T[],preferred?:RecordRef):T|undefined{
 const requested=preferred&&notes.find(note=>sameRecord(note,preferred));
 if(requested)return requested;
 try{
  if(section!=='ideation'){
   const last=sessionStorage.getItem(selectionKey(topicId));
   const shared=notes.find(n=>recordKey(n)===last);
   if(shared)return shared;
  }
  const previous=sessionStorage.getItem(sectionKey(topicId,section));
  const original=notes.find(n=>n.section===section&&n.id===previous);
  if(original)return original;
 }catch{/* Fall back to the first visible record. */}
 return (section==='results'&&notes.find(n=>n.section===section))||notes[0];
}

export async function readNotebook(topicId:string,section:ResearchNoteSection){
 const sections=noteSections(section);
 const lists=await Promise.allSettled(sections.map(s=>api<{notes:ResearchNoteSummary[];unavailable?:string[]}>(
  noteEndpoint(topicId,s),{timeoutMs:30000})));
 const notes:RecordSummary[]=[],unavailable:string[]=[],loaded:ResearchNoteSection[]=[],errors:string[]=[];
 lists.forEach((result,i)=>{
  const s=sections[i];
  if(result.status==='rejected'){errors.push(sectionName(s)+'记录暂未读取。'+result.reason?.message);return;}
  loaded.push(s);
  notes.push(...result.value.notes.map(note=>({...note,section:s})));
  unavailable.push(...(result.value.unavailable||[]).map(name=>sectionName(s)+' · '+name));
 });
 return {notes,loaded,unavailable,errors};
}
export async function readTrash(topicId:string,section:ResearchNoteSection){
 const bins=await Promise.all(noteSections(section).map(async s=>{
  const {entries}=await api<{entries:ResearchNoteTrashEntry[]}>(noteEndpoint(topicId,s)+'/trash',{timeoutMs:30000});
  return entries.map(item=>({...item,section:s}));
 }));
 return bins.flat().sort((a,b)=>b.deletedAt.localeCompare(a.deletedAt));
}

/** Only a topic's own Markdown resources or legacy fields can link back to its notebook. */
export function noteForTarget(notes:RecordSummary[],target:ResearchWorkTarget){
 if(target.kind==='topic-note'){
  const section=target.field==='resultSummary'?'results':'experiments';
  return notes.find(note=>note.legacy&&note.section===section);
 }
 if(target.kind==='resource')return notes.find(note=>!note.legacy&&note.id===target.resourceId);
}
export function noteSourceLabel(note:RecordSummary){
 const title=note.name.replace(/\.md$/i,'');
 return title+' · '+sectionName(note.section);
}
