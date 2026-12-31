import {expect,test,type Page} from '@playwright/test';
import {PDFDocument} from 'pdf-lib';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {prepareWorkspace} from '../scripts/workspace-layout.mjs';
import {createApp} from '../server/index.ts';
import {invokeTool} from '../server/plugin/operations.ts';

// Run after the build. All writes stay in a disposable, portable workspace.
// Never connect a local client or let a test start a build, OCR or a real handoff.
test.use({channel:process.env.PLAYWRIGHT_CHANNEL,viewport:{width:1440,height:900},serviceWorkers:'block'});
const sample='固定样本后，中段命中率较低。还缺少变长输入的对照。';
const name='位置与命中率';
let base:string, parent:string, topic:string, multi:string, audit:string;
let app:Awaited<ReturnType<typeof createApp>>;
test.beforeAll(async()=>{
 parent=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ep-journey-'));
 const root=path.join(parent,'测试资料'),seedDirectory=path.join(parent,'seed');
 await fs.mkdir(root);
 const template=path.join(seedDirectory,'templates/english');
 await fs.mkdir(template,{recursive:true});
 await fs.writeFile(path.join(template,'main.tex'),'\\documentclass{article}\n\\begin{document}\nExample\n\\end{document}\n');
 await prepareWorkspace(root,{create:true,seedDirectory});
 app=await createApp({workspaceRoot:root,watch:false,externalHarness:true});
 base=await app.listen({host:'127.0.0.1',port:0});
 async function write(url:string,payload:Record<string,unknown>,method:'POST'|'PUT'|'PATCH'='POST'){
  const r=await fetch(base+url,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  expect(r.status,url).toBeLessThan(300);
  return r.json();
 }
 topic=(await write('/api/workspace/topics',{title:'位置对照',stage:'experiments'})).id;
 multi=(await write('/api/workspace/topics',{title:'第二课题'})).id;
 const notes='/api/workspace/topics/'+topic+'/notes/experiments';
 const doc=await write(notes,{requestId:'sample-1',day:'2025-01-02',expectedHash:null});
 await write(notes+'/'+doc.id,{content:'# 观察\n\n'+sample,expectedHash:doc.hash},'PUT');
 for(const [id,topicId] of [['First',topic],['Other',multi],['Another',multi]]){
  await write('/api/projects',{id,title:id,topicId});
 }
 const review=await write('/api/workspace/topics',{title:'来源版本'});
 audit=review.id;
 const entries='/api/workspace/topics/'+audit+'/entries';
 const first=await write(entries,{kind:'experiment',title:'预算记录',expectedRevision:review.revision});
 let latest=first.topic;
 for(let i=0;i<10;i++){
  const v=await write(entries,{kind:'evidence',expectedRevision:latest.revision,
   title:i===0?'输入长度对照':'条目 '+i,observation:i===0?'只测短文本':'观察 '+i,
   sources:i===0?[{kind:'research-entry',entryKind:'experiment',entryId:first.entry.id}]:[]});
  latest=v.topic;
  if(i===5)latest=(await write(entries+'/'+v.entry.id,
    {expectedRevision:latest.revision,expectedEntryRevision:1,limitations:'样例限制'},'PATCH')).topic;
 }
 await write(entries+'/'+first.entry.id,{expectedRevision:latest.revision,expectedEntryRevision:1,observation:'增补对照'},'PATCH');
 for(const id of [topic,multi]){
  const topics=(await (await fetch(base+'/api/workspace/topics')).json()).topics;
  const revision=topics.find((item:{id:string})=>item.id===id).revision;
  await write('/api/workspace/topics/'+id+'/entries',{title:'对照样例',kind:'evidence',observation:'待检查',expectedRevision:revision});
 }
});
test.afterAll(async()=>{
 await app?.close();
 if(parent)await fs.rm(parent,{recursive:true,force:true});
});
test.beforeEach(async({page})=>{
 await page.route('**/*',route=>{
  const u=new URL(route.request().url());
  if(u.origin!==base||u.pathname.startsWith('/api/host/')||
    (route.request().method()!=='GET'&&/\/(?:builds|ocr|translate|translation)\b/.test(u.pathname)))return route.abort();
  return route.continue();
 });
});
const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
const pathTo=(id:string,evidence=false)=>base+'/?plugin=1#/experiments?topic='+id+(evidence?'&view=evidence':'');
test('a selected observation keeps its source and file, maintaining another link preserves the draft',async({page})=>{
 await page.goto(pathTo(topic));
 const modal=page.getByRole('dialog');
 const line=page.locator('.research-notes-editor .cm-line').filter({hasText:sample}).first();
 await line.click();
 await page.keyboard.press('Home');
 await page.keyboard.press('Shift+End');
 await button(page,'提取证据').click();
 await expect(modal).toContainText(sample);
 await expect(page.locator('.note-highlight-popover:visible')).toHaveCount(0);
 await expect(modal.locator('.entry-source-picker li')).toHaveCount(1);
 await modal.getByLabel('研究条目标题').fill(name);
 await modal.getByLabel('研究条目标题').dispatchEvent('keydown',{key:'Escape',isComposing:true});
 await expect(modal).toBeVisible();
 await button(page,'保存证据').click();
 await expect(page.locator('.entry-detail')).toContainText(sample);
 await button(page,'用于论文').click();
 await modal.getByRole('button',{name:/main\.tex/}).click();
 const select=modal.getByLabel('选择当前文件的证据');
 await expect(select.locator('option:checked')).toContainText(name);
 await expect(modal.locator('.ep-evidence-preview')).toContainText(sample);
 await expect(modal.locator('.ep-evidence-preview')).toContainText('v1');
 const location=modal.getByLabel('证据使用位置说明');
 await location.fill('表 1');
 await button(page,'保存文件关联').click();
 await expect(button(page,'查看证据')).toBeVisible();
 const other=await select.locator('option').filter({hasText:'对照样例'}).getAttribute('value');
 await select.selectOption(other!);
 await location.fill('图 2 的草稿');
 await button(page,'解除此关联').click();
 await expect(button(page,'解除此关联')).toHaveCount(0);
 await expect(select).toHaveValue(other!);
 await expect(location).toHaveValue('图 2 的草稿');
});
test('multiple papers require a choice, and the destination alone cannot save a link',async({page})=>{
 await page.goto(pathTo(multi,true));
 await button(page,'用于论文').click();
 const modal=page.getByRole('dialog');
 await expect(modal.getByLabel('选择关联论文')).toHaveValue('');
 await modal.getByLabel('选择关联论文').selectOption('Other');
 await modal.getByRole('button',{name:/main\.tex/}).click();
 await expect(page).toHaveURL(/papers\/Other\/writing/);
 await expect(modal.getByLabel('选择当前文件的证据').locator('option:checked')).toContainText('对照样例');
 await expect(button(page,'解除此关联')).toHaveCount(0);
 await modal.getByRole('button',{name:'关闭',exact:true}).click();
 await expect(modal).toHaveCount(0);
 await page.reload();
 await expect(button(page,'研究菜单')).toBeVisible();
 await expect(modal).toHaveCount(0);
});
test('format review follows only the selected entry and stays an explicit preview',async({page})=>{
 let sends=0;
 await page.route('**/api/host/targets',route=>{
  const payload=route.request().postDataJSON();
  expect(Object.keys(payload).sort()).toEqual(['kind','text']);
  expect(payload.text).not.toContain('Example');
  return route.fulfill({json:{ticket:'check',targets:[{id:'t3',label:'T3 Code'}]}});
 });
 await page.route('**/api/host/send',route=>{sends++;return route.abort();});
 await page.goto(base+'/?plugin=1#/papers/First/writing?file=manuscript%2Fmain.tex');
 await expect(page.locator('.cm-content').filter({hasText:'Example'}).first()).toBeVisible();
 await button(page,'研究菜单').click();
 await page.getByText('交给宿主审阅',{exact:true}).click();
 await page.getByLabel('审阅重点').selectOption({label:'写作格式'});
 const preview=page.locator('.ep-host-task pre');
 await expect(preview).toContainText('从当前编译入口沿 \\input');
 await expect(preview).toContainText('paper_context.writingGuide');
 await expect(preview).toContainText('tab_and_fig');
 await expect(preview).toContainText('三条自然贡献');
 await expect(preview).toContainText('主表顺序');
 const viewport=page.viewportSize()!;
 for(const [width,height] of [[1440,900],[1152,720],[390,670],[320,540]]){
  await page.setViewportSize({width,height});
  await expect(button(page,'取消')).toBeInViewport({ratio:0.99});
  await expect(button(page,'选择宿主')).toBeInViewport({ratio:0.99});
  await expect(page.locator('.ep-host-note')).toBeInViewport({ratio:0.99});
  await expect.poll(()=>page.locator('.ep-host-task .academic-form').evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(1);
 }
 await page.setViewportSize(viewport);
 await expect(preview).toContainText('不直接改稿');
 await expect(preview).not.toContainText('Example');
 await page.getByLabel('审阅重点').selectOption('structure');
 await expect(preview).toContainText('审阅当前文件');
 await expect(preview).not.toContainText('tab_and_fig');
 await button(page,'取消').click();
 expect(sends).toBe(0);
});
test('host selection separates a draft from a send and permits a safe lookup retry',async({page})=>{
 let requests=0,sends=0;
 await page.route('**/api/host/targets',route=>route.fulfill({json:{ticket:'ticket-'+(++requests),targets:requests===1?[]:[
  {id:'codex:session-a',label:'Codex · A'},{id:'codex:session-b',label:'Codex · B'},
  {id:'t3',label:'T3'},{id:'orca',label:'Orca'},{id:'antigravity',label:'Antigravity'}
 ]}}));
 await page.route('**/api/host/send',route=>{
  sends++;
  const body=route.request().postDataJSON();
  expect(body.target).toBe('antigravity');
  expect(body.ticket).toBe('ticket-4');
  expect(body.text).not.toContain('tab_and_fig');
  expect(body.text).toContain('evidence_trace');
  expect(body.text).not.toContain('按影响大小');
  expect(body.text).not.toContain('Example');
  return route.fulfill({json:{status:'draft'}});
 });
 await page.goto(base+'/?plugin=1#/papers/First/writing?file=manuscript%2Fmain.tex');
 await expect(page.locator('.cm-content').filter({hasText:'Example'}).first()).toBeVisible();
 await page.locator('.cm-line').filter({hasText:'Example'}).first().click();
 await page.keyboard.press('Home');
 await page.keyboard.press('Shift+End');
 await button(page,'研究菜单').click();
 await page.getByText('交给宿主审阅',{exact:true}).click();
 const preview=page.locator('.ep-host-task pre');
 await expect(preview).toContainText('论文 ID "First"');
 await expect(preview).toContainText('项目内文件 "manuscript/main.tex"');
 await expect(preview).not.toContainText('papers/');
 await expect(preview).toContainText('仅审阅第 3 行');
 await expect(page.getByText(/暂未找到可用目标/)).toBeVisible();
 await button(page,'重新检测').click();
 await page.getByRole('radio',{name:/^Codex/}).check();
 await expect(button(page,'发送到 Codex')).toBeDisabled();
 await page.getByLabel('目标会话').selectOption('codex:session-a');
 await expect(button(page,'发送到 Codex')).toBeEnabled();
 await page.getByLabel('审阅重点').selectOption('format');
 await expect(preview).toContainText('仅审阅第 3 行');
 await expect(preview).toContainText('只检查指定行');
 await expect(preview).not.toContainText('从当前编译入口');
 await expect(page.getByLabel('目标会话')).toHaveValue('codex:session-a');
 await page.getByLabel('审阅重点').selectOption('evidence');
 await expect(preview).toContainText('evidence_trace');
 await expect(page.getByLabel('目标会话')).toHaveValue('codex:session-a');
 await page.getByRole('radio',{name:/Antigravity/}).check();
 expect(sends).toBe(0);
 await button(page,'打开草稿').click();
 await expect(page.getByText(/已请求打开 Antigravity 草稿/)).toBeVisible();
 expect(sends).toBe(1);
});
test('a manual audit keeps filters while inspecting results and accepts keyboard searches',async({page})=>{
 let requests=0;
 page.on('request',r=>{if(r.url().includes('/evidence-review?'))requests++;});
 await page.setViewportSize({width:390,height:840});
 await page.goto(pathTo(audit,true));
 const list=page.locator('.entry-list'),detail=page.locator('.entry-detail');
 const review=button(page,'核对全部来源');
 await expect(review).toBeVisible();
 expect(requests).toBe(0);
 await review.click();
 await expect(page.locator('.ep-review-results')).toContainText('来源变化 1');
 await expect(page.locator('.ep-review-results')).toContainText('未关联 9');
 expect(requests).toBe(2);
 await button(page,'查看需复核的 1 条').click();
 await expect(detail).toContainText('输入长度对照');
 await expect(list.getByRole('button')).toHaveCount(1);
 await expect(page.getByLabel('筛选论文证据')).toHaveValue('attention');
 await expect(page.locator('.entry-sources')).toContainText('需要复核');
 await button(page,'显示全部').click();
 await expect(list.getByRole('button')).toHaveCount(10);
 const search=page.getByLabel('搜索论文证据');
 await search.fill('观察 5');
 await expect(list.getByRole('button')).toHaveCount(1);
 await search.press('Enter');
 await expect(detail.locator('h3')).toHaveText('条目 5');
 await expect(search).toHaveValue('观察 5');
 await page.getByLabel('查看研究条目版本').selectOption('1');
 await expect(page.getByLabel('查看研究条目版本')).toHaveValue('1');
 await expect(search).toHaveValue('观察 5');
 await expect(button(page,'用于论文')).toHaveCount(0);
 await expect(page.locator('.ep-review-results')).toContainText('核对 10 条');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 await search.fill('没有这条');
 await expect(list).toContainText('没有匹配的证据');
 await button(page,'清除筛选').click();
 await expect(list.getByRole('button')).toHaveCount(10);
});
test('an unknown receipt cannot repeat a handoff',async({page})=>{
 let sends=0;
 await page.route('**/api/host/targets',r=>r.fulfill({json:{ticket:'unknown',targets:[{id:'orca',label:'Orca'}]}}));
 await page.route('**/api/host/send',r=>{sends++;return r.fulfill({status:204});});
 await page.goto(base+'/?plugin=1#/papers/First/writing?file=manuscript%2Fmain.tex');
 await expect(page.locator('.cm-content').filter({hasText:'Example'}).first()).toBeVisible();
 await button(page,'研究菜单').click();
 await page.getByText('交给宿主审阅',{exact:true}).click();
 await page.getByRole('radio',{name:/Orca/}).check();
 await button(page,'发送到 Orca').click();
 await expect(page.getByText(/避免重复发送/)).toBeVisible();
 await expect(button(page,'发送到 Orca')).toHaveCount(0);
 expect(sends).toBe(1);
});
test('writing defaults to the selected range and requires a fresh confirmation for an expanded scope',async({page})=>{
 const lookups:{kind:string;text:string}[]=[];
 let sends=0;
 await page.route('**/api/host/targets',route=>{
  lookups.push(route.request().postDataJSON());
  return route.fulfill({json:{ticket:'write-'+lookups.length,targets:[{id:'t3',label:'T3 Code'}]}});
 });
 await page.route('**/api/host/send',route=>{
  sends++;
  expect(route.request().postDataJSON()).toEqual({...lookups[1],target:'t3',ticket:'write-2'});
  return route.fulfill({json:{status:'started'}});
 });
 await page.goto(base+'/?plugin=1#/papers/First/writing?file=manuscript%2Fmain.tex');
 await page.locator('.cm-line').filter({hasText:'Example'}).first().click();
 await page.keyboard.press('Home');
 await page.keyboard.press('Shift+End');
 await button(page,'研究菜单').click();
 await page.getByRole('menuitem',{name:'交给宿主写作'}).click();
 const dialog=page.getByRole('dialog',{name:'交给宿主写作'});
 await expect(dialog.getByLabel('修改范围')).toHaveValue('selection');
 await expect(dialog.getByLabel('写回并核对后编译当前目标')).not.toBeChecked();
 await expect(button(page,'预览并选择宿主')).toBeDisabled();
 expect(lookups).toHaveLength(0);
 const viewport=page.viewportSize()!;
 await page.setViewportSize({width:320,height:540});
 await expect(button(page,'预览并选择宿主')).toBeInViewport({ratio:0.99});
 await expect.poll(()=>dialog.locator('.academic-form').evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(1);
 await page.setViewportSize(viewport);
 await dialog.getByLabel('本次写作要求').fill('用两句说明研究动机。');
 await button(page,'预览并选择宿主').click();
 const preview=dialog.locator('pre');
 await expect(preview).toContainText('第 3 行第 1 列至第 3 行第 8 列');
 await expect(preview).toContainText('本次不编译');
 await button(page,'修改任务').click();
 await dialog.getByLabel('修改范围').selectOption('manuscript');
 await dialog.getByLabel('写回并核对后编译当前目标').check();
 await button(page,'预览并选择宿主').click();
 await expect(preview).toContainText('全文（当前目标）');
 await expect(preview).toContainText('expectedSourceHash');
 await expect(preview).toContainText('expectedTargetMain');
 await expect(preview).toContainText('expectedManifestHash');
 await expect(preview).toContainText('references/access.md');
 const workspaceKey=await page.locator('meta[name="echopaper-workspace"]').getAttribute('content');
 expect(workspaceKey).toMatch(/^[a-f0-9]{32}$/);
 await expect(preview).toContainText(`workspaceKey "${workspaceKey}"`);
 const binding={workspace:path.join(parent,'测试资料'),authoring:true,allowWrite:false,allowBuild:false};
 expect(await invokeTool(binding,'paper_context',{projectId:'First'})).toMatchObject({workspaceKey,projectId:'First'});
 expect(await invokeTool(binding,'paper_resolve',{projectId:'First',targetId:'main'})).toMatchObject({workspaceKey,state:'ready'});
 await expect(preview).toContainText('change_preview');
 await expect(preview).toContainText('change_apply');
 await expect(preview).toContainText('论文 ID "First"');
 await expect(preview).toContainText('用两句说明研究动机。');
 await expect(preview).not.toContainText('Example');
 await expect(preview).not.toContainText(parent);
 await expect(preview).not.toContainText('第 3 行');
 expect(sends).toBe(0);
 await dialog.getByRole('radio',{name:/T3 Code/}).check();
 await button(page,'发送到 T3 Code').click();
 await expect(dialog.getByRole('status')).toContainText('宿主已接受启动请求');
 expect(sends).toBe(1);
 expect(lookups.map(task=>Object.keys(task).sort())).toEqual([['kind','text'],['kind','text']]);
 expect(lookups.every(task=>task.kind==='write')).toBe(true);
});
test('switching papers invalidates the open writing confirmation',async({page})=>{
 let sends=0;
 await page.route('**/api/host/targets',route=>route.fulfill({json:{ticket:'old',targets:[{id:'orca',label:'Orca'}]}}));
 await page.route('**/api/host/send',route=>{sends++;return route.abort();});
 await page.goto(base+'/?plugin=1#/papers/First/writing?file=manuscript%2Fmain.tex');
 await expect(page.locator('.cm-content').filter({hasText:'Example'}).first()).toBeVisible();
 await button(page,'研究菜单').click();
 await page.getByRole('menuitem',{name:'交给宿主写作'}).click();
 await expect(page.getByLabel('修改范围')).toHaveValue('file');
 await page.getByLabel('本次写作要求').fill('核对术语。');
 await button(page,'预览并选择宿主').click();
 await page.getByRole('radio',{name:/Orca/}).check();
 await page.evaluate(()=>{location.hash='/papers/Other/writing?file=manuscript%2Fmain.tex';});
 await expect(page.getByRole('button',{name:'切换论文'})).toContainText('Other');
 await button(page,'发送到 Orca').click();
 await expect(page.getByRole('dialog').getByRole('alert')).toContainText('请返回稿件核对后重新发起交接');
 expect(sends).toBe(0);
});
test('writing does not send a saved version that changed while the dialog was open',async({page})=>{
 let sends=0;
 await page.route('**/api/host/targets',route=>route.fulfill({json:{ticket:'old',targets:[{id:'orca',label:'Orca'}]}}));
 await page.route('**/api/host/send',route=>{sends++;return route.abort();});
 await page.goto(base+'/?plugin=1#/papers/First/writing?file=manuscript%2Fmain.tex');
 await expect(page.locator('.cm-content').filter({hasText:'Example'}).first()).toBeVisible();
 await button(page,'研究菜单').click();
 await page.getByRole('menuitem',{name:'交给宿主写作'}).click();
 await page.getByLabel('本次写作要求').fill('核对术语。');
 await button(page,'预览并选择宿主').click();
 await page.getByRole('radio',{name:/Orca/}).check();
 await page.route('**/api/projects/First/file?path=manuscript%2Fmain.tex',route=>route.fulfill({json:{
  path:'manuscript/main.tex',hash:'a'.repeat(64),content:'由外部编辑的合成稿件',
 }}));
 await button(page,'发送到 Orca').click();
 await expect(page.getByRole('dialog').getByRole('alert')).toContainText('保存版本已变化');
 expect(sends).toBe(0);
});
test('the Antigravity preview blocks oversized drafts before dispatch',async({page})=>{
 let lookups=0,sends=0;
 await page.route('**/api/host/targets',route=>route.fulfill({json:{ticket:'size-'+(++lookups),targets:[
  {id:'antigravity',label:'Antigravity'},{id:'t3',label:'T3 Code'},
 ]}}));
 await page.route('**/api/host/send',route=>{
  sends++;
  expect(route.request().postDataJSON()).toMatchObject({target:'antigravity',ticket:'size-2'});
  return route.fulfill({json:{status:'draft'}});
 });
 await page.goto(base+'/?plugin=1#/papers/First/writing?file=manuscript%2Fmain.tex');
 await expect(page.locator('.cm-content').filter({hasText:'Example'}).first()).toBeVisible();
 await button(page,'研究菜单').click();
 await page.getByRole('menuitem',{name:'交给宿主写作'}).click();
 await page.getByLabel('本次写作要求').fill('核对术语。'.repeat(100));
 await button(page,'预览并选择宿主').click();
 await page.getByRole('radio',{name:/Antigravity/}).check();
 await expect(page.getByRole('dialog').getByRole('alert')).toContainText('草稿链接限制');
 await expect(button(page,'打开草稿')).toBeDisabled();
 expect(sends).toBe(0);
 await page.getByRole('radio',{name:/T3 Code/}).check();
 await expect(button(page,'发送到 T3 Code')).toBeEnabled();
 await button(page,'修改任务').click();
 await page.getByLabel('本次写作要求').fill('核对术语与引用。');
 await button(page,'预览并选择宿主').click();
 await page.getByRole('radio',{name:/Antigravity/}).check();
 await button(page,'打开草稿').click();
 await expect(page.getByRole('dialog').getByRole('status')).toContainText('已请求打开 Antigravity 草稿');
 expect(sends).toBe(1);
});
test('a stale link or a different topic never falls back to writing another evidence item',async({page})=>{
 const topics=(await (await fetch(base+'/api/workspace/topics')).json()).topics;
 const entry=topics.find((t:{id:string})=>t.id===multi).workEntries[0];
 let writes=0;
 page.on('request',r=>{if(r.method()==='PATCH'&&r.url().includes('/entries/'))writes++;});
 for(const id of [multi,topic]){
  await page.goto(base+'/?plugin=1#/papers/Other/writing?file=manuscript%2Fmain.tex&topic='+id+'&evidence='+entry.id+'&revision=99');
  const modal=page.getByRole('dialog');
  await expect(modal).toContainText('所选证据已变更或不可用');
  await expect(button(page,'保存文件关联')).toBeDisabled();
  await modal.getByRole('button',{name:'关闭',exact:true}).click();
  await expect(modal).toHaveCount(0);
 }
 expect(writes).toBe(0);
});

test('the directory reads one metadata index and opens a document only on request',async({page})=>{
 const calls:string[]=[];
 page.on('request',r=>{const {pathname,search}=new URL(r.url());if(pathname.startsWith('/api/'))calls.push(pathname+search);});
 await page.goto(base+'/?plugin=1#/papers');
 await expect(page.locator('button.library-project-info,button.library-project-title').first()).toBeVisible();
 expect(calls.filter(x=>x.startsWith('/api/projects'))).toEqual(['/api/projects?withTopics=1']);
 expect(calls).not.toContain('/api/workspace/overview');
 await button(page,'新建或导入').click();
 await page.getByRole('menuitem',{name:'使用模板新建'}).click();
 const modal=page.getByRole('dialog',{name:'建立论文工作空间'});
 await modal.getByPlaceholder(/例如 WWW/).fill('Added');
 await modal.getByPlaceholder('填写当前论文标题').fill('独立目录验证');
 await modal.getByRole('button',{name:'建立工作空间'}).click();
 await expect(page).toHaveURL(/papers\/Added\/writing/);
 const editor=page.locator('.cm-content').filter({hasText:'Example'}).first();
 await expect(editor).toBeVisible();
 await editor.click();
 await page.keyboard.press('End');
 let resume!:()=>void;
 const gate=new Promise<void>(resolve=>{resume=resolve;});
 await page.route('**/api/projects/Added/file',async route=>{
  if(route.request().method()==='PUT')await gate;
  await route.continue();
 });
 const saving=page.waitForRequest(r=>r.method()==='PUT'&&r.url()===base+'/api/projects/Added/file');
 await page.keyboard.type(' saved-on-back');
 const returning=page.goBack();
 try{
  await saving;
  await expect(editor).toContainText('saved-on-back');
  await expect(page.locator('.library-project-info')).toHaveCount(0);
 }finally{resume();}
 await returning;
 // The browser changes the hash before an async navigation guard completes.
 await expect(page.locator('button.library-project-info,button.library-project-title').filter({hasText:'独立目录验证'})).toBeVisible();
 await expect(page).toHaveURL(/#\/papers$/);
 const saved=await fetch(base+'/api/projects/Added/file?path=manuscript%2Fmain.tex');
 expect(saved.status).toBe(200);
 expect((await saved.json()).content).toContain('saved-on-back');
 await page.locator('button.library-project-info,button.library-project-title').filter({hasText:'独立目录验证'}).click();
 await expect(editor).toContainText('saved-on-back');
 expect(calls.filter(x=>/^\/api\/projects\/(?!Added\/)/.test(x))).toEqual([]);
});

test('a missing paper cannot switch to another manuscript or start a session',async({page})=>{
 const calls:string[]=[];
 page.on('request',r=>{const {pathname}=new URL(r.url());if(pathname.startsWith('/api/projects/'))calls.push(pathname);});
 await page.goto(base+'/?plugin=1#/papers/Missing/writing?file=manuscript%2Fmain.tex');
 await expect(page).toHaveURL(/#\/papers$/);
 await expect(page.getByText('这篇论文不存在或已移入回收站，已返回论文列表。')).toBeVisible();
 await expect(page.locator('button.library-project-info,button.library-project-title').first()).toBeVisible();
 expect(calls).toEqual([]);
});

test('back navigation leaves both versions in place on a real compare-and-swap conflict',async({page})=>{
 await page.goto(base+'/?plugin=1#/papers');
 await page.locator('button.library-project-info,button.library-project-title').filter({hasText:'Another'}).click();
 const editor=page.locator('.cm-content').filter({hasText:'Example'}).first();
 await expect(editor).toBeVisible();
 const file=base+'/api/projects/Another/file';
 let attempts=0, external=0;
 await page.route(file,async route=>{
  if(route.request().method()==='PUT'&&++attempts===1){
   const {path,expectedHash}=route.request().postDataJSON();
   external=(await fetch(file,{method:'PUT',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({path,content:'External revision\n',expectedHash})})).status;
  }
  await route.continue();
 });
 await editor.click();
 await page.keyboard.press('Home');
 await page.keyboard.type('local-draft ');
 await page.goBack();
 await expect(page.getByRole('alert').filter({hasText:'检测到同时修改'})).toBeVisible();
 await expect(page).toHaveURL(/papers\/Another\/writing/);
 await expect(editor).toContainText('local-draft');
 expect(external).toBe(200);
 expect(attempts).toBe(1);
 expect((await (await fetch(file+'?path=manuscript%2Fmain.tex')).json()).content).toBe('External revision\n');
});

test('a missing topic index shows a recoverable error and never silently broadens the list',async({page})=>{
 await page.route('**/api/projects?withTopics=1',route=>route.fulfill({json:{projects:[]}}),{times:1});
 await page.goto(base+'/?plugin=1#/papers');
 await expect(page.getByRole('alert').filter({hasText:'本地服务未提供论文索引'})).toBeVisible();
 await expect(page.locator('.library-project-info')).toHaveCount(0);
 await button(page,'重试读取').click();
 await expect(page.locator('.library-project-info').first()).toBeVisible();
 await expect(page.getByText(/本地服务未提供论文索引/)).toHaveCount(0);
});

test('all papers keeps its filters and the original topic across detail, reload and browser history',async({page})=>{
 await page.goto(base+'/?plugin=1#/topics?topic='+topic);
 await expect(page.locator('.topic-return-list')).toBeVisible();
 const papers=page.getByRole('link',{name:'论文写作',exact:true});
 await papers.click();
 const list=page.locator('.library-project-info');
 const scope=page.locator('.paper-topic-caption strong');
 await expect(scope).toHaveText('全部论文');
 await expect(list.locator('.library-project-title',{hasText:/^First$/})).toHaveCount(1);
 await expect(list.locator('.library-project-title',{hasText:/^Other$/})).toHaveCount(1);
 await expect(list.locator('.library-project-title',{hasText:/^Another$/})).toHaveCount(1);
 await page.getByLabel('搜索论文').fill('Other');
 await page.getByLabel('论文排序').selectOption('name');
 const stage=page.getByLabel('筛选写作阶段');
 await stage.selectOption('writing');
 const checkAll=async()=>{
  await expect(scope).toHaveText('全部论文');
  await expect(page.getByLabel('搜索论文')).toHaveValue('Other');
  await expect(page.getByLabel('论文排序')).toHaveValue('name');
  await expect(stage).toHaveValue('writing');
  await expect(list.filter({hasText:'Other'}).first()).toBeVisible();
 };
 const open=async()=>{
  await page.locator('.library-project-info').filter({has:page.locator('.library-project-title',{hasText:/^Other$/})}).click();
  await expect(page.locator('.cm-content').first()).toBeVisible();
 };
 await open();
 await page.reload();
 await expect(page.locator('.cm-content').first()).toBeVisible();
 await page.locator('.academic-hdr-home').click();
 await checkAll();
 await open();
 await page.goBack();
 await checkAll();
 await page.goForward();
 await expect(page.locator('.cm-content').first()).toBeVisible();
 await papers.click();
 await checkAll();
 await page.getByLabel('清空搜索').click();
 await button(page,'只看当前项目').click();
 await expect(scope).toHaveText('位置对照');
 await expect(list).toHaveCount(1);
 await list.click();
 await expect(page.locator('.cm-content').first()).toBeVisible();
 await page.locator('.academic-hdr-home').click();
 await expect(scope).toHaveText('全部论文');
 await expect(list.locator('.library-project-title',{hasText:/^Other$/})).toHaveCount(1);
 await page.getByRole('link',{name:'研究总览',exact:true}).click();
 await button(page,'全部论文').click();
 await expect(scope).toHaveText('全部论文');
 await expect(list.filter({hasText:'Other'}).first()).toBeVisible();
 await expect(page.getByLabel('搜索论文')).toHaveValue('');
});

test('a topic search and a selected calendar day survive opening details and returning',async({page})=>{
 await page.goto(base+'/?plugin=1#/topics');
 const search=page.getByLabel('筛选课题');
 await search.fill('位置对照');
 await page.locator('.topic-directory-row').first().click();
 await expect(page.locator('.topic-return-list')).toBeVisible();
 await page.reload();
 await page.locator('.topic-return-list').click();
 await expect(search).toHaveValue('位置对照');
 await expect(page.locator('.topic-directory-row')).toHaveCount(1);
 await page.goto(base+'/?plugin=1#/progress?day=2025-03-12');
 const day=page.getByLabel('2025-03-12日报');
 await expect(day).toBeVisible();
 await page.getByRole('link',{name:'工作日历',exact:true}).click();
 await expect(page).toHaveURL(/progress\?day=2025-03-12$/);
 await page.getByLabel('切换研究课题范围').selectOption(topic);
 await expect(page).toHaveURL(/progress\?topic=.+&day=2025-03-12$/);
 await page.goBack();
 await expect(page.getByLabel('切换研究课题范围')).toHaveValue('');
 await expect(day).toBeVisible();
});

test('compact navigation traps focus, dismisses to its opener and keeps every section reachable',async({page})=>{
 await page.setViewportSize({width:390,height:740});
 await page.goto(base+'/?plugin=1#/home');
 const toggle=button(page,'展开研究导航');
 await toggle.click();
 const drawer=page.getByRole('dialog',{name:'研究导航'});
 await expect(drawer.getByRole('link',{name:'研究总览',exact:true})).toBeFocused();
 const brand=drawer.getByRole('link',{name:'EchoPaper 研究总览'});
 await brand.focus();
 await page.keyboard.press('Shift+Tab');
 await expect(drawer.getByRole('button').last()).toBeFocused();
 await page.keyboard.press('Tab');
 await expect(brand).toBeFocused();
 await page.keyboard.press('Escape');
 await expect(drawer).toBeHidden();
 await expect(toggle).toBeFocused();
 await toggle.click();
 await drawer.getByRole('link',{name:'工作日历',exact:true}).click();
 await expect(page.locator('.work-calendar')).toBeVisible();
 await expect(drawer).toBeHidden();
 await expect(page.locator('main')).not.toHaveAttribute('inert','');
});

test('browsing across leap day does not change the report or discard an edit',async({page})=>{
 await page.goto(base+'/?plugin=1#/progress?topic='+topic+'&day=2024-02-29');
 const grid=page.locator('.work-calendar-days');
 const day=(value:string)=>grid.locator('[data-day="'+value+'"]');
 await expect(grid.locator('[tabindex="0"]')).toHaveCount(1);
 await day('2024-02-29').focus();
 await page.keyboard.press('ArrowRight');
 await expect(day('2024-03-01')).toBeFocused();
 await expect(page.getByLabel('2024-02-29日报')).toBeVisible();
 await page.keyboard.press('PageUp');
 await expect(day('2024-02-01')).toBeFocused();
 await page.keyboard.press('End');
 await expect(day('2024-02-04')).toBeFocused();
 await page.keyboard.press('Enter');
 await expect(page.getByLabel('2024-02-04日报')).toBeVisible();
 const draft=page.locator('.daily-report textarea').first();
 await draft.fill('保留这一段未提交的进展');
 await day('2024-02-04').focus();
 await page.keyboard.press('ArrowDown');
 await expect(day('2024-02-11')).toBeFocused();
 await page.keyboard.press('Enter');
 await expect(page.locator('.daily-date-warning')).toBeVisible();
 await expect(draft).toHaveValue('保留这一段未提交的进展');
 await expect(page).toHaveURL(/day=2024-02-04/);
});

test('an interrupted lazy navigation keeps the old route painted and honors the last destination',async({page})=>{
 let release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 const module=/\/assets\/Topics-[^/]+\.js$/;
 await page.route(module,async route=>{await gate;await route.continue();});
 await page.goto(base+'/?plugin=1#/home');
 await expect(page.locator('.home-resume-open')).toBeVisible();
 const host=page.locator('.academic-route-host');
 const requested=page.waitForRequest(module);
 try{
  await page.getByRole('link',{name:'问题与选题',exact:true}).click();
  await requested;
  await expect(host).toHaveAttribute('aria-busy','true');
  await expect(host.locator('.home-resume-open')).toBeVisible();
  await expect(host.locator('.academic-route-loading')).toHaveCount(0);
  await page.getByRole('link',{name:'资料库',exact:true}).click();
  await expect(page.locator('.library-view-tabs')).toBeVisible();
 }finally{release();}
 await expect(page).toHaveURL(/#\/library/);
 await expect(host).not.toHaveAttribute('inert','');
 await expect(host.locator('.topic-directory-row')).toHaveCount(0);
});

test('library keeps the matching page through delayed pagination and failure, then retries without showing unrelated results',async({page})=>{
 await page.setViewportSize({width:390,height:670});
 let release!:()=>void,attempts=0;
 const slow=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/workspace/resources?**',async route=>{
  const params=new URL(route.request().url()).searchParams;
  const offset=Number(params.get('offset'));
  if(params.get('q'))return route.fulfill({status:503,json:{error:'搜索暂不可用'}});
  if(offset>0&&++attempts===1){
   await slow;
   return route.fulfill({status:503,json:{error:'索引暂不可用'}});
  }
  const resources=Array.from({length:60},(_,n)=>({
   id:'id-'+(offset+n),name:'paper-'+(offset+n)+'.pdf',title:'文献 '+(offset+n+1),path:'paper-'+(offset+n)+'.pdf',
   kind:'file',rootId:'sample',size:40,revision:1,tags:[],missing:false,modifiedAt:'2026-12-10',
  }));
  await route.fulfill({json:{resources,total:120,indexing:false,roots:[]}});
 });
 await page.route('**/api/workspace/bilingual/processing**',route=>route.fulfill({json:{
  revision:1,settings:{enabled:false,translateAppendix:false,engineId:'aistudio-vl',translationSourceId:null},
  statuses:{},queue:{pending:0,active:0,failed:0},choices:{engines:[],translations:[]},
 }}));
 await page.goto(base+'/?plugin=1#/library');
 const rows=page.locator('.reference-row-main'),list=page.locator('.reference-rows');
 const settings=button(page,'处理设置'),next=button(page,'下一页');
 const pager=page.getByRole('navigation',{name:'资料分页'});
 await expect(rows).toHaveCount(60);
 await settings.click();
 await expect(page.getByRole('dialog',{name:'处理设置'})).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(settings).toBeFocused();
 await next.click();
 try{
  await expect(list).toHaveAttribute('inert','');
  await expect(pager).toContainText('正在读取第 2 页');
  await expect(rows).toHaveCount(60);
  await expect(rows.first()).toContainText('文献 1');
 }finally{release();}
 await expect(page.getByRole('alert')).toContainText('第 2 页未载入，仍显示第 1 页');
 await expect(list).not.toHaveAttribute('inert','');
 await expect(rows).toHaveCount(60);
 await expect(pager).toContainText('1–60 / 120');
 await next.click();
 await expect(rows.first()).toContainText('文献 61');
 await expect(pager).toContainText('61–120 / 120');
 expect(attempts).toBe(2);
 await page.getByLabel('搜索资料',{exact:true}).fill('另一组文献');
 await expect(page.getByRole('alert')).toContainText('搜索暂不可用');
 await expect(rows).toHaveCount(0);
});

test('library progress stays passive and recovery requires an explicit credential test and resume',async({page})=>{
 let polls=0,choices=0,status=0,tests=0,resumes=0;
 const paper={id:'locked',name:'example.pdf',title:'锁定后恢复阅读',path:'example.pdf',
  kind:'file',rootId:'example',size:40,revision:1,tags:[],missing:false,modifiedAt:'2026-12-10'};
 await page.route('**/api/workspace/resources?**',route=>route.fulfill({json:{resources:[paper],total:1,indexing:false,roots:[]}}));
 await page.route('**/api/workspace/bilingual/processing**',async route=>{
  const req=route.request();
  if(req.method()==='PUT'){
   expect(req.postDataJSON()).toEqual({expectedRevision:1,enabled:true});
   resumes++;
   return route.fulfill({json:{ok:true}});
  }
  if(new URL(req.url()).searchParams.get('summary')==='1')polls++;else choices++;
  await route.fulfill({json:{
   revision:resumes+1,settings:{enabled:!!resumes,translateAppendix:false,engineId:'aistudio-vl',translationSourceId:null},
   lockedService:resumes?undefined:'ocr',statuses:{locked:{resourceId:'locked',stage:resumes?'complete':'failed',lockedService:resumes?undefined:'ocr',
    error:resumes?undefined:'钥匙串需要授权',total:12,done:resumes?12:6,pageCount:3,appendix:false}},
   queue:{pending:0,active:0,failed:resumes?0:1},
  }});
 });
 await page.route('**/api/workspace/bilingual/credential',route=>{
  status++;
  return route.fulfill({json:{engine:'unlimited-ocr',engines:{'unlimited-ocr':false,'aistudio-vl':true}}});
 });
 await page.route('**/api/workspace/bilingual/credential/test',route=>{
  expect(route.request().postDataJSON()).toEqual({engine:'aistudio-vl'});
  tests++;
  if(tests===1)return route.fulfill({status:403,json:{error:'用户已取消，原凭据已保留',code:'credential_locked'}});
  return route.fulfill({json:{ok:true,message:'模拟凭据验证通过'}});
 });
 await page.goto(base+'/?plugin=1#/library');
 const open=button(page,'打开 OCR 设置');
 await expect(open).toBeVisible();
 await expect(page.locator('.reference-row-main .processing-badge')).toHaveText('等待钥匙串授权');
 await expect(page.locator('.reference-retry')).toHaveCount(0);
 await expect(page.getByRole('button',{name:/重试本页失败项/})).toHaveCount(0);
 const first=polls;
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect.poll(()=>polls).toBeGreaterThan(first);
 expect({choices,status,tests,resumes}).toEqual({choices:0,status:0,tests:0,resumes:0});
 await open.click();
 const verify=button(page,'测试凭据');
 await expect(verify).toBeEnabled();
 expect(status).toBe(1);
 expect(tests).toBe(0);
 await verify.click();
 await expect(page.getByText('用户已取消，原凭据已保留')).toBeVisible();
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect.poll(()=>polls).toBeGreaterThan(first+1);
 expect(tests).toBe(1);
 await verify.click();
 await expect(page.getByText('模拟凭据验证通过')).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(verify).toBeHidden();
 await expect(open).toBeFocused();
 expect(resumes).toBe(0);
 await page.getByRole('checkbox',{name:'自动 OCR 与翻译'}).check();
 await expect(open).toBeHidden();
 await expect(page.locator('.reading-processing-summary')).toContainText('1/1 篇已缓存');
 expect({tests,resumes,choices}).toEqual({tests:2,resumes:1,choices:0});
});

test('manual full-text translation stops on locked credentials, saves in-flight results and resumes missing paragraphs only',async({page})=>{
 const paper={id:'example',name:'example.pdf',title:'翻译恢复',path:'example.pdf',kind:'file',rootId:'source',
  size:400,revision:1,tags:[],missing:false,modifiedAt:'2026-12-10',hash:'source-hash'};
 const pdf=await PDFDocument.create();
 const pages=Array.from({length:12},(_,i)=>{
  const text=`Our synthetic study compares the results of experiment number ${i+1}.`;
  pdf.addPage([540,720]).drawText(text,{x:30,y:610,size:12});
  return {page_num:i,meta:{page_width:540,page_height:720},layouts:[{layout_id:'body-'+i,type:'text',text,position:[30,100,461,18]}]};
 });
 const data=Buffer.from(await pdf.save());
 const saved:Record<string,string>={},requests:string[]=[];
 let locked=true;
 const mock=(url:string,json:object)=>page.route('**/api/'+url,route=>route.fulfill({json}));
 await mock('workspace/resources?**',{resources:[paper],total:1,indexing:false,roots:[]});
 await mock('workspace/resources/example',{resource:paper});
 await page.route('**/api/workspace/resources/example/raw**',route=>route.fulfill({contentType:'application/pdf',body:data}));
 await mock('workspace/resources/example/reading',{hash:null,document:{version:1,resourceId:paper.id,content:'',notes:[]}});
 await mock('workspace/resources/example/bilingual',{parsed:true,stale:false,translations:saved,layout:{
  version:1,resourceId:paper.id,sourceHash:paper.hash,parsedAt:'2026-12-10',pageCount:12,costPages:12,pages}});
 await mock('workspace/bilingual/processing**',{
  revision:1,settings:{enabled:false,translateAppendix:false,engineId:'aistudio-vl',translationSourceId:'s1'},
  statuses:{},queue:{pending:0,active:0,failed:0},
 });
 await mock('ai/providers',{
  revision:'fixture',translationLayout:'stack',assistant:{modelIds:[],roles:[]},
  providers:[{id:'text',kind:'niutrans',label:'模拟翻译',baseUrl:'https://example.invalid',auth:'bearer',enabled:true,configured:true}],
  models:[{id:'m1',providerId:'text',label:'本地样例',enabled:true,configured:true}],
  translations:[{id:'s1',modelId:'m1',label:'示例',enabled:true,color:'#123456'}],
 });
 await page.route('**/api/workspace/resources/example/bilingual/translations',route=>{
  const {sourceHash,entries}=route.request().postDataJSON();
  expect(sourceHash).toBe(paper.hash);
  Object.assign(saved,entries);
  return route.fulfill({json:{ok:true}});
 });
 // Let one successful in-flight block finish after the credential error.
 await page.route('**/api/ai/translate',async route=>{
  requests.push(route.request().postDataJSON().text);
  const n=requests.length;
  if(locked&&n>1)return route.fulfill({status:403,json:{code:'credential_locked',error:'登录钥匙串需要授权。'}});
  if(n===1)await page.waitForTimeout(150);
  const events=[{type:'delta',text:'合成译文 '+n},{type:'done',finishReason:'stop'}];
  await route.fulfill({contentType:'application/x-ndjson',body:events.map(event=>JSON.stringify(event)).join('\n')+'\n'});
 });
 await page.goto(base+'/?plugin=1#/library');
 await page.locator('.reference-row-main').first().click();
 await button(page,'双语对照').click();
 const start=page.getByRole('button',{name:/^翻译（\d+）$/});
 await expect(start).toHaveText('翻译（12）');
 await start.click();
 await expect(page.locator('.bi-error')).toContainText('登录钥匙串需要授权');
 const setup=button(page,'打开翻译设置');
 await page.setViewportSize({width:390,height:740});
 await expect(setup).toBeInViewport();
 await setup.click();
 await expect(page.getByRole('dialog')).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(setup).toBeFocused();
 await expect(start).toHaveText('翻译（11）');
 expect(requests.length).toBeLessThanOrEqual(3);
 expect(Object.values(saved)).toEqual(['合成译文 1']);
 const firstRound=requests.length;
 locked=false;
 await start.click();
 await expect(page.locator('.bi-notice')).toContainText('正文翻译完成');
 expect(requests.slice(firstRound)).toHaveLength(11);
 expect(requests.slice(firstRound)).not.toContain(requests[0]);
 expect(Object.keys(saved)).toHaveLength(12);
});

test('quick search respects Chinese composition, blocks stale Enter and keeps its list while loading more',async({page})=>{
 const terms:string[]=[];
 let failed=false;
 let release!:()=>void;
 const slow=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/workspace/resources?**',async route=>{
  const params=new URL(route.request().url()).searchParams;
  const term=params.get('q')??'';
  terms.push(term);
  if(term==='新检索')await slow;
  if(term==='重试'&&!failed){
   failed=true;
   await route.fulfill({status:503,json:{message:'索引暂不可用'}});
   return;
  }
  const total=term?1:66;
  const resources=Array.from({length:Math.min(total,Number(params.get('limit')))},(_,n)=>({
   id:'id-'+n,name:'sample-'+n+'.pdf',title:(term||'文献')+' '+(n+1),path:'sample-'+n+'.pdf',
   kind:'file',rootId:'sample',size:40,revision:1,tags:[],missing:false,modifiedAt:'2026-12-10',
  }));
  await route.fulfill({json:{resources,total,indexing:false,roots:[]}});
 });
 await page.goto(base+'/?plugin=1#/home');
 const opener=button(page,'查找文献和资料');
 await opener.click();
 const picker=page.getByRole('dialog',{name:'查找本地资料'});
 const input=picker.getByLabel('搜索本地资料');
 const items=picker.locator('.paper-picker-item');
 await expect(input).toBeFocused();
 await expect(items).toHaveCount(40);
 await picker.getByRole('button',{name:'显示更多'}).click();
 await expect(items).toHaveCount(66);
 expect(await picker.locator('.paper-picker-list').evaluate(node=>node.scrollTop)).toBeGreaterThan(0);
 await input.focus();
 await input.dispatchEvent('compositionstart');
 await input.fill('xin');
 // Exceed the debounce while the IME still owns the text.
 await page.waitForTimeout(270);
 expect(terms).not.toContain('xin');
 const requested=page.waitForRequest(r=>new URL(r.url()).searchParams.get('q')==='新检索');
 await input.fill('新检索');
 await input.dispatchEvent('compositionend');
 try{
  await requested;
  await expect(items).toHaveCount(66);
  await input.press('Enter');
  await expect(picker).toBeVisible();
  await expect(page.locator('.global-reader-dock')).toBeHidden();
 }finally{release();}
 await expect(items).toHaveCount(1);
 await expect(items.first()).toContainText('新检索 1');
 await input.fill('重试');
 await expect(picker.getByRole('alert')).toBeVisible();
 await picker.getByRole('button',{name:'重试',exact:true}).click();
 await expect(items.first()).toContainText('重试 1');
 await expect(input).toHaveValue('重试');
 await input.focus();
 await input.press('Escape');
 await expect(opener).toBeFocused();
});

test('a burst of mixed workspace events invalidates files, builds and references once',async({page})=>{
 await page.addInitScript(()=>{
  const BrowserSource=window.EventSource;
  window.EventSource=class extends BrowserSource{
   constructor(url:string|URL,init?:EventSourceInit){
    super(url,init);
    window.addEventListener('fixture-events',()=>{
     if(this.readyState===BrowserSource.CLOSED)return;
     for(const path of ['manuscript/secondary.tex','manuscript/ref.bib','notes/plain.md']){
      this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'file.changed',projectId:'First',path})}));
     }
    });
   }
  };
 });
 const resources=['files','references','builds'];
 const initial=resources.map(key=>page.waitForResponse(r=>new URL(r.url()).pathname==='/api/projects/First/'+key));
 await page.goto(base+'/?plugin=1#/papers/First/writing');
 await Promise.all(initial);
 await expect(page.locator('.source-editor .cm-content')).toBeVisible();
 const calls:string[]=[];
 page.on('request',request=>{
  const path=new URL(request.url()).pathname;
  if(path.startsWith('/api/projects/First/')&&resources.includes(path.split('/').pop()!))calls.push(path.split('/').pop()!);
 });
 await page.evaluate(()=>window.dispatchEvent(new Event('fixture-events')));
 await expect.poll(()=>calls.slice().sort()).toEqual(resources.sort());
 await expect(page.locator('.source-editor .cm-content')).toBeVisible();
});

