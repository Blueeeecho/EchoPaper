import assert from 'node:assert/strict';
import test from 'node:test';
import {EditorState} from '@codemirror/state';
import {history,redo,undo} from '@codemirror/commands';
import {syntaxTree} from '@codemirror/language';
import {researchMarkdownLanguage} from '../src/academic/researchMarkdownLanguage';
import {liveMarkdownExtensions} from '../src/academic/markdownLivePreview';
import {tableParagraph} from '../src/academic/tableParagraph';

const table='| **A** | B |\n| :---: | ---: |\n| x \\| y | 1.00 |';
const note=(doc:string,locked=false)=>EditorState.create({
 doc,extensions:[researchMarkdownLanguage,liveMarkdownExtensions,history(),EditorState.readOnly.of(locked)],
});
function move(state:EditorState,side:'before'|'after',navigate=false){
 const at=state.doc.toString().indexOf(table);
 const spec=tableParagraph(state,at,table,side,navigate);
 assert.ok(spec);
 return state.update(spec).state;
}
function unchangedTable(state:EditorState){
 const blocks:string[]=[];
 syntaxTree(state).iterate({enter(node){
  if(node.name==='Table')blocks.push(state.sliceDoc(node.from,node.to));
 }});
 assert.deepEqual(blocks,[table]);
}

test('a single Markdown table accepts an independent heading above and text below',()=>{
 let state=move(note(table),'before');
 assert.equal(state.selection.main.head,0);
 assert.equal(state.doc.toString(),'\n\n'+table);
 state=state.update(state.replaceSelection('## 实验结果')).state;
 unchangedTable(state);
 state=move(state,'after');
 assert.equal(state.selection.main.head,state.doc.length);
 state=state.update(state.replaceSelection('说明文字')).state;
 assert.equal(state.doc.toString(),'## 实验结果\n\n'+table+'\n\n说明文字');
 unchangedTable(state);
});

test('each side reuses blank lines, including a single final newline and an existing empty paragraph',()=>{
 for(const side of ['before','after'] as const){
  for(let n=0;n<=4;n++){
   const before=side==='before',space='\n'.repeat(n);
   let state=move(note(before?space+table:table+space),side);
   const expected='\n'.repeat(Math.max(n,2));
   assert.equal(state.doc.toString(),before?expected+table:table+expected);
   const previous=state;
   state=move(state,side);
   assert.equal(state.doc,previous.doc);
   assert.ok(state.selection.eq(previous.selection));
   unchangedTable(state.update(state.replaceSelection('正文')).state);
  }
 }
});

test('exit to nearby prose only moves the cursor, explicit insert keeps the surrounding paragraphs',()=>{
 const doc='前文\n\n'+table+'\n\n后文';
 for(const side of ['before','after'] as const){
  const before=side==='before',start=note(doc);
  const cursor=move(start,side,true);
  assert.equal(cursor.doc,start.doc);
  assert.equal(cursor.selection.main.head,before?2:doc.length-2);
  const blank=move(start,side);
  const filled=blank.update(blank.replaceSelection('补充')).state;
  assert.equal(filled.doc.toString(),before?'前文\n\n补充\n\n'+table+'\n\n后文':'前文\n\n'+table+'\n\n补充\n\n后文');
  unchangedTable(filled);
 }
});

test('inserting either paragraph is a single undo step and rejects read-only or stale table content',()=>{
 for(const side of ['before','after'] as const){
  assert.equal(tableParagraph(note(table,true),0,table,side),undefined);
  assert.equal(tableParagraph(note('new '+table),0,table,side),undefined);
  let state=move(note(table),side,true);
  const inserted=state.doc.toString();
  assert.ok(undo({state,dispatch:tr=>{state=tr.state;}}));
  assert.equal(state.doc.toString(),table);
  assert.ok(redo({state,dispatch:tr=>{state=tr.state;}}));
  assert.equal(state.doc.toString(),inserted);
  unchangedTable(state);
 }
});
