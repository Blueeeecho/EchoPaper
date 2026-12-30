import {expect, test as baseTest, type Page} from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {prepareWorkspace} from '../scripts/workspace-layout.mjs';
import {createApp} from '../server/index.ts';
import type {FileDocument} from '../shared/types';

const main = 'manuscript/main.tex';
const second = 'manuscript/second.tex';
const third = 'manuscript/third.tex';
const manuscript = '\\documentclass{article}\n\\begin{document}\nContinuity baseline\n\\end{document}\n';
const files = {[main]: manuscript, [second]: 'Second section\n', [third]: 'Third section\n'};
const project = '/api/projects/Continuity';
const writing = '/#/papers/Continuity/writing';
const editor = (page: Page) => page.locator('.source-editor .cm-content');
const button = (page: Page, name: string) => page.getByRole('button', {name, exact: true});
const row = (page: Page, file: string) => page.locator('[data-file-path="' + file + '"]');

interface Workspace {
  base: string;
  read: (file: string) => Promise<FileDocument>;
  externalEdit: (file: FileDocument, content: string) => Promise<void>;
}

// Separate disposable workspaces, including a real non-harness installation. No running
// workbench, model, compiler, user template or external service participates in these tests.
const test = baseTest.extend<{standalone: boolean; workspace: Workspace}>({
  standalone: [false, {option: true}],
  workspace: async ({page, standalone}, use) => {
    const parent = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'ep-continuity-'));
    const root = path.join(parent, 'workspace');
    const seedDirectory = standalone ? path.join(root, 'shared') : path.join(parent, 'seed');
    const template = path.join(seedDirectory, 'templates/english');
    let app: Awaited<ReturnType<typeof createApp>> | undefined;
    const originalDist = process.env.WORKBENCH_DIST_DIR;
    try {
      await fs.mkdir(root);
      await fs.mkdir(template, {recursive: true});
      for (const [name, content] of Object.entries(files)) {
        await fs.writeFile(path.join(template, path.basename(name)), content);
      }
      if (standalone) await fs.mkdir(path.join(root, 'papers'));
      await prepareWorkspace(root, {create: !standalone, seedDirectory});
      process.env.WORKBENCH_DIST_DIR ??= fileURLToPath(new URL('../dist/', import.meta.url));
      app = await createApp({
        workspaceRoot: root, watch: false, externalHarness: !standalone,
        ai: {getKey: async () => '', fetch: async () => { throw new Error('Offline editor fixture'); }},
      });
      const base = await app.listen({host: '127.0.0.1', port: 0});
      const headers = {'Content-Type': 'application/json'};
      const created = await fetch(base + '/api/projects', {
        method: 'POST', headers, body: JSON.stringify({id: 'Continuity', title: 'Continuity'}),
      });
      expect(created.status, await created.text()).toBe(201);
      await page.route('**/*', route => {
        const {origin, pathname} = new URL(route.request().url());
        if (origin !== base || /^\/api\/(?:ai|host|conferences|translation|ocr)\b/.test(pathname)) return route.abort();
        if (route.request().method() !== 'GET' && !/\/(?:file|editor-sessions)(?:\/|$)/.test(pathname)) return route.abort();
        return route.continue();
      });
      await use({
        base,
        async read(file) {
          const response = await fetch(base + project + '/file?path=' + encodeURIComponent(file));
          expect(response.status).toBe(200);
          return response.json();
        },
        async externalEdit(file, content) {
          const response = await fetch(base + project + '/file', {
            method: 'PUT', headers, body: JSON.stringify({path: file.path, content, expectedHash: file.hash}),
          });
          expect(response.status, await response.text()).toBe(200);
        },
      });
    } finally {
      if (originalDist === undefined) delete process.env.WORKBENCH_DIST_DIR;
      await app?.close();
      await fs.rm(parent, {recursive: true, force: true});
    }
  },
});
test.use({channel: process.env.PLAYWRIGHT_CHANNEL, viewport: {width: 1440, height: 900}, serviceWorkers: 'block'});

