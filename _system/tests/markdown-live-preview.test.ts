import test from 'node:test';
import assert from 'node:assert/strict';
import {EditorState,StateEffect} from '@codemirror/state';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import AiMarkdown from '../src/components/AiMarkdown';
import {markdownDecorations,liveMarkdown,liveMarkdownExtensions,markdownAtoms} from '../src/academic/markdownLivePreview';
import {researchMarkdownLanguage} from '../src/academic/researchMarkdownLanguage';

const stateFor=(doc:string,anchor=0)=>EditorState.create({doc,selection:{anchor},extensions:[researchMarkdownLanguage,...liveMarkdownExtensions]});
function decorations(state:EditorState){
 const result:{from:number;to:number;spec:any}[]=[];
 markdownDecorations(state).between(0,state.doc.length,(from,to,value)=>{result.push({from,to,spec:value.spec});});
 return result;
}

test('live Markdown formats headings and inline text while preserving exact source bytes',()=>{
 const content='# 标题\n\n这是 **重要结论** 与 *待验证判断*。\n\n- 第一项\n- 第二项\n';
 const state=stateFor(content);
 const rendered=decorations(state);
 assert.equal(state.doc.toString(),content);
 assert.ok(rendered.some(item=>item.spec.class==='markdown-live-heading h1'));
 assert.ok(rendered.some(item=>item.spec.class==='markdown-live-strong'));
 assert.ok(rendered.some(item=>item.from===0&&item.to===2));
 assert.equal(rendered.filter(item=>item.spec.widget?.label==='•').length,2);
});

test('moving to bold prose keeps the same rendered paragraph and source',()=>{
 const content='# 标题\n\n原始 **表达**。';
 const state=stateFor(content,content.indexOf('表达'));
 const rendered=decorations(state);
 assert.ok(rendered.some(item=>item.from===0&&item.to===2));
 assert.ok(rendered.some(item=>item.from===content.indexOf('**')&&item.to===content.indexOf('**')+2));
 assert.equal(state.doc.toString(),content);
});

test('Chinese headings with no space render while typing and keep the first title character',()=>{
 const content='正文\n##主要**创新**是\n\n下一段。';
 const start=content.indexOf('##');
 const state=stateFor(content,content.indexOf('是')+1);
 const live=decorations(state);
 assert.ok(live.some(item=>item.from===start&&item.spec.class==='markdown-live-heading h2'));
 assert.ok(live.some(item=>item.from===start&&item.to===start+2&&!item.spec.class));
 assert.ok(live.some(item=>item.spec.class==='markdown-live-strong'));
 assert.ok(!live.some(item=>item.from===start&&item.to>start+2&&!item.spec.class));
 assert.ok(decorations(stateFor(content,start+1)).some(item=>item.from===start&&item.to===start+2));
 assert.equal(state.doc.toString(),content);
});

test('compact heading compatibility stays outside fenced and indented code and leaves hash tags legible',()=>{
 const content='##issue42\n\n```md\n##代码示例\n```\n\n    ##缩进代码\n\n## 标题 ##';
 const rendered=decorations(stateFor(content));
 assert.equal(rendered.filter(item=>item.spec.class==='markdown-live-heading h2').length,1);
 assert.ok(!rendered.some(item=>item.from===0));
 assert.ok(rendered.some(item=>item.to===content.length&&item.from===content.lastIndexOf(' ##')));
});

test('selections over tables and formulas leave their rendered blocks in place',()=>{
 const table='| 方法 | 结果 |\n| --- | --- |\n| 原方法 | 待验证 |';
 const content=table+'\n\n$$\nE=mc^2\n$$';
 const state=stateFor(content);
 assert.equal(decorations(state).filter(item=>item.spec.block&&item.spec.widget).length,2);
 const active=stateFor(content,table.indexOf('原方法'));
 const tables=decorations(active).filter(item=>item.spec.widget?.text===table);
 assert.equal(tables.length,1);
 assert.equal(active.doc.toString(),content);
});

test('code and images stay safe and are never treated as formula input',()=>{
 const content='```txt\n$x$\n```\n\n![原图](https://example.test/tracker.png)\n\n真正的公式 $x^2$';
 const state=stateFor(content);
 const rendered=decorations(state);
 const widgets=rendered.filter(item=>item.spec.widget).map(item=>item.spec.widget.text);
 assert.ok(rendered.some(item=>item.spec.class?.includes('markdown-live-code-line')));
 const x=content.indexOf('$x$');
 assert.ok(!rendered.some(item=>item.spec.atomic&&item.from<=x&&item.to>x));
 assert.ok(widgets.includes('![原图](https://example.test/tracker.png)'));
 assert.ok(widgets.includes('$x^2$'));
 assert.ok(!widgets.includes('$x$'));
 assert.equal(state.doc.toString(),content);
});