test('refresh on a filtered library keeps the same document and search scope',async({page})=>{
 await page.goto(base+'/?plugin=1#/library');
 const input=page.locator('.reference-search input').first();
 const matching=(url:string)=>new URL(url).pathname==='/api/workspace/resources'&&new URL(url).searchParams.get('q')==='标题条件';
 const first=page.waitForResponse(r=>matching(r.url()));
 await input.fill('标题条件');
 await first;
 const handle=await input.elementHandle();
 const second=page.waitForResponse(r=>matching(r.url()));
 await button(page,'刷新工作台').click();
 await second;
 expect(await handle.evaluate(node=>node.isConnected)).toBe(true);
 await expect(input).toHaveValue('标题条件');
});

test('a sole topic opens by default but an explicit all-topics choice survives reload',async({page})=>{
 await page.route(/\/api\/workspace\/overview(?:\?.*)?$/,async route=>{
  const response=await route.fetch();
  const data=await response.json();
  await route.fulfill({response,json:{...data,topics:data.topics.filter((item:{id:string})=>item.id===topic)}});
 });
 await page.goto(base+'/?plugin=1#/experiments');
 const scope=page.getByLabel('切换研究课题范围');
 await expect(scope).toHaveValue(topic);
 await scope.selectOption('');
 await expect(scope).toHaveValue('');
 await expect(page.locator('.notebook-topic-picker')).toBeVisible();
 await page.reload();
 await expect(scope).toHaveValue('');
 await page.locator('.notebook-topic-picker button').first().click();
 await expect(scope).toHaveValue(topic);
 await expect(page).toHaveURL(new RegExp('/experiments[?]topic='+topic+'$'));
});