async function openEditor(page: Page, workspace: Workspace) {
  await page.goto(workspace.base + writing);
  await expect(editor(page)).toContainText('Continuity baseline');
  await expect(page).toHaveURL(workspace.base + writing + '?file=' + encodeURIComponent(main));
  await button(page, '展开项目文件').click();
  await expect(row(page, second)).toBeVisible();
}

async function typeMarker(page: Page, marker: string) {
  await editor(page).click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(marker);
  await expect(editor(page)).toContainText(marker);
}

// Commit to disk, then hold the first response until the user has completed the next action.
async function holdFirstSave(page: Page, workspace: Workspace) {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let committed = false;
  await page.route(workspace.base + project + '/file', async route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    const response = await route.fetch();
    committed = response.ok();
    await gate;
    await route.fulfill({response});
  }, {times: 1});
  return {release, wait: () => expect.poll(() => committed).toBe(true)};
}

test('undoing a persisted local draft before autosave keeps the original after reopening', async ({page, workspace}) => {
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'PUT' && request.url() === workspace.base + project + '/file') writes.push(request.postDataJSON().path);
  });
  // Advance the draft debounce without crossing the autosave boundary, independent of CPU load.
  const now = Date.now();
  await page.clock.install({time: now});
  await openEditor(page, workspace);
  await page.clock.pauseAt(now + 60_000);
  const marker = 'persisted-then-undone';
  await typeMarker(page, marker);
  await page.clock.runFor(650);
  expect(await page.evaluate(text => Object.values(localStorage).some(value => value.includes(text)), marker)).toBe(true);
  await button(page, '撤销').click();
  await expect(editor(page)).not.toContainText(marker);
  await page.clock.resume();
  await row(page, second).click();
  await expect(editor(page)).toContainText('Second section');
  await row(page, main).click();
  await expect(editor(page)).toContainText('Continuity baseline');
  await page.clock.runFor(1800);
  await expect(editor(page)).not.toContainText(marker);
  expect(writes).toEqual([]);
  expect((await workspace.read(main)).content).toBe(manuscript);
});

test('undo during an in-flight autosave survives switching files and returning', async ({page, workspace}) => {
  await openEditor(page, workspace);
  const save = await holdFirstSave(page, workspace);
  const marker = 'undo-in-flight';
  try {
    await typeMarker(page, marker);
    await save.wait();
    expect((await workspace.read(main)).content).toContain(marker);
    await button(page, '撤销').click();
    await expect(editor(page)).not.toContainText(marker);
    await row(page, second).click();
  } finally {
    save.release();
  }
  await expect(editor(page)).toContainText('Second section');
  await expect.poll(async () => (await workspace.read(main)).content).toBe(manuscript);
  await row(page, main).click();
  await expect(editor(page)).toContainText('Continuity baseline');
  await expect(editor(page)).not.toContainText(marker);
});

test('opening the research note waits for the existing save and never writes a newer draft', async ({page, workspace}) => {
  await openEditor(page, workspace);
  const save = await holdFirstSave(page, workspace);
  const requests: string[] = [];
  page.on('request', request => {
    if (request.method() !== 'GET' && /\/(file|builds)$/.test(request.url())) requests.push(request.method());
  });
  try {
    await typeMarker(page, 'persisted');
    await save.wait();
    await typeMarker(page, 'newer draft');
    await button(page, '研究菜单').click();
    await page.getByRole('menuitem', {name: '研究依据', exact: true}).click();
  } finally { save.release(); }
  await expect(page.getByText('请先保存当前文件，再打开研究依据。')).toBeVisible();
  await expect(editor(page)).toContainText('newer draft');
  expect(requests).toEqual(['PUT']);
  await expect.poll(async () => (await workspace.read(main)).content).toContain('newer draft');
  await button(page, '研究菜单').click();
  await page.getByRole('menuitem', {name: '研究依据', exact: true}).click();
  await expect(page).toHaveURL(/research-basis\.md/);
  expect(requests).toEqual(['PUT', 'PUT']);
});

