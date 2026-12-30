import test from 'node:test';
import assert from 'node:assert/strict';
import {EditorState} from '@codemirror/state';
import {history,undo} from '@codemirror/commands';
import {syntaxTree} from '@codemirror/language';
import {researchMarkdownLanguage} from '../src/academic/researchMarkdownLanguage';
import {activeFormat,blockEdit,documentCommands,insertGrid,markEdit} from '../src/academic/documentCommands';
import {cellText,changeGrid,editableCell,newTable,parseGrid,pasteGrid,wrapCell,writeCell} from '../src/academic/markdownTable';
import {liveMarkdown,liveMarkdownExtensions} from '../src/academic/markdownLivePreview';
import {MarkdownGridWidget} from '../src/academic/MarkdownGridWidget';

const editor=(doc:string,anchor=0,head=anchor,locked=false)=>EditorState.create({
 doc,selection:{anchor,head},extensions:[researchMarkdownLanguage,history(),documentCommands,liveMarkdownExtensions,EditorState.readOnly.of(locked)]
});
const read=(text:string)=>{const grid=parseGrid(text);assert.ok(grid);return grid;};
const values=(text:string)=>read(text).rows.map(row=>row.map(cellText));
function widgets(state:EditorState){
 const list:any[]=[];
 state.field(liveMarkdown).between(0,state.doc.length,(_from,_to,d)=>{if(d.spec.widget)list.push(d.spec.widget);});
 return list;
}

test('typing a third hash announces the heading, accepts CJK and tight titles and resets on a new line',()=>{
 let current=editor('');
 const type=(insert:string)=>{
  current=current.update({changes:{from:current.doc.length,insert},selection:{anchor:current.doc.length+insert.length},userEvent:'input.type'}).state;
 };
 for(let i=1;i<=3;i++){type('#');assert.equal(activeFormat(current).split(' ')[0],String(i));}
 let hint='';
 current.field(liveMarkdown).between(0,3,(_a,_b,d)=>{hint=d.spec.attributes?.['data-heading-hint']||hint;});
 assert.equal(hint,'三级标题');
 type('Results');type('\n');assert.equal(activeFormat(current).split(' ')[0],'0');
 for(const heading of ['###Results','### 结果','###１２','＃＃＃　结果','###　试验','###12','###中文']){
  const state=editor('正文\n'+heading);
  assert.match(syntaxTree(state).toString(),/ATXHeading3/);
  assert.equal(state.doc.line(2).text,heading);
 }
 for(const sample of ['##issue42','#tag','####### title','    ###code','~~~\n###demo\n~~~'])
  assert.doesNotMatch(syntaxTree(editor(sample)).toString(),/ATXHeading/);
});

test('paragraph picker preserves contents and caret, toggles lists, and leaves the next unselected line intact',()=>{
 let state=editor('###结果',5);
 state=state.update(blockEdit(state,2)!).state;
 assert.equal(state.doc.toString(),'## 结果');assert.equal(state.selection.main.head,5);
 state=state.update(blockEdit(state,0)!).state;
 assert.equal(state.doc.toString(),'结果');assert.equal(state.selection.main.head,2);
 state=editor('甲\n乙\n丙',0,4);
 for(const [kind,expected] of [['number','1. 甲\n2. 乙\n丙'],['quote','> 甲\n> 乙\n丙'],['task','- [ ] 甲\n- [ ] 乙\n丙'],['task','甲\n乙\n丙']] as const){
  state=state.update(blockEdit(state,kind)!).state;
  assert.equal(state.doc.toString(),expected);
  if(expected.includes('[ ]'))assert.deepEqual(widgets(state).map(w=>w.checked),[false,false]);
 }
});

test('inline toolbar and undo handle Chinese selections, spaces and repeated toggles',()=>{
 for(const [mark,token] of [['bold','**'],['italic','*'],['strike','~~'],['code','`']] as const){
  let state=editor(' 反馈 ',0,4);
  state=state.update(markEdit(state,mark)!).state;
  const formatted=' '+token+'反馈'+token+' ';
  assert.equal(state.doc.toString(),formatted);assert.ok(activeFormat(state).includes(mark));
  state=state.update(markEdit(state,mark)!).state;
  assert.equal(state.doc.toString(),' 反馈 ');
  undo({state,dispatch:tr=>{state=tr.state;}});
  assert.equal(state.doc.toString(),formatted);
 }
});

test('typing after a toolbar command places the caret inside the new style without writing empty tokens',()=>{
 let state=editor('');
 state=state.update(markEdit(state,'bold')!).state;
 assert.equal(state.doc.length,0);
 state=state.update({changes:{from:0,insert:'结'},userEvent:'input.type'}).state;
 assert.equal(state.doc.toString(),'**结**');
 assert.equal(state.selection.main.head,3);
 state=state.update({changes:{from:3,insert:'果'},userEvent:'input.type',selection:{anchor:4}}).state;
 state=state.update(markEdit(state,'bold')!).state;
 assert.equal(state.doc.toString(),'**结果**');assert.equal(state.selection.main.head,6);
});