test('opening a single manuscript retries the scoped index without disturbing the editor when switching papers',async({page})=>{
 const calls:string[]=[];
 let first=true;
 await page.route('**/api/projects?**',async route=>{
  const url=new URL(route.request().url());
  calls.push(url.search);
  if(first){
   first=false;
   return route.fulfill({status:503,json:{error:'测试索引暂不可读'}});
  }
  return route.continue();
 });
 const target='/api/projects?withTopics=1&paperId=First';
 const direct=await (await fetch(base+target)).json();
 expect(direct.projects.map((p:{id:string})=>p.id)).toEqual(['First']);
 expect(direct.paperTopics.some((t:{id:string})=>t.id===topic)).toBe(true);
 expect((await (await fetch(base+'/api/projects?paperId=Missing')).json()).projects).toEqual([]);
 await page.goto(base+'/?plugin=1#/papers/First/writing');
 const error=page.getByRole('alert').filter({hasText:'测试索引暂不可读'});
 await expect(error).toBeVisible();
 await error.getByRole('button',{name:'重新读取'}).click();
 const editor=page.locator('.source-editor .cm-content');
 await expect(editor).toBeVisible();
 expect(calls).toEqual(['?withTopics=1&paperId=First','?withTopics=1&paperId=First']);
 const session=await editor.elementHandle();
 const before=await editor.innerText();
 await button(page,'切换论文').click();
 const dialog=page.getByRole('dialog',{name:'切换论文'});
 const filter=dialog.getByRole('searchbox');
 await expect(filter).toBeFocused();
 await expect(dialog.getByText('Other',{exact:true})).toBeVisible();
 await expect(editor).toHaveText(before,{useInnerText:true});
 expect(await session.evaluate(node=>node.isConnected)).toBe(true);
 await page.keyboard.press('Escape');
 await expect(dialog).toBeHidden();
 await expect(button(page,'切换论文')).toBeFocused();
 await button(page,'切换论文').click();
 await filter.fill('无匹配的标题');
 await expect(dialog.getByRole('status')).toContainText('没有符合条件');
 await filter.fill('Other 第二课题');
 await expect(dialog.locator('nav button')).toHaveCount(2);
 await filter.press('Enter');
 await expect(dialog).toBeVisible();
 await filter.fill('Another 第二课题');
 await expect(dialog.locator('nav button')).toHaveCount(1);
 await filter.press('Enter');
 await expect(dialog).toBeHidden();
 await expect(page).toHaveURL(/papers\/Another\/writing/);
 await expect(editor).toBeVisible();
 expect(calls.slice(2)).toEqual(['?withTopics=1']);
});