test('each visible toolbar control remains clickable across compact widths', async ({page, workspace}) => {
  await page.goto(workspace.base + writing);
  await expect(editor(page)).toContainText('Continuity baseline');
  await expect(page.getByRole('spinbutton', {name: '跳转 PDF 页码'})).toHaveCount(0);
  const controls = page.locator('.writing-toolbar-controls :is(button,select):visible');
  for (const width of [320, 365, 390, 430, 441, 480, 500, 520, 521, 610, 680, 800, 1024, 1280]) {
    await page.setViewportSize({width, height: 700});
    await expect.poll(() => controls.evaluateAll(elements => elements.flatMap(el => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return r.width < 24 || r.left < -1 || r.right > innerWidth + 1 || !el.contains(hit)
        ? [el.getAttribute('aria-label') || el.textContent] : [];
    })), {message: 'toolbar at ' + width + ' px'}).toEqual([]);
  }
});

test('a real external file event shortly after autosave updates the editor without another save', async ({page, workspace}) => {
  const now = Date.now();
  await page.clock.setFixedTime(now);
  await openEditor(page, workspace);
  // Observe the build-list invalidation to ensure that the browser processed its own SSE event.
  const selfRefresh = page.waitForResponse(response => response.url() === workspace.base + project + '/builds');
  await typeMarker(page, 'browser-change');
  await expect(page.locator('.source-save-state')).toContainText('已保存');
  await selfRefresh;
  const saved = await workspace.read(main);
  expect(saved.content).toContain('browser-change');
  await page.clock.setFixedTime(now + 500);
  await workspace.externalEdit(saved, 'External revision after save\n');
  await expect(editor(page)).toContainText('External revision after save');
  await expect(editor(page)).not.toContainText('browser-change');
  await expect(page.locator('.source-save-state')).toContainText('已保存');
});

test.describe('standalone workbench', () => {
  test.use({standalone: true});
  test('writing provenance colors only accepted AI edits, retains manual changes and survives reload', async ({page,workspace}) => {
    await openEditor(page, workspace);
    await page.getByRole('button',{name:'视图菜单'}).click();
    await page.getByRole('menuitemcheckbox',{name:'文字来源'}).click();
    await expect(page.getByLabel('文字来源图例')).toBeVisible();
    // Historical manuscript text has unknown origin, not an inferred human/AI label.
    await expect(editor(page).locator('[class*="cm-provenance-"]')).toHaveCount(0);
    const line=editor(page).locator('.cm-line').filter({hasText:'Continuity baseline'});
    await line.click();
    await page.keyboard.press('End');
    await page.keyboard.insertText(' Human');
    await expect(editor(page).locator('.cm-provenance-human')).toHaveText(' Human');
    await expect.poll(async()=> (await workspace.read(main)).content).toContain('Continuity baseline Human');
    await page.route('**/api/ai/config',route=>route.fulfill({json:{configured:true,defaultModel:'fixture',models:[{id:'fixture',label:'Fixture',configured:true,efforts:['medium']}]}}));
    await page.route('**/api/ai/chat',route=>route.fulfill({contentType:'application/x-ndjson',body:[
      JSON.stringify({type:'delta',text:'Continuity baseline Human improved'}),
      JSON.stringify({type:'done',model:'fixture',finishReason:'stop'})
    ].join('\n')+'\n'}));
    await page.route('**/api/projects/Continuity/checkpoints',route=>route.continue());
    await line.click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await button(page,'AI 选区润色').click();
    await page.getByRole('button',{name:'表达润色'}).click();
    await page.getByRole('button',{name:'生成建议'}).click();
    await page.getByRole('button',{name:'接受所选修改'}).click();
    await expect(page.getByRole('dialog',{name:'AI 修改差异审阅'})).toHaveCount(0);
    await expect(editor(page).locator('.cm-provenance-ai')).toHaveText(' improved');
    await expect(editor(page).locator('.cm-provenance-human')).toHaveText(' Human');
    await line.click();
    await page.keyboard.press('End');
    for(let i=0;i<8;i++)await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.insertText('reworked');
    await expect(editor(page).locator('.cm-provenance-mixed')).toHaveText('reworked');
    await button(page,'撤销').click();
    await expect(editor(page).locator('.cm-provenance-ai')).toHaveText(' improved');
    await button(page,'重做').click();
    await expect(editor(page).locator('.cm-provenance-mixed')).toHaveText('reworked');
    await expect.poll(async()=> (await workspace.read(main)).content).toContain('Continuity baseline Human reworked');
    await page.reload();
    await expect(editor(page).locator('.cm-provenance-mixed')).toHaveText('reworked');
    await expect(editor(page).locator('.cm-provenance-human')).toHaveText(' Human');
    await page.getByRole('button',{name:'视图菜单'}).click();
    await page.getByRole('menuitemcheckbox',{name:'文字来源'}).click();
    await expect(editor(page).locator('[class*="cm-provenance-"]')).toHaveCount(0);
    expect((await workspace.read(main)).content).toContain('Continuity baseline Human reworked');
  });

  test('the directory never opens a hidden editor or saves a recovered draft', async ({page, workspace}) => {
    const baseline = await workspace.read(main);
    const requests: string[] = [];
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.pathname.startsWith(project + '/') && /\/(?:files?|references|builds|editor-sessions)(?:\/|$)/.test(url.pathname)) {
        requests.push(request.method() + ' ' + url.pathname);
      }
    });
    await page.addInitScript(({file, hash}) => {
      localStorage.setItem('motai:project', 'Continuity');
      localStorage.setItem('motai:draft:Continuity:' + file, JSON.stringify({
        content: 'Recovered standalone draft', baseHash: hash, updatedAt: Date.now(),
      }));
    }, {file: main, hash: baseline.hash});
    await page.clock.install();
    await page.goto(workspace.base + '/#/papers');
    await expect(page.locator('meta[name="echopaper-harness"]')).toHaveCount(0);
    const paper = page.locator('button.library-project-info').filter({hasText: 'Continuity'});
    await expect(paper).toBeVisible();
    await page.clock.runFor(2000);
    expect(requests).toEqual([]);
    expect((await workspace.read(main)).hash).toBe(baseline.hash);
    await paper.click();
    await expect(editor(page)).toContainText('Recovered standalone draft');
  });
});

