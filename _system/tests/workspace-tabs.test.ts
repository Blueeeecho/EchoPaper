import test from 'node:test';
import assert from 'node:assert/strict';
import type {Resource} from '../shared/workspace-types';
import {
 MAX_OPEN_PAPER_TABS,
 WORKBENCH_TABS_KEY,
 closePaperTab,
 cyclePaperTab,
 emptyWorkbenchReadingState,
 focusPaperTab,
 openPaperTab,
 readWorkbenchReadingState,
 writeWorkbenchReadingState,
} from '../src/academic/workspaceTabs';

function makePaper(id:string,extra:Partial<Resource>={}):Resource{
 return {
  id,
  rootId:'lib',
  path:`papers/${id}.pdf`,
  name:`${id}.pdf`,
  kind:'file',
  size:1024,
  modifiedAt:'2026-12-08T10:00:00Z',
  tags:[],
  missing:false,
  revision:1,
  title:`Paper ${id}`,
  ...extra,
 };
}

test('openPaperTab opens, deduplicates, sanitizes transient search fields, and focuses',()=>{
 let state=emptyWorkbenchReadingState();
 const raw=makePaper('p1',{snippet:'long snippet',searchMatch:{source:'text',snippet:'match',page:4,terms:['match']}});
 state=openPaperTab(state,raw,{initialPage:4},100);
 assert.equal(state.tabs.length,1);
 assert.equal(state.activeTabId,'p1');
 assert.equal(state.dockOpen,true);
 assert.equal(state.tabs[0].initialPage,4);
 assert.equal('snippet' in state.tabs[0].resource,false);
 assert.equal('searchMatch' in state.tabs[0].resource,false);

 state=openPaperTab(state,makePaper('p2'),{},200);
 assert.equal(state.tabs.length,2);
 assert.equal(state.activeTabId,'p2');

 state=openPaperTab(state,makePaper('p1',{title:'Paper p1 Updated'}),{},300);
 assert.equal(state.tabs.length,2);
 assert.equal(state.activeTabId,'p1');
 assert.equal(state.tabs[0].resource.title,'Paper p1 Updated');
 assert.equal(state.tabs[0].initialPage,undefined);
});

test('eviction protects the current paper and removes the least recently used neighbor',()=>{
 let state=emptyWorkbenchReadingState();
 for(let i=1;i<=MAX_OPEN_PAPER_TABS;i++)state=openPaperTab(state,makePaper('p'+i),{},i*10);
 state={...state,activeTabId:'p1'};
 state=openPaperTab(state,makePaper('p9'),{},900);
 assert.equal(state.tabs.length,MAX_OPEN_PAPER_TABS);
 assert.ok(state.tabs.some(t=>t.resource.id==='p1'));
 assert.ok(!state.tabs.some(t=>t.resource.id==='p2'));
 assert.equal(state.activeTabId,'p9');
});

test('restoring old split sessions keeps the documents and clears the obsolete targets and search jumps',()=>{
 const stored={tabs:['p1','p2'].map(id=>({resource:makePaper(id),openedAt:20,initialPage:6})),activeTabId:'p2',dockOpen:true,compareMode:true,compareRightId:'p1',writingRefId:'p2'};
 const restored=readWorkbenchReadingState({getItem:()=>JSON.stringify(stored)});
 assert.deepEqual(restored.tabs.map(tab=>tab.resource.id),['p1','p2']);
 assert.equal(restored.activeTabId,'p2');
 assert.ok(restored.tabs.every(tab=>tab.initialPage===undefined));
 assert.ok(!('compareMode' in restored)&&!('writingRefId' in restored));
 const jumped=openPaperTab(restored,makePaper('p2'),{initialPage:7});
 assert.equal(jumped.tabs[1].initialPage,7);
 assert.equal(cyclePaperTab(jumped,-1).tabs[1].initialPage,undefined);
});

test('closePaperTab and cyclePaperTab handle neighbors and final cleanup',()=>{
 let state=emptyWorkbenchReadingState();
 state=openPaperTab(state,makePaper('p1'),{},100);
 state=openPaperTab(state,makePaper('p2'),{},200);
 state=openPaperTab(state,makePaper('p3'),{},300);
 state=focusPaperTab(state,'p1',{openDock:true},400);
 assert.equal(state.activeTabId,'p1');

 state=cyclePaperTab(state,-1);
 assert.equal(state.activeTabId,'p3');
 state=cyclePaperTab(state,1);
 assert.equal(state.activeTabId,'p1');

 state=closePaperTab(state,'p1');
 assert.equal(state.activeTabId,'p2');

 state=closePaperTab(state,'p2');
 assert.equal(state.activeTabId,'p3');

 state=closePaperTab(state,'p3');
 assert.deepEqual(state,emptyWorkbenchReadingState());
});

test('readWorkbenchReadingState and writeWorkbenchReadingState validate persisted tabs cleanly',()=>{
 const map=new Map<string,string>();
 const storage={
  getItem:(k:string)=>map.get(k)??null,
  setItem:(k:string,v:string)=>{map.set(k,v);},
 };

 let state=openPaperTab(emptyWorkbenchReadingState(),makePaper('p1'),{initialPage:2},100);
 state=openPaperTab(state,makePaper('p2'),{activate:false},200);
 writeWorkbenchReadingState(state,storage);
 assert.equal(map.has(WORKBENCH_TABS_KEY),true);

 const restored=readWorkbenchReadingState(storage);
 assert.equal(restored.tabs.length,2);
 assert.equal(restored.activeTabId,'p1');
 assert.equal(restored.tabs[0].initialPage,undefined);
 assert.equal(restored.dockOpen,true);

 // Corrupted or stale IDs fall back gracefully.
 map.set(WORKBENCH_TABS_KEY,JSON.stringify({
  tabs:[{resource:makePaper('p1'),openedAt:1},{resource:{bad:true},openedAt:2}],
  activeTabId:'missing',
  compareRightId:'missing',
  writingRefId:'missing',
  dockOpen:true,
  compareMode:false,
 }));
 const repaired=readWorkbenchReadingState(storage);
 assert.equal(repaired.tabs.length,1);
 assert.equal(repaired.activeTabId,'p1');
 assert.equal('compareRightId' in repaired,false);
 assert.equal('writingRefId' in repaired,false);

 map.set(WORKBENCH_TABS_KEY,'{not-json');
 assert.deepEqual(readWorkbenchReadingState(storage),emptyWorkbenchReadingState());
});
