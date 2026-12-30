import test from 'node:test';
import assert from 'node:assert/strict';
import {nextLists} from '../src/academic/directoryVisit';
import {academicRoute as route} from '../src/academic/navigation';
import {withResearchScope} from '../src/academic/researchContext';

const papers = {all:true,topicId:'a',scope:'archived',sort:'name',stage:'writing',query:'sample',top:301} as const;
const library = {topicId:'a',search:'test',group:'paper',query:'example',rootId:'',folder:'',offset:60,view:'files',top:235} as const;

test('opening an unrelated paper, changing files and returning from slides preserves the original list',()=>{
 let state:Parameters<typeof nextLists>[2]={papers};
 const path=['/papers','/papers/Other/writing','/papers/Other/writing?file=manuscript%2Fmain.tex',
  '/papers/Other/history','/papers/Other/writing','/presentations?paper=Other',
  '/presentations/talk?paper=Other','/papers/Other/writing','/papers'];
 for(let i=1;i<path.length;i++){
  state=nextLists(route(path[i-1]),route(path[i]),state);
  assert.deepEqual(state?.papers,papers,path[i]);
 }
 assert.equal(nextLists(route('/home'),route('/papers'),{papers}),undefined);
 assert.equal(nextLists(route('/papers'),route('/papers/Other/writing'),{workspace:'different',papers}),undefined);
});

test('a presentation selection can return to its source data without leaking to another topic or search',()=>{
 const original=route('/library?q=test&topic=a'),create=route('/presentations?resource=r');
 const choice=nextLists(original,create,{library});
 assert.deepEqual(nextLists(create,original,choice)?.library,library);
 for(const path of ['/library?topic=b&q=test','/library?topic=a','/library?q=new&topic=a','/home'])
  assert.equal(nextLists(create,route(path),choice),undefined);
 assert.equal(nextLists(original,route('/library?topic=b'),{library}),undefined);
});

test('explicit all topics takes precedence over a remembered topic',()=>{
 const all=route('/experiments?scope=all');
 assert.deepEqual(withResearchScope(all,'other'),all);
});