test('a live editor stays available and pauses autosave while the manuscript is missing from the directory',async({page})=>{
 const file=base+'/api/projects/First/file';
 let hide=true;
 const writes:Array<{expectedHash:string;content:string}>=[];
 await page.route(file,async route=>{
  if(route.request().method()==='PUT')writes.push(route.request().postDataJSON());
  await route.continue();
 });
 await page.route('**/api/projects?withTopics=1',async route=>{
  if(!hide)return route.continue();
  const result=await route.fetch();
  const data=await result.json();
  data.projects=data.projects.filter((p:{id:string})=>p.id!=='First');
  return route.fulfill({json:data});
 });
 await page.goto(base+'/?plugin=1#/papers/First/writing');
 const editor=page.locator('.source-editor .cm-content');
 await expect(editor).toContainText('Example');
 const session=await editor.elementHandle();
 const original=await (await fetch(file+'?path=manuscript%2Fmain.tex')).json();
 await editor.click();
 await page.keyboard.insertText('local-only');
 await button(page,'切换论文').click();
 await expect(page.getByRole('dialog').getByText('Other',{exact:true})).toBeVisible();
 await page.keyboard.press('Escape');
 const warning=page.getByRole('alert').filter({hasText:'已暂停自动保存'});
 await expect(warning).toBeVisible();
 await expect(editor).toContainText('local-only');
 await expect(page.locator('.compile-button')).toBeDisabled();
 const downloading=page.waitForEvent('download');
 await warning.getByRole('button',{name:'下载草稿'}).click();
 const draft=await downloading;
 expect(await fs.readFile(await draft.path(),'utf8')).toContain('local-only');
 await page.waitForTimeout(1250);
 expect(writes).toHaveLength(0);
 hide=false;
 await warning.getByRole('button',{name:'重新读取'}).click();
 await expect(warning).toBeHidden();
 expect(await session.evaluate(node=>node.isConnected)).toBe(true);
 await expect.poll(()=>writes.length).toBe(1);
 expect(writes[0].expectedHash).toBe(original.hash);
 expect(writes[0].content).toContain('local-only');
 await expect(page.locator('.source-save-state')).toContainText('已保存');
});