test('cursor and selection reuse decorations and explicit source mode preserves the document and history',()=>{
 const doc='## 标题\n\n**正文**、==重点=={.blue}、$x$ [链接](/url)';
 const common=[researchMarkdownLanguage,history()];
 let state=EditorState.create({doc,extensions:[common,liveMarkdownExtensions]});
 const rendered=state.field(liveMarkdown),atomic=state.field(markdownAtoms);
 for(const selection of [{anchor:6},{anchor:0,head:doc.length},{anchor:doc.length}]){
  state=state.update({selection}).state;
  assert.equal(state.field(liveMarkdown),rendered);assert.equal(state.field(markdownAtoms),atomic);
 }
 state=state.update({changes:{from:doc.length,insert:'补充'}}).state;
 state=state.update({effects:StateEffect.reconfigure.of(common)}).state;
 assert.equal(state.field(liveMarkdown,false),undefined);
 assert.equal(state.doc.toString(),doc+'补充');
 state=state.update({effects:StateEffect.reconfigure.of([common,liveMarkdownExtensions])}).state;
 assert.ok(state.field(liveMarkdown).size);
 let restored='';
 undo({state,dispatch:tr=>{restored=tr.state.doc.toString();}});
 assert.equal(restored,doc);
});

test('source links remain real anchors when the cursor is on the same line',()=>{
 const link='[Evidence and Reasoning](/api/workspace/resources/paper-a/raw#page=3)';
 const content='引用 '+link+'，用于验证。';
 const from=content.indexOf('['),to=from+link.length;
 const state=stateFor(content),rendered=decorations(state);
 const widget=rendered.find(item=>item.from===from&&item.to===to&&item.spec.widget);
 assert.ok(widget);assert.equal(widget.spec.widget.text,link);
 const html=renderToStaticMarkup(createElement(AiMarkdown,{text:widget.spec.widget.text}));
 assert.match(html,/<a[^>]+href="\/api\/workspace\/resources\/paper-a\/raw#page=3"/);
 assert.match(html,/>Evidence and Reasoning<\/a>/);
 assert.equal(rendered.filter(item=>item.from>=from&&item.to<=to&&item.spec.widget).length,1);
 const editing=decorations(stateFor(content,content.indexOf('Reasoning')));
 assert.ok(editing.some(item=>item.spec.widget?.text===link));

 assert.equal(state.doc.toString(),content);
});

test('rendered links own their nested emphasis, images and formulas without overlapping replacements',()=>{
 const link='[**Evidence $x^2$**](/api/workspace/resources/paper-a/raw#page=2)';
 const content=link+'\n\n后续正文。';
 const rendered=decorations(stateFor(content)),inside=rendered.filter(item=>item.from<link.length&&item.to>0);
 assert.equal(inside.length,1);assert.equal(inside[0].spec.widget.text,link);
 const html=renderToStaticMarkup(createElement(AiMarkdown,{text:inside[0].spec.widget.text}));
 assert.match(html,/<a[^>]+href="\/api\/workspace\/resources\/paper-a\/raw#page=2"/);
 assert.match(html,/<strong>/);assert.match(html,/class="katex"/);
 const imageLink='[![原图](https://example.test/paper.png)](/api/workspace/resources/paper-a/raw)';
 const imageWidgets=decorations(stateFor(imageLink)).filter(item=>item.spec.widget);
 assert.equal(imageWidgets.length,1);assert.equal(imageWidgets[0].spec.widget.text,imageLink);
});


test('selecting a wrapped link keeps it rendered as one widget',()=>{
 const link='[Evidence and\nReasoning](/api/workspace/resources/paper-a/raw#page=4)';
 const state=stateFor(link,link.indexOf('Reasoning'));
 const active=decorations(state);
 assert.ok(active.some(item=>item.spec.widget?.text===link));
 assert.equal(state.doc.toString(),link);
});

import {highlightEdit} from '../src/academic/noteHighlight';
import {history,undo} from '@codemirror/commands';
function markText(doc:string,anchor:number,head=anchor){
 const state=EditorState.create({doc,selection:{anchor,head},extensions:[researchMarkdownLanguage,...liveMarkdownExtensions,history()]});
 const edit=highlightEdit(state);
 return edit?state.update(edit).state:state;
}
test('highlighter toggles from a selection or caret, keeps source and supports undo',()=>{
 const text='研究重点和提示';
 const marked=markText(text,4,2);
 assert.equal(marked.doc.toString(),'研究==重点==和提示');
 assert.ok(decorations(marked).some(d=>d.from===4&&d.to===6&&d.spec.class==='markdown-live-highlight'));
 assert.equal(marked.update(highlightEdit(marked)!).state.doc.toString(),text);
 assert.equal(markText(marked.doc.toString(),5).doc.toString(),text);
 let restored='';
 undo({state:marked,dispatch:tr=>{restored=tr.state.doc.toString();}});
 assert.equal(restored,text);
});
test('multiline highlighter protects headings, lists, formulas, code and note links',()=>{
 const content='## 重要\n\n> 句子\n\n- 一\n- 二\n\n$y=x$ 和 `a==b` [来源](/file)\n\n```\n==代码==\n```';
 const marked=markText(content,0,content.length);
 assert.equal(marked.doc.toString(),'## ==重要==\n\n> ==句子==\n\n- ==一==\n- ==二==\n\n$y=x$ ==和== `a==b` [来源](/file)\n\n```\n==代码==\n```');
 assert.equal(decorations(marked).filter(d=>d.spec.class==='markdown-live-highlight').length,5);
 assert.equal(marked.update(highlightEdit(marked)!).state.doc.toString(),content);
});
test('comparison signs, code and formulas stay literal, note preview retains safe markup',()=>{
 const text='a == b == c\n\n`==code==` 和 $a==b==c$\n\n==含有 **加粗** 的段落==，==再次标记==';
 assert.equal(decorations(stateFor(text)).filter(d=>d.spec.class==='markdown-live-highlight').length,2);
 const html=renderToStaticMarkup(createElement(AiMarkdown,{text,noteHighlights:true}));
 assert.match(html,/<mark>含有 <strong>加粗<\/strong> 的段落<\/mark>，<mark>再次标记<\/mark>/);
 assert.match(html,/<code>==code==<\/code>/);
 assert.ok(!renderToStaticMarkup(createElement(AiMarkdown,{text})).includes('<mark>'));
});

