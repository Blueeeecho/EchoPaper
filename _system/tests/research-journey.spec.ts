import {expect,test,type Page} from '@playwright/test';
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
