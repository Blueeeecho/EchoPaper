import assert from 'node:assert/strict';
import test from 'node:test';
import {EditorState} from '@codemirror/state';
import {history,undo} from '@codemirror/commands';
import {codeAt,codeBlockEdit} from '../src/academic/codeBlocks';
import {activeFormat,blockEdit,documentCommands,markEdit} from '../src/academic/documentCommands';
import {sampleFormat,paintFormat,painterExtensions} from '../src/academic/formatPainter';
import {liveMarkdown,liveMarkdownExtensions,markdownAtoms} from '../src/academic/markdownLivePreview';
import {researchMarkdownLanguage} from '../src/academic/researchMarkdownLanguage';

function editor(doc:string,anchor=0,head=anchor,readOnly=false){
 return EditorState.create({doc,selection:{anchor,head},extensions:[researchMarkdownLanguage,painterExtensions,liveMarkdownExtensions,documentCommands,history(),EditorState.readOnly.of(readOnly)]});
}
const code='~~~text\n### Example\n  <answer>{"key":1}</answer>\n\n  ==literal== **raw** $x$\n~~~';
const prompt=code+'\n\n后续正文';
function input(state:EditorState,insert:string,type='input.type'){
 return state.update(state.replaceSelection(insert),{userEvent:type}).state;
}

test('prompt text is selectable and editable while only the two fences are atomic',()=>{
 const pos=prompt.indexOf('Example');
 const s=editor(prompt,pos);
 const hidden:string[]=[],styles:string[]=[];
 s.field(markdownAtoms).between(0,prompt.length,(a,b)=>{hidden.push(s.sliceDoc(a,b));});
 s.field(liveMarkdown).between(0,prompt.length,(_a,_b,d)=>{if(d.spec.class)styles.push(d.spec.class);});
 assert.deepEqual(hidden,['~~~text\n','\n~~~']);
 assert.equal(styles.length,4);assert.ok(styles.every(cls=>cls.includes('markdown-live-code-line')));
 assert.equal(activeFormat(s),'block ');
 const edited=input(s,'New ');
 assert.equal(edited.doc.toString(),prompt.replace('Example','New Example'));
 assert.equal(codeAt(edited)?.language,'text');
 assert.equal(edited.doc.line(8).text,'后续正文');
});

test('Home and End, including clicks on the edges, never type outside the fence',()=>{
 const state=editor(prompt,12);
 const home=state.update({selection:{anchor:0}}).state;
 assert.equal(home.selection.main.head,8);
 assert.equal(input(home,'开头').doc.toString(),prompt.replace('###','开头###'));
 const end=state.update({selection:{anchor:code.length}}).state;
 assert.equal(end.selection.main.head,code.length-4);
 assert.equal(input(end,'!').doc.toString(),prompt.replace('$x$','$x$!'));
 assert.equal(input(editor(prompt,code.length),'!').doc.toString(),prompt.replace('$x$','$x$!'));
});

test('a blank code block and imported adjacent fences accept an editable first line',()=>{
 const state=editor('正文\n\n末尾',3);
 const next=state.update(codeBlockEdit(state)!).state;
 assert.equal(next.doc.toString(),'正文\n```\n\n```\n末尾');
 assert.equal(input(next,'输入').doc.toString(),'正文\n```\n输入\n```\n末尾');
 assert.equal(input(editor('~~~\n~~~',4),'hello').doc.toString(),'~~~\nhello\n~~~');
});

test('nested example pasted into a prompt stays inside it, undo restores the exact original',()=>{
 const doc='```text\nanswer\n```\n\nremain';
 const sample='```json\n  {"你好": "ok"}\n```';
 let current=input(editor(doc,8,14),sample,'input.paste');
 assert.equal(current.doc.toString(),'````text\n'+sample+'\n````\n\nremain');
 assert.ok(codeAt(current)?.closed);
 undo({state:current,dispatch:tr=>{current=tr.state;}});
 assert.equal(current.doc.toString(),doc);
});

test('code command covers selected lines, keeps literal text, and is reversible in one step',()=>{
 const text='前言\nA\n\n  B\n下一段';
 const state=editor(text,3,text.indexOf('下一段'));
 const next=state.update(codeBlockEdit(state)!).state;
 assert.equal(next.doc.toString(),'前言\n```\nA\n\n  B\n```\n下一段');
 assert.equal(next.update(blockEdit(next,0)!).state.doc.toString(),text);
 const indented=editor('    A\n      B',5);
 assert.equal(indented.update(codeBlockEdit(indented)!).state.doc.toString(),'A\n  B');
 assert.equal(codeBlockEdit(editor('| A | B |\n|---|---|',2)),undefined);
 assert.equal(codeBlockEdit(editor(prompt,9,9,true)),undefined);
});

test('painter copies the code language, never the source prompt, without a second wrapper',()=>{
 const sample=sampleFormat(editor(prompt,14))!;
 assert.ok(!JSON.stringify(sample).includes('Example'));
 const target=editor('one\ntwo\n\nrest',0,7);
 let result=target.update(paintFormat(target,sample)!).state;
 assert.equal(result.doc.toString(),'```text\none\ntwo\n```\n\nrest');
 assert.equal(result.update(paintFormat(result,sample)!).state.doc.toString(),result.doc.toString());
 undo({state:result,dispatch:tr=>{result=tr.state;}});
 assert.equal(result.doc.toString(),target.doc.toString());
});

test('painter applies block types, emphasis, inline code and colored highlights without changing content',()=>{
 for(const [source,position,expected] of [
  ['## 测试',4,'## 目标'],['- [x] 已完成',7,'- [ ] 目标'],['> 引文',3,'> 目标'],
  ['**bold**',3,'**目标**'],['*italic*',3,'*目标*'],['~~old~~',3,'~~目标~~'],
  ['`inline`',2,'`目标`'],['==发现=={.green}',3,'==目标=={.green}'],
 ] as const){
  const sample=sampleFormat(editor(source,position))!;
  const state=editor('目标',0,2);
  assert.equal(state.update(paintFormat(state,sample)!).state.doc.toString(),expected);
  assert.equal(paintFormat(editor('目标',0,2,true),sample),undefined);
 }
 const source=sampleFormat(editor('**加粗**',3))!;
 const target=editor('点中当前段落',2);
 assert.equal(paintFormat(target,source),undefined);
 assert.equal(paintFormat(editor(prompt,9,13),source),undefined);
});

test('multi-line inline styles leave blank lines and list syntax alone',()=>{
 const doc='- 数据\n- 比较\n\n结果';
 const state=editor(doc,0,doc.length);
 const bold=state.update(markEdit(state,'bold')!).state;
 assert.equal(bold.doc.toString(),'- **数据**\n- **比较**\n\n**结果**');
 assert.equal(bold.update(markEdit(bold,'bold')!).state.doc.toString(),doc);
 const source=sampleFormat(editor('**加粗**',3))!;
 assert.equal(state.update(paintFormat(state,source)!).state.doc.toString(),bold.doc.toString());
});
