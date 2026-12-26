import {RESEARCH_STAGES,RESEARCH_STAGE_OPTIONS,visibleResearchStage} from '../shared/workspace-types';
import test from 'node:test';
import assert from 'node:assert/strict';
import type {ResearchTopic} from '../shared/workspace-types';
import type {Project} from '../shared/types';
import {currentResearchTopic,withResearchScope,continueResearch,hubDataSources} from '../src/academic/researchContext';

const topic=(id:string,extra:Partial<ResearchTopic>={}):ResearchTopic=>({id,title:id,description:'',paperIds:[],resourceIds:[],presentationIds:[],archived:false,revision:1,createdAt:'',updatedAt:'',...extra});
const paper=(id:string,extra:Partial<Project>={})=>({id,...extra}) as Project;

test('explicit research scope wins and missing or archived topics never fall back to another topic',()=>{
 const topics=[topic('a'),topic('b'),topic('old',{archived:true})];
 assert.equal(currentResearchTopic({section:'results',topicId:'b'},'a',topics)?.id,'b');
 assert.equal(currentResearchTopic({section:'results'},'b',topics)?.id,'b');
 assert.equal(currentResearchTopic({section:'results',topicId:'missing'},'a',topics),undefined);
 assert.equal(currentResearchTopic({section:'results'},'old',topics),undefined);
 assert.equal(currentResearchTopic({section:'results'},undefined,topics),undefined);
});

test('scope follows research navigation without changing an explicit target or independent paper',()=>{
 assert.deepEqual(withResearchScope({section:'library',search:'agent'},'b'),{section:'library',search:'agent',topicId:'b'});
 assert.deepEqual(withResearchScope({section:'topics',topicId:'a'},'b'),{section:'topics',topicId:'a'});
 assert.deepEqual(withResearchScope({section:'papers',paperId:'standalone'},'b'),{section:'papers',paperId:'standalone'});
 assert.deepEqual(withResearchScope({section:'home'},'b'),{section:'home'});
});

test('the shell loads only the data used by the current section',()=>{
 assert.deepEqual(hubDataSources({section:'home'}),{overview:true,papers:true,presentations:false});
 assert.deepEqual(hubDataSources({section:'topics'}),{overview:true,papers:true,presentations:true});
 assert.deepEqual(hubDataSources({section:'library'}),{overview:true,papers:false,presentations:false});
 assert.deepEqual(hubDataSources({section:'papers',paperId:'sample'}),{overview:false,papers:false,presentations:false});
 assert.deepEqual(hubDataSources({section:'papers'},true),{overview:false,papers:true,presentations:false});
 assert.deepEqual(hubDataSources({section:'papers',paperId:'sample'},true),{overview:false,papers:false,presentations:false});
 for(const route of [{section:'papers'} as const,{section:'presentations',presentationId:'sample'} as const]){
  assert.deepEqual(hubDataSources(route),{overview:false,papers:false,presentations:false});
 }
});

test('continue writing selects a sole active linked paper and never an unrelated or archived paper',()=>{
 const t=topic('b',{stage:'writing',paperIds:['p','old']});
 assert.deepEqual(continueResearch(t,[paper('unrelated'),paper('old',{archived:true}),paper('p')]),{path:'/papers/p/writing',label:'继续写作'});
 assert.deepEqual(continueResearch(t,[paper('old',{archived:true})]),{path:'/topics?topic=b',label:'关联论文'});
 assert.deepEqual(continueResearch({...t,paperIds:['p','q']},[paper('p'),paper('q')]),{path:'/topics?topic=b',label:'选择关联论文'});
 assert.deepEqual(continueResearch(topic('b',{stage:'experiments'}),[]),{path:'/experiments?topic=b',label:'继续研究'});
 assert.deepEqual(continueResearch(topic('b',{stage:'results'}),[]),{path:'/experiments?topic=b',label:'继续研究'});
});

test('legacy result stages use the single experiment and result option',()=>{
 assert.deepEqual(RESEARCH_STAGE_OPTIONS,['ideation','experiments','writing']);
 assert.equal(visibleResearchStage('results'),'experiments');
 assert.equal(RESEARCH_STAGES.results,RESEARCH_STAGES.experiments);
});

test('writing follows actual paper ownership, not an unrelated remembered topic',()=>{
 const topics=[
  topic('a',{paperIds:['one','shared']}),
  topic('b',{paperIds:['two','shared']}),
  topic('old',{paperIds:['two','old-only'],archived:true}),
 ];
 const active=(paperId:string,remembered?:string)=>currentResearchTopic({section:'papers',paperId},remembered,topics)?.id;
 assert.equal(active('two','a'),'b');
 assert.equal(active('old-only','a'),undefined);
 assert.equal(active('unassigned','b'),undefined);
 assert.equal(active('shared','b'),'b');
 assert.equal(active('shared','unrelated'),undefined);
 assert.equal(currentResearchTopic({section:'papers',paperId:'shared',paperEvidence:{topicId:'b',entryId:'e',revision:1}},'a',topics)?.id,'b');
});