test('inline styling leaves the heading or list prefix outside the selection',()=>{
 for(const prefix of ['### ','- ','1. ','- [ ] ','> ']){
  const doc=prefix+'结果';
  const state=editor(doc,0,doc.length);
  assert.equal(state.update(markEdit(state,'bold')!).state.doc.toString(),prefix+'**结果**');
 }
});

test('source code, table internals and locked documents reject prose commands',()=>{
 for(const state of [editor(newTable(),3),editor('~~~\n123\n~~~',5),editor('正文',1,1,true)]){
  assert.equal(blockEdit(state,1),undefined);
  assert.equal(markEdit(state,'italic'),undefined);
  assert.equal(insertGrid(state),undefined);
 }
 const doc='> | A | B |\n> | --- | --- |\n> | 1 | 2 |';
 assert.ok(!widgets(editor(doc)).some(w=>w instanceof MarkdownGridWidget));
 assert.equal(widgets(editor(newTable(),0,0,true))[0].locked,true);
});

test('inserted tables are independent editable blocks and undo as a single action',()=>{
 for(const [doc,pos] of [['',0],['before\nafter',2],['before\n\nafter',7]] as const){
  let state=editor(doc,pos);
  state=state.update(insertGrid(state)!).state;
  const grids=widgets(state).filter(w=>w instanceof MarkdownGridWidget);
  assert.equal(grids.length,1);assert.equal(grids[0].text,newTable());
  assert.equal(read(newTable()).width,3);
  assert.ok(state.doc.toString().includes(newTable()+'\n\n'));
  undo({state,dispatch:tr=>{state=tr.state;}});
  assert.equal(state.doc.toString(),doc);
 }
});

test('edits retain unrelated original spacing, emphasis, escaped separators and alignment',()=>{
 const doc='| 条目 | 值  |\n|:----|---:|\n| **A** \\| B|  10.01  |';
 const grid=read(doc);
 assert.equal(cellText(grid.rows[1][0]),'**A** | B');
 assert.equal(writeCell(grid,1,1,'98.74'),doc.replace('10.01','98.74'));
 for(const value of ['|','a|b','x\\|y','\\\\|','last\\','', '🤔']){
  const next=writeCell(grid,1,0,value);
  assert.deepEqual(values(next)[1],[value,'10.01']);
  assert.deepEqual(read(next).rules,grid.rules);
 }
});

test('empty header and edge cells without outer pipes stay in their original column',()=>{
 const grid=read('a | b\n--- | ---\nA | B');
 for(const r of [0,1])for(const c of [0,1]){
  const next=writeCell(grid,r,c,'');
  assert.equal(read(next).width,2);assert.equal(values(next)[r][c],'');
  assert.ok(widgets(editor(next))[0] instanceof MarkdownGridWidget);
 }
 assert.deepEqual(values(writeCell(read('|a|b|\n|-|-|\n|A|'),1,1,'2'))[1],['A','2']);
});

test('whole-cell formatting survives replacing a number and pasting across cells',()=>{
 const grid=read('|模型|分数|\n|---|---|\n|**A**|**92.40**|');
 const score=editableCell(cellText(grid.rows[1][1]));
 assert.deepEqual(score,{value:'92.40',token:'**',style:'bold'});
 assert.equal(values(writeCell(grid,1,1,wrapCell('93.25',score.token)))[1][1],'**93.25**');
 assert.deepEqual(values(pasteGrid(grid,1,0,'B\t94.25')!)[1],['**B**','**94.25**']);
 assert.equal(wrapCell('','**'),'');
 assert.equal(editableCell('**A** or **B**').token,'');
 assert.equal(editableCell('~3~').token,'');
});

test('row, column and alignment commands preserve other data and protect the header and last column',()=>{
 const table='| a | b |\n| --- | ---: |\n| X | Y |';
 const extra=changeGrid(read(table),1,0,'addColumn');
 assert.equal(extra.c,1);assert.deepEqual(values(extra.text)[1],['X','','Y']);
 assert.equal(changeGrid(read(extra.text),1,1,'deleteColumn').text,table);
 const added=changeGrid(read(table),0,1,'addRow');
 assert.equal(added.r,1);assert.deepEqual(values(added.text)[1],['','']);
 assert.equal(changeGrid(read(added.text),1,1,'deleteRow').text,table);
 assert.equal(changeGrid(read(table),0,1,'deleteRow').text,table);
 assert.deepEqual(read(changeGrid(read(table),0,0,'center').text).rules,[':---:','---:']);
 const last=changeGrid(read(table),1,1,'deleteColumn');
 assert.equal(changeGrid(read(last.text),1,0,'deleteColumn').text,last.text);
});

test('spreadsheet paste grows down and right, handles CRLF and empty cells and bounds oversized input',()=>{
 const grid=read('| a | b |\n| --- | ---: |\n| X | Y |');
 const pasted=pasteGrid(grid,1,1,'1\t2\t3\r\n4\t\t6|7\r\n')!;
 assert.deepEqual(values(pasted),[['a','b','',''],['X','1','2','3'],['','4','','6|7']]);
 assert.deepEqual(read(pasted).rules,['---','---:','---','---']);
 assert.equal(pasteGrid(grid,1,1,'x\t'.repeat(30000)),undefined);
});
