import test from 'node:test';
import assert from 'node:assert/strict';
import {academicRoute,academicPath} from '../src/academic/navigation';
test('academic deep links identify paper views and standalone presentations',()=>{
 assert.deepEqual(academicRoute('#/papers/WWW/reviews'),{section:'papers',paperId:'WWW',paperView:'reviews'});
 assert.deepEqual(academicRoute('#/papers'),{section:'papers'});
 assert.deepEqual(academicRoute('#/presentations?paper=WWW'),{section:'presentations',sourcePaperId:'WWW'});
 assert.equal(academicPath(academicRoute('#/papers/WWW')),'/papers/WWW/writing');
});
test('malformed or unsafe routes fall back to the academic home',()=>{
 for(const input of ['#/papers/%2e%2e%2foutside','#/papers/%E0%A4%A','#/presentations/%2fetc','#/papers/a/b/c','#/unknown',''])assert.deepEqual(academicRoute(input),{section:'home'});
 assert.equal(academicRoute('#/papers/WWW/unknown').paperView,'writing');
});
test('selected presentation template and version survive navigation and refresh URLs',()=>{
 const path='/presentations?paper=WWW&style=hzau-clean&version=1.0.0';
 assert.deepEqual(academicRoute('#'+path),{section:'presentations',sourcePaperId:'WWW',styleId:'hzau-clean',styleVersion:'1.0.0'});
 assert.equal(academicPath(academicRoute('#'+path)),path);
 for(const path of ['/presentations?style=hzau-clean','/presentations?style=../outside&version=1.0.0'])assert.deepEqual(academicRoute(path),{section:'presentations'});
 assert.equal(academicRoute('/presentations/ppt-one?style=other&version=1.0.0').styleId,undefined);
});
test('research search and topic scope survive URL round trips together',()=>{
 for(const section of ['library','topics','experiments','results','progress','home']){
  const initial=academicRoute(`/${section}?q=multi%20agent%20%26%20evidence&topic=topic-b`);
  const restored=academicRoute(academicPath(initial));
  assert.deepEqual(restored,initial);
  assert.equal(restored.topicId,'topic-b');
  assert.equal(restored.search,'multi agent & evidence');
 }
 assert.equal(academicPath(academicRoute('/library?q=method&topic=topic-b')),'/library?q=method&topic=topic-b');
 assert.equal(academicPath(academicRoute('/library?topic=topic-b')),'/library?topic=topic-b');
 assert.equal(academicRoute(academicPath(academicRoute('/library?q=method&topic=..%2Foutside'))).topicId,undefined);
});

test('library selections round trip by resource ID and never belong to an existing or author deck',()=>{
 const path=academicPath({section:'presentations',sourceResourceIds:['ref-b','ref-a']});
 const entry=academicRoute(path);
 assert.deepEqual(entry,{section:'presentations',sourceResourceIds:['ref-b','ref-a']});
 assert.deepEqual(academicRoute(path+'&resource=ref-b'),entry);
 for(const value of ['/presentations/ppt-old?resource=ref-a','/presentations?paper=WWW&resource=ref-a','/presentations?resource=ref-a&resource=../outside'])assert.equal(academicRoute(value).sourceResourceIds,undefined);
});

test('keeps notebook views and historical entry links distinct',()=>{
 for(const section of ['experiments','results'] as const){
  const ordinary=`/${section}?topic=demo`;
  assert.deepEqual(academicRoute(ordinary),{section,topicId:'demo'});
  for(const notebookView of ['evidence','experiments'] as const){
   const path=`${ordinary}&view=${notebookView}`;
   assert.deepEqual(academicRoute(path),{section,topicId:'demo',notebookView});
   assert.equal(academicPath(academicRoute(path)),path);
  }
  const revision=`${ordinary}&entry=entry-1&revision=5`;
  assert.deepEqual(academicRoute(revision),{section,topicId:'demo',researchEntryId:'entry-1',entryRevision:5});
  assert.equal(academicPath(academicRoute(`${revision}&view=evidence`)),revision);
  assert.equal(academicPath(academicRoute(`${ordinary}&view=unknown`)),ordinary);
 }
 assert.deepEqual(academicRoute('/topics?view=evidence'),{section:'topics'});
});

test('an evidence destination requires a real writing file and all three selectors',()=>{
 const route={section:'papers' as const,paperId:'asset',paperView:'writing' as const,paperFile:'manuscript/tex/对照 1.tex',
  paperEvidence:{topicId:'study',entryId:'ev-1',revision:3}};
 assert.deepEqual(academicRoute(academicPath(route)),route);
 const paper='/papers/asset/writing?file=manuscript%2Fmain.tex&';
 for(const params of ['evidence=x','topic=x&evidence=e&revision=0','topic=x&evidence=..&revision=1','topic=x&evidence=e&revision=1.1','topic=x&evidence=e&revision=1000000']){
  assert.equal(academicRoute(paper+params).paperEvidence,undefined);
 }
 for(const path of ['writing?file=../secret&','reviews?file=manuscript/main.tex&','writing?']){
  assert.equal(academicRoute('/papers/asset/'+path+'topic=study&evidence=ev-1&revision=1').paperEvidence,undefined);
 }
});

test('a slide editor keeps its source paper when refreshed without adopting unrelated creation options',()=>{
 const path='/presentations/talk-1?paper=Paper-A';
 assert.equal(academicPath(academicRoute(path+'&style=extra&version=1&resource=r')),path);
 assert.equal(academicPath(academicRoute('/presentations/talk-1?paper=../x')),'/presentations/talk-1');
});

test('explicit all-topic notebooks are distinct from automatic selection and topic links',()=>{
 for(const section of ['experiments','results']){
  const path='/'+section+'?scope=all&view=evidence';
  assert.equal(academicPath(academicRoute(path)),path);
  assert.equal(academicPath(academicRoute(path+'&topic=a')),'/'+section+'?topic=a&view=evidence');
  assert.equal(academicRoute('/'+section).allTopics,undefined);
 }
 assert.equal(academicRoute('/library?scope=all').allTopics,undefined);
});
