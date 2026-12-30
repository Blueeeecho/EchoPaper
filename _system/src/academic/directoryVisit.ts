import {useLayoutEffect, useRef, type RefObject} from 'react';
import type {ResourceGroup} from '../../shared/resource-kind';
import {workspaceToken} from '../workspaceScope';
import type {AcademicRoute} from './navigation';
import type {PaperListScope} from './paperDirectory';

// Keep only list controls and scroll positions in the tab's history. Selections,
// document contents, pending edits and permissions stay with their own session.
type Lists = {
  papers: {topicId?:string; all:boolean; scope:PaperListScope; stage:string; query:string; sort:string};
  topics: {archived:boolean; query:string};
  library: {
    topicId?:string; search?:string; query:string; group:ResourceGroup|'';
    offset:number; rootId:string; folder:string; view:'files'|'notes'|'search';
  };
  presentations: {paperId?:string; query:string; filter:string};
};
type Visit = {workspace?:string} & {[K in keyof Lists]?: Lists[K] & {top:number}};

export function readList<K extends keyof Lists>(key:K):Visit[K] {
  if (typeof history === 'undefined') return;
  const visit:Visit|undefined = history.state?.echopaperLists;
  return visit?.workspace === workspaceToken ? visit?.[key] : undefined;
}

// Preserve the originating list within a workflow. The previous browser entry
// retains its own copy even if a later visit uses completely different filters.
export function nextLists(from:AcademicRoute, to:AcademicRoute, visit?:Visit):Visit|undefined {
  if (!visit || visit.workspace !== workspaceToken) return;
  if (from.section === to.section) {
    if (to.section === 'library') return; // A new search, topic or explicit resource.
    if (to.section === 'presentations' && from.sourcePaperId !== to.sourcePaperId) return;
    return visit;
  }
  const pickSources = from.section === 'library' && to.sourceResourceIds?.length;
  const cancelPicker = from.sourceResourceIds?.length && to.section === 'library' &&
    visit.library?.topicId === to.topicId && visit.library?.search === to.search;
  if (visit.library && (pickSources || cancelPicker)) return {workspace:workspaceToken,library:visit.library};

  const makeSlides = from.paperId && to.sourcePaperId === from.paperId;
  const returnToPaper = to.paperId && from.sourcePaperId === to.paperId;
  if (visit.papers && (makeSlides || returnToPaper)) return {workspace:workspaceToken,papers:visit.papers};
}

export function useListMemory<K extends keyof Lists>(
  key:K, filters:Lists[K], enabled:boolean, host:RefObject<HTMLElement|null>, rowsSelector?:string,
) {
  const restore = useRef(true);
  // Callers pass a small, flat object. Unrelated renders (e.g. indexing
  // progress) must not resubscribe the listeners or move the scroll position.
  const signature = JSON.stringify(filters);
  useLayoutEffect(() => {
    const root = host.current;
    if (!enabled || !root) { restore.current = true; return; }
    const scroller = rowsSelector ? root.querySelector<HTMLElement>(rowsSelector) : root;
    if (!scroller) return;
    if (restore.current) {
      const previous = readList(key);
      // Paging and typing can also temporarily unmount the rows. Never restore
      // a different result set's position on the newly loaded page.
      const same = previous && Object.entries(filters).every(([k,v]) => Reflect.get(previous,k) === v);
      scroller.scrollTop = same ? previous.top : 0;
      restore.current = false;
    }

    const save = () => {
      if (location.hash.split('?')[0] !== '#/'+key || !scroller.getClientRects().length) return;
      const state = history.state;
      const visit = state?.echopaperLists?.workspace === workspaceToken ? state?.echopaperLists : undefined;
      const item = {...filters,top:scroller.scrollTop};
      if (JSON.stringify(visit?.[key]) === JSON.stringify(item)) return;
      try {
        history.replaceState({...state,echopaperLists:{...visit,workspace:workspaceToken,[key]:item}},'');
      } catch { /* The controls still work when the browser restricts history. */ }
    };
    save();
    // Capture the final position even if activation beats the scrollend event.
    root.addEventListener('click',save,true);
    root.addEventListener('keydown',save,true);
    scroller.addEventListener('scrollend',save);
    window.addEventListener('pagehide',save);
    return () => {
      root.removeEventListener('click',save,true);
      root.removeEventListener('keydown',save,true);
      scroller.removeEventListener('scrollend',save);
      window.removeEventListener('pagehide',save);
    };
  },[key,signature,enabled,host,rowsSelector]);
}
