import type {ResearchEntry} from './research-entries';
import type {ResearchNoteMetadata} from './research-notes';
import type {ResearchWorkTarget} from './research-targets';
import type {ResourceGroup} from './resource-kind';
import type {HeroFigureMeta,PaperBibliography} from './literature-types';
export type HubSection = 'home' | 'topics' | 'experiments' | 'results' | 'progress' | 'library' | 'papers' | 'presentations';
export const RESEARCH_STAGES = { ideation:'问题与选题', experiments:'实验与结果', results:'实验与结果', writing:'论文写作' } as const;
export type ResearchStage = keyof typeof RESEARCH_STAGES;
export const RESEARCH_STAGE_OPTIONS = ['ideation','experiments','writing'] as const;
export function visibleResearchStage(stage:ResearchStage):typeof RESEARCH_STAGE_OPTIONS[number] {
 return stage==='results'?'experiments':stage;
}
export interface ResearchProgress { id:string; content:string; nextStep:string; createdAt:string; day?:string; kind?:'progress'|'task'; amendsId?:string; supersededBy?:string }
export interface ResearchTopic { id:string; title:string; description:string; researchBasis?:string; paperIds:string[]; presentationIds:string[]; resourceIds:string[]; archived:boolean; revision:number; createdAt:string; updatedAt:string; stage?:ResearchStage; experimentPlan?:string; resultSummary?:string; noteMetadata?:Record<string,ResearchNoteMetadata>; workEntries?:ResearchEntry[];progressEntries?:ResearchProgress[]; dailyTaskStates?:Record<string,{done:boolean;updatedAt:string;target?:ResearchWorkTarget}> }
export interface SourceRoot { id:string; label:string; path:string; permission:'read'|'write'; status:'scanning'|'ready'|'offline'|'error'; error?:string; needsRelink?:boolean; scannedFiles:number; indexedAt?:string; revision:number; createdAt:string }
export interface ResourceSearchMatch {source:'metadata'|'text'|'ocr'|'translation';snippet:string;page?:number;terms:string[]}
export interface Resource { title?:string; titleZh?:string; abstract?:string; abstractZh?:string; venue?:string; year?:string; keywords?:string[]; bib?:PaperBibliography; heroFigure?:HeroFigureMeta; id:string; rootId:string; path:string; name:string; kind:'file'|'directory'; size:number; modifiedAt:string; tags:string[]; missing:boolean; revision:number; hash?:string; snippet?:string; searchMatch?:ResourceSearchMatch }
export interface PdfImportTarget { topicId?:string; expectedRevision?:number; rootId?:string; directory?:string }
export interface PdfDuplicateHint { resourceId:string; match:'doi'|'arxiv'|'title'; title?:string; name?:string }
export interface PdfImportResult { topic?:ResearchTopic; resource:Resource; root:SourceRoot; reused:boolean; alreadyLinked:boolean; duplicateHint?:PdfDuplicateHint }
export interface LiteratureImportResult extends PdfImportResult { topic:ResearchTopic }
export interface ResourcePage { resources:Resource[]; total:number; roots:SourceRoot[]; indexing:boolean; groupCounts?:Record<ResourceGroup,number>; priorityUnavailable?:boolean; readingList?:Record<string,{number:number;starred:boolean;libraryStar?:boolean}> }
export type FileOperationKind='mkdir'|'create-file'|'move'|'trash';
export interface FileOperationInput { kind:FileOperationKind; rootId:string; path?:string; content?:string; resourceId?:string; destinationRootId?:string; destinationPath?:string; expectedRevision?:number; expectedHash?:string|null }
export interface FileOperation { label?:string; id:string; kind:FileOperationKind; status:'applied'|'undone'|'failed'|'interrupted'; source?:{rootId:string;path:string}; destination?:{rootId:string;path:string}; recovery?:{rootId:string;path:string}; resourceId?:string; createdAt:string; error?:string; undoable:boolean }
export interface WorkspaceOverview { topics:ResearchTopic[]; roots:SourceRoot[]; resources:Resource[]; operations:FileOperation[]; externalOriginalsIncludedInBackup:false }