test('quick search distinguishes indexing from no matches and picks up the finished scan',async({page})=>{
 let requests=0;
 await page.route('**/api/workspace/resources?**',async route=>{
  const indexing=++requests===1;
  const resources=indexing?[]:[{id:'just-found',name:'evidence.pdf',title:'新加入的文献',
   path:'evidence.pdf',kind:'file',rootId:'seed',size:12,revision:1,tags:[],missing:false,modifiedAt:'2026-12-19'}];
  return route.fulfill({json:{resources,total:resources.length,indexing,roots:[]}});
 });
 await page.goto(base+'/?plugin=1#/home');
 await button(page,'查找文献和资料').click();
 const picker=page.getByRole('dialog',{name:'查找本地资料'});
 await expect(picker.getByText('正在建立文件索引…')).toBeVisible();
 await expect(picker.locator('.paper-picker-item')).toContainText('新加入的文献');
 await expect(picker.getByLabel('搜索本地资料')).toBeFocused();
 expect(requests).toBe(2);
});

test('presentation links batch missing source names while preserving selection order',async({page})=>{
 const requested=Array.from({length:105},(_,i)=>'source-'+i);
 const batches:string[][]=[],singles:string[]=[];
 page.on('request',req=>{
  const url=new URL(req.url());
  if(url.pathname.startsWith('/api/workspace/resources/'))singles.push(url.pathname);
 });
 await page.route('**/api/workspace/resources?**',async route=>{
  const ids=new URL(route.request().url()).searchParams.get('ids')!.split(',');
  batches.push(ids);
  const resources=ids.map(id=>({id,title:'文献 '+id,name:id+'.pdf',path:id+'.pdf',kind:'file',rootId:'seed',size:10,tags:[],revision:1,modifiedAt:'2026-12-19'})).reverse();
  await route.fulfill({json:{resources,total:ids.length,roots:[],indexing:false}});
 });
 await page.goto(base+'/?plugin=1#/presentations?'+requested.map(id=>'resource='+id).join('&'));
 const fields=page.locator('.presentation-library-selection label');
 await expect(fields).toHaveCount(requested.length);
 await expect(fields.first()).toContainText('文献 source-0');
 await expect(fields.last()).toContainText('文献 source-104');
 await fields.first().getByRole('checkbox').uncheck();
 await expect(page.locator('.presentation-library-selection legend')).toContainText('104 篇');
 expect(batches).toHaveLength(2);
 expect(batches.flat()).toEqual(requested);
 expect(singles).toEqual([]);
});
