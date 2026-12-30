import {safeWorkFile,safeWorkId} from '../../shared/research-targets';
import {validResearchDay} from '../../shared/research-calendar';
import type { HubSection } from '../../shared/workspace-types';
import type { WorkspaceView } from '../workspaceSession';

type NotebookView = 'evidence'|'experiments';
export interface PaperEvidenceIntent { topicId:string; entryId:string; revision:number }
export interface AcademicRoute { section:HubSection; paperEvidence?:PaperEvidenceIntent; notebookView?:NotebookView; allTopics?:true; noteId?:string; paperId?:string; paperView?:WorkspaceView; presentationId?:string; sourcePaperId?:string; sourceResourceIds?:string[]; styleId?:string; styleVersion?:string; search?:string; topicId?:string; day?:string; paperFile?:string; reviewId?:string; resourceId?:string; researchEntryId?:string; entryRevision?:number }
const idPattern=/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const isNotebookSection=(section:string)=>section==='experiments'||section==='results';
const isNotebookView=(view:unknown):view is NotebookView=>view==='evidence'||view==='experiments';
const paperViews=['writing','reviews','submissions','history','settings','backups'];
export function academicRoute(value:string):AcademicRoute {
  try {
    const raw=value.replace(/^#/,'')||'/';
    const [pathname,query]=raw.split('?');
    const parts=pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if(parts[0]==='papers') {
      if(parts.length===1)return {section:'papers'};
      if(!idPattern.test(parts[1])||parts.length>3)return {section:'home'};
      const params=new URLSearchParams(query),view=paperViews.includes(parts[2])?parts[2] as WorkspaceView:'writing',file=params.get('file'),review=params.get('review');
      const entry=params.get('evidence'),topic=params.get('topic'),rev=params.get('revision');
      const paperEvidence=view==='writing'&&safeWorkFile(file)&&safeWorkId(entry)&&safeWorkId(topic)&&rev&&/^[1-9]\d{0,5}$/.test(rev)
        ? {topicId:topic,entryId:entry,revision:Number(rev)} : undefined;
      return {section:'papers',paperId:parts[1],paperView:view,...(paperEvidence?{paperEvidence}:{}),...(view==='writing'&&safeWorkFile(file)?{paperFile:file}:{}),...(view==='reviews'&&safeWorkId(review)?{reviewId:review}:{})};
    }
    if(parts[0]==='presentations') {
      const params=new URLSearchParams(query),paper=params.get('paper')||'',style=params.get('style')||'',version=params.get('version')||'';
      if(parts.length>2||parts[1]&&!idPattern.test(parts[1]))return {section:'home'};
      const resourceIds=[...new Set(params.getAll('resource'))];
      return {section:'presentations',...(!parts[1]&&!paper&&resourceIds.length>0&&resourceIds.length<=200&&resourceIds.every(safeWorkId)?{sourceResourceIds:resourceIds}:{}),...(parts[1]?{presentationId:parts[1]}:{}),...(idPattern.test(paper)?{sourcePaperId:paper}:{}),...(!parts[1]&&idPattern.test(style)&&idPattern.test(version)?{styleId:style,styleVersion:version}:{})};
    }
    if(parts.length===1&&['home','topics','experiments','results','progress','library'].includes(parts[0])){
      const section=parts[0] as HubSection,params=new URLSearchParams(query);
      const search=params.get('q'),topicId=params.get('topic'),day=params.get('day'),resourceId=params.get('resource');
      const view=params.get('view'),entry=params.get('entry'),revision=params.get('revision');
      const route:AcademicRoute={section};
      if(search)route.search=search.slice(0,200);
      if(topicId&&idPattern.test(topicId))route.topicId=topicId;
      if(section==='progress'&&day&&validResearchDay(day))route.day=day;
      if(section==='library'&&safeWorkId(resourceId))route.resourceId=resourceId;
      if(isNotebookSection(section)){
        if(!topicId&&params.get('scope')==='all')route.allTopics=true;
        if(safeWorkId(entry)){
          route.researchEntryId=entry;
          if(revision&&/^[1-9]\d{0,5}$/.test(revision))route.entryRevision=Number(revision);
        }else if(isNotebookView(view))route.notebookView=view;
        else if(route.topicId&&safeWorkId(params.get('note')))route.noteId=params.get('note')!;
      }
      return route;
    }
  } catch {/* A malformed URL cannot grant access to a filesystem path. */}
  return {section:'home'};
}
export function academicPath(route:AcademicRoute):string {
 if(route.section==='papers'&&route.paperId){const view=route.paperView||'writing',params=new URLSearchParams();if(view==='writing'&&safeWorkFile(route.paperFile)){
  params.set('file',route.paperFile);
  const link=route.paperEvidence;
  if(link&&safeWorkId(link.topicId)&&safeWorkId(link.entryId)&&Number.isSafeInteger(link.revision)&&link.revision>0&&link.revision<=999999){
   params.set('topic',link.topicId);params.set('evidence',link.entryId);params.set('revision',String(link.revision));
  }
 }if(view==='reviews'&&safeWorkId(route.reviewId))params.set('review',route.reviewId);return `/papers/${encodeURIComponent(route.paperId)}/${view}${params.size?'?'+params:''}`;}
 if(route.section==='presentations'){
  if(route.presentationId)return `/presentations/${encodeURIComponent(route.presentationId)}${route.sourcePaperId?'?paper='+encodeURIComponent(route.sourcePaperId):''}`;
  const params=new URLSearchParams();if(route.sourcePaperId)params.set('paper',route.sourcePaperId);if(route.styleId&&route.styleVersion){params.set('style',route.styleId);params.set('version',route.styleVersion);}
  for(const id of route.sourceResourceIds??[])params.append('resource',id);
  return `/presentations${params.size?`?${params}`:''}`;
 }
 const params=new URLSearchParams();
 if(route.search)params.set('q',route.search);
 if(route.topicId)params.set('topic',route.topicId);
 else if(isNotebookSection(route.section)&&route.allTopics)params.set('scope','all');
 if(route.section==='library'&&safeWorkId(route.resourceId))params.set('resource',route.resourceId);
 if(isNotebookSection(route.section)&&safeWorkId(route.researchEntryId)){params.set('entry',route.researchEntryId);if(Number.isSafeInteger(route.entryRevision)&&route.entryRevision!>0&&route.entryRevision!<=999999)params.set('revision',String(route.entryRevision));}
 else if(isNotebookSection(route.section)&&isNotebookView(route.notebookView))params.set('view',route.notebookView);
 else if(isNotebookSection(route.section)&&route.topicId&&safeWorkId(route.noteId))params.set('note',route.noteId);
 if(route.section==='progress'&&validResearchDay(route.day))params.set('day',route.day);
 return `/${route.section}${params.size?`?${params}`:''}`;
}
