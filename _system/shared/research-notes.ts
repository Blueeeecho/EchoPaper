export type ResearchNoteSection='ideation'|'experiments'|'results';

export interface ResearchNoteMetadata {
 customTitle?:string;
 pinned:boolean;
 metadataRevision:number;
}

export interface ResearchNoteSummary extends ResearchNoteMetadata {
 id:string;
 name:string;
 hash:string;
 filename:string|null;
 /** Path relative to the workspace root. Legacy overview records have no file. */
 path:string|null;
 updatedAt:string;
 legacy:boolean;
}

export interface ResearchNoteDocument extends ResearchNoteSummary {
 content:string;
}

/** Renaming never changes the chronology within a pinned or unpinned group. */
export function orderNotes<T extends ResearchNoteSummary>(notes:T[],section:ResearchNoteSection){
 return [...notes].sort((a,b)=>Number(b.pinned)-Number(a.pinned)||
  (section==='ideation'?b.updatedAt.localeCompare(a.updatedAt):Number(b.legacy)-Number(a.legacy))||
  (b.filename||'').replace(/\.md$/i,'').localeCompare((a.filename||'').replace(/\.md$/i,''),undefined,{numeric:true}));
}

export interface ResearchNoteTrashEntry {
 id:string;
 noteId:string;
 name:string;
 hash:string;
 deletedAt:string;
 legacy:boolean;
 status:'applied'|'undone'|'failed'|'interrupted';
 undoable:boolean;
 error?:string;
}