test('a failed file tree still opens the main document and retries without replacing the editor', async ({page, workspace}) => {
  await page.route(workspace.base + project + '/files', route =>
    route.fulfill({status: 503, json: {error: '测试文件列表暂不可读'}}), {times: 1});
  await page.goto(workspace.base + writing);
  await expect(page.getByRole('button', {name: /^(展开|收起)项目文件$/})).toBeVisible();
  if (await button(page, '展开项目文件').isVisible()) await button(page, '展开项目文件').click();
  const retry = button(page, '重新读取文件列表');
  await expect(retry).toBeVisible();
  await expect(editor(page)).toContainText('Continuity baseline');
  const session = await editor(page).elementHandle();
  await typeMarker(page, 'retained-on-retry');
  await retry.click();
  await expect(retry).toBeHidden();
  await expect(row(page, second)).toBeVisible();
  expect(await session.evaluate(node => node.isConnected)).toBe(true);
  await expect(editor(page)).toContainText('retained-on-retry');
});

test('two browser back steps during a delayed save keep history, filename and source aligned', async ({page, workspace}) => {
  await openEditor(page, workspace);
  const initialUrl = page.url();
  await row(page, second).click();
  await expect(editor(page)).toContainText('Second section');
  const middleUrl = page.url();
  await row(page, third).click();
  await expect(editor(page)).toContainText('Third section');
  const save = await holdFirstSave(page, workspace);
  const back = () => page.evaluate(() => new Promise<void>(resolve => {
    window.addEventListener('hashchange', () => resolve(), {once: true});
    history.back();
  }));
  try {
    await typeMarker(page, 'saved-before-back');
    await back();
    await expect(page).toHaveURL(middleUrl);
    await save.wait();
    await back();
    await expect(page).toHaveURL(initialUrl);
  } finally {
    save.release();
  }
  await expect(editor(page)).toContainText('Continuity baseline');
  await expect(row(page, main)).toHaveAttribute('aria-current', 'true');
  await expect(page).toHaveURL(initialUrl);
  expect((await workspace.read(third)).content).toContain('saved-before-back');
});
