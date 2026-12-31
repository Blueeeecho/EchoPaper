import {validateProvenance, type ProvenanceRange} from '../shared/writing-provenance';
import type {FileDocument} from '../shared/types';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Draft = {content: string; baseHash: string; baseProvenanceHash?: string|null; provenance?: ProvenanceRange[]};
export const sameProvenance = (a: readonly ProvenanceRange[] = [], b: readonly ProvenanceRange[] = []) => a === b || a.length === b.length && a.every((r,i)=>r.from===b[i].from&&r.to===b[i].to&&r.origin===b[i].origin);

/** Only clear a draft this editor has read or written. Another tab may also be editing. */
export function openEditorDraft(storage: Store, projectId: string, path: string) {
  const key = `motai:draft:${projectId}:${path}`;
  let observed = storage.getItem(key);
  const initial: Draft | null = observed === null ? null : JSON.parse(observed);
  if (observed !== null && (typeof initial?.content !== 'string' || typeof initial.baseHash !== 'string')) {
    throw new Error('本地草稿格式有误');
  }
  if (initial?.provenance !== undefined) initial.provenance = validateProvenance(initial.provenance, initial.content.length) ?? [];
  return {
    projectId, path, initial,
    sync(base: FileDocument, content: string, provenance?: readonly ProvenanceRange[]) {
      const clean = content === base.content && (provenance===undefined||sameProvenance(base.provenance,provenance));
      if (clean && observed === null) return true;
      const current = storage.getItem(key);
      if (current !== null && current !== observed) return false;
      if (clean) {
        storage.removeItem(key);
        observed = null;
      } else {
        const next = JSON.stringify({content, baseHash: base.hash, updatedAt: Date.now(), ...(provenance===undefined?{}:{provenance,baseProvenanceHash:base.provenanceHash??null})});
        storage.setItem(key, next);
        observed = next;
      }
      return true;
    },
  };
}
