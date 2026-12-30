import {test} from 'node:test';
import assert from 'node:assert/strict';
import {academicPath,academicRoute} from '../src/academic/navigation';
import {chooseNote,draftKey,evidenceSource,noteForTarget,noteSourceLabel,readNotebook,readTrash,recordKey,rememberNote,sameRecord} from '../src/academic/notebookRecords';

test('merged records retain both overviews, matching file names and separate source links',async t=>{
 const seen:string[]=[];
 t.mock.method(globalThis,'fetch',async(input:string)=>{
  seen.push(input);
  const section=input.split('/').at(-1);
  return Response.json({notes:[{id:'overview',name:'原有记录',legacy:true},{id:section+'-file',name:'shared.md',filename:'shared.md',legacy:false}]});
 });
 const {notes}=await readNotebook('a','results');
 assert.deepEqual(seen,['/api/workspace/topics/a/notes/experiments','/api/workspace/topics/a/notes/results']);
 assert.equal(new Set(notes.map(recordKey)).size,4);
 const [plan,file,summary,other]=notes;
 assert.equal(sameRecord(plan,summary),false);
 assert.equal(draftKey('a',summary),'echopaper:research-notes:a:results:overview:draft');
 assert.notEqual(draftKey('a',plan),draftKey('a',summary));
 assert.notEqual(noteSourceLabel(file),noteSourceLabel(other));
 assert.deepEqual(evidenceSource(summary),{kind:'topic-note',field:'resultSummary'});
 assert.deepEqual(evidenceSource(plan),{kind:'topic-note',field:'experimentPlan'});
 for(const note of notes){
  assert.equal(noteForTarget(notes,evidenceSource(note)),note);
  assert.ok(note.section!=='ideation');
  const route={section:note.section,topicId:'a',noteId:note.id};
  assert.deepEqual(academicRoute(academicPath(route)),route);
 }
 assert.equal(noteForTarget(notes,{kind:'resource',resourceId:'other'}),undefined);
 assert.equal(academicRoute('/results?topic=a&note=../test').noteId,undefined);
 assert.equal(academicRoute('/experiments?topic=a&entry=old&revision=2&note=overview').noteId,undefined);
 assert.equal(academicRoute('/topics?topic=a&note=overview').noteId,undefined);
});

test('selection respects the original result link and then follows the last shared selection',()=>{
 const before=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
 const values=new Map([['echopaper:research-notes:a:results','saved']]);
 Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>values.set(k,v)}});
 try{
  const notes=[{id:'overview',section:'experiments'},{id:'overview',section:'results'},{id:'saved',section:'results'}] as const;
  assert.equal(chooseNote('a','results',[...notes]),notes[2]);
  rememberNote('a',notes[1]);
  assert.equal(chooseNote('a','experiments',[...notes]),notes[1]);
  assert.equal(chooseNote('a','results',[...notes],notes[0]),notes[0]);
  assert.equal(chooseNote('b','experiments',[...notes]),notes[0]);
 }finally{if(before)Object.defineProperty(globalThis,'sessionStorage',before);else Reflect.deleteProperty(globalThis,'sessionStorage');}
});

test('a failed partition leaves other records readable and ideation remains separate',async t=>{
 const seen:string[]=[];
 t.mock.method(globalThis,'fetch',async(input:string)=>{
  seen.push(input);
  return input.endsWith('/results')?Response.json({error:'unavailable'},{status:503}):Response.json({notes:[{id:'ok'}]});
 });
 const result=await readNotebook('a','experiments');
 assert.deepEqual(result.loaded,['experiments']);
 assert.equal(result.notes.length,1);
 assert.match(result.errors[0],/unavailable/);
 seen.length=0;
 const topic=await readNotebook('a','ideation');
 assert.deepEqual(seen,['/api/workspace/topics/a/notes/ideation']);
 assert.equal(topic.notes[0].section,'ideation');
});

test('the combined recycle bin keeps each original section and sorts by deletion time',async t=>{
 t.mock.method(globalThis,'fetch',async(url:string)=>Response.json({entries:[{id:'same',noteId:'overview',deletedAt:url.includes('/results/')?'2026-12-02':'2026-12-01'}]}));
 const entries=await readTrash('a','experiments');
 assert.deepEqual(entries.map(recordKey),['results:same','experiments:same']);
});