test('ink can be changed and removed without nesting marks or consuming nearby text',()=>{
 const doc='前文 **结果** 后文';
 let state=stateFor(doc).update({selection:{anchor:3,head:9}}).state;
 const apply=(color:'blue'|'green'|'yellow'|null)=>{state=state.update(highlightEdit(state,color)!).state;};
 apply('blue');
 assert.equal(state.doc.toString(),'前文 ==**结果**=={.blue} 后文');
 const blue=decorations(state).find(d=>d.spec.class==='markdown-live-highlight');
 assert.equal(blue?.spec.attributes['data-ink'],'blue');
 assert.equal(state.sliceDoc(blue!.from,blue!.to),'**结果**');
 assert.match(renderToStaticMarkup(createElement(AiMarkdown,{text:state.doc.toString(),noteHighlights:true})),/<mark class="note-ink-blue"><strong>结果<\/strong><\/mark> 后文/);
 state=state.update({selection:{anchor:7}}).state;
 apply('green');assert.equal(state.doc.toString(),'前文 ==**结果**=={.green} 后文');
 apply('yellow');assert.equal(state.doc.toString(),'前文 ==**结果**== 后文');
 apply(null);assert.equal(state.doc.toString(),doc);
});

test('only invisible syntax and rendered widgets are atomic, never editable words',()=>{
 const doc='**重要** ==发现=={.purple} $x$';
 const state=stateFor(doc),hidden:string[]=[];
 state.field(markdownAtoms).between(0,doc.length,(from,to)=>{hidden.push(state.sliceDoc(from,to));});
 assert.deepEqual(hidden,['**','**','==','=={.purple}','$x$']);
 const edited=state.update({changes:{from:doc.indexOf('现'),insert:'新'}}).state;
 assert.equal(edited.doc.toString(),'**重要** ==发新现=={.purple} $x$');
 assert.equal(decorations(edited).find(d=>d.spec.class==='markdown-live-highlight')?.spec.attributes['data-ink'],'purple');
});

test('backspace and forward delete operate on the visible text at hidden Markdown boundaries',()=>{
 const erase=(text:string,from:number,to:number,backward=true)=>{
  const before=stateFor(text,backward?to:from);
  return before.update({changes:{from,to},selection:{anchor:from},userEvent:backward?'delete.backward':'delete.forward'}).state.doc.toString();
 };
 assert.equal(erase('==发现=={.blue}',4,13),'==发=={.blue}');
 assert.equal(erase('**重要**',4,6),'**重**');
 assert.equal(erase('**重要**',0,2,false),'**要**');
 assert.equal(erase('**重**',2,3),'');
 assert.equal(erase('***重***',6,7),'');
 assert.equal(erase('==发现==',0,2,false),'==现==');
 assert.equal(erase('==测🙂==',5,7),'==测==');
 const formula=stateFor('$x$',3);
 const protectedState=formula.update({changes:{from:0,to:3},userEvent:'delete.backward'}).state;
 assert.equal(protectedState.doc.toString(),'$x$');assert.equal(protectedState.selection.main.from,0);assert.equal(protectedState.selection.main.to,3);
});

test('changing highlight color remains a separate undo from subsequent text edits',()=>{
 let state=EditorState.create({doc:'==重要==',selection:{anchor:3},extensions:[researchMarkdownLanguage,...liveMarkdownExtensions,history()]});
 state=state.update(highlightEdit(state,'pink')!).state;
 state=state.update({changes:{from:state.doc.length,insert:'。'},userEvent:'input.type'}).state;
 const back=()=>undo({state,dispatch:tr=>{state=tr.state;}});
 back();assert.equal(state.doc.toString(),'==重要=={.pink}');
 back();assert.equal(state.doc.toString(),'==重要==');
});
