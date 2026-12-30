import {expect, test} from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import JSZip from 'jszip';
import {PDFDocument} from 'pdf-lib';
import type {Build, FileDocument, HistoryEntry, Project, ReviewRoundDocument, Submission} from '../shared/types';

test.use({channel: process.env.PLAYWRIGHT_CHANNEL, viewport: {width: 1440, height: 900}, serviceWorkers: 'block'});

const english = '/api/projects/Eight';
const chinese = '/api/projects/Han';
const main = 'manuscript/main.tex';
const templates = fileURLToPath(new URL('../../shared/templates/', import.meta.url));
const source = [
  '\\documentclass{article}', '\\begin{document}',
  Array.from({length: 8}, (_, i) => '\\noindent Sheet ' + (i + 1) + ' describes a different part of the synthetic example.').join('\n\\newpage\n'),
  '\\end{document}', '',
].join('\n');

// Run after a frontend build. Only the UI assets and two stock templates are shared
// with the checkout. Each run owns its server, history, caches, chats and papers.
test('standalone writing, PDF, recovery, review and verified submission survive a restart', async ({page}, info) => {
  test.setTimeout(240_000);
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'ep-build-'));
  const runtime = process.env.WORKBENCH_RUNTIME_DIR;
  const dist = process.env.WORKBENCH_DIST_DIR;
  const faults: string[] = [];
  let app: Awaited<ReturnType<typeof import('../server/index.ts').createApp>> | undefined;
  let base = '';
  try {
    process.env.WORKBENCH_RUNTIME_DIR = path.join(root, '_system/runtime');
    process.env.WORKBENCH_DIST_DIR ??= fileURLToPath(new URL('../dist/', import.meta.url));
    const {createApp} = await import('../server/index.ts');
    const seed = path.join(root, 'shared/templates');
    await fs.mkdir(path.join(seed, 'english'), {recursive: true});
    await fs.writeFile(path.join(seed, 'english/main.tex'), source);
    for (const name of ['chinese', 'response']) await fs.cp(path.join(templates, name), path.join(seed, name), {recursive: true});

    async function request<T>(url: string, payload?: object): Promise<T> {
      const response = await fetch(base + url, payload ? {
        method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(payload),
      } : {});
      expect(response.ok, url + ' returned ' + response.status).toBe(true);
      return response.json();
    }
    const read = (file: string) => request<FileDocument>(english + '/file?path=' + encodeURIComponent(file));
    async function start() {
      app = await createApp({
        workspaceRoot: root, watch: false, externalHarness: false,
        ai: {
          credentials: {has: async () => false, read: async () => '', write: async () => { throw Error('Read-only credential stub'); }},
          fetch: async () => { faults.push('Model request'); throw Error('Model requests are disabled'); },
        },
      });
      base = await app.listen({host: '127.0.0.1', port: 0});
      expect(await request('/api/health')).toMatchObject({workspaceRoot: root, capabilities: {externalHarness: false}});
    }
    await page.route('**/*', route => {
      const request = route.request();
      const {origin, pathname} = new URL(request.url());
      if (origin !== base || /^\/api\/(?:conferences|host|translation|ocr)\b/.test(pathname) ||
          (request.method() !== 'GET' && /\/(?:ai|agent-runs)\b/.test(pathname))) {
        faults.push('Blocked unexpected request ' + request.method() + ' ' + pathname);
        return route.abort();
      }
      return route.continue();
    });
    page.on('pageerror', error => faults.push(error.message));
    page.on('console', message => {
      if (['warning', 'error'].includes(message.type()) && /cMapUrl|translateFont|font loading|CMap|WASM|wasmUrl/i.test(message.text())) {
        faults.push(message.text());
      }
    });
    const button = (name: string) => page.getByRole('button', {name, exact: true});
    const editor = page.locator('.source-editor .cm-content');
    const sheets = page.locator('.pdf-scroll [data-page]');
    const number = page.getByLabel('跳转 PDF 页码');
    const draft = 'Keep this question as a local draft.';
    const waitForWrite = (url: string, method = 'POST') => page.waitForResponse(
      r => r.url() === base + url && r.request().method() === method, {timeout: 90_000});
    async function compile(project: string, expected: 'succeeded' | 'failed', targetId = 'main') {
      let queued: Build;
      if (targetId === 'main') {
        const response = waitForWrite(project + '/builds');
        await page.locator('.compile-button').click();
        queued = await (await response).json();
      } else {
        queued = await request<Build>(project + '/builds', {targetId});
      }
      expect(queued).toMatchObject({targetId, projectId: path.basename(project)});
      let result = queued;
      await expect.poll(async () => {
        result = await request<Build>('/api/builds/' + queued.id);
        return result.status;
      }, {timeout: 90_000}).toMatch(/^(succeeded|failed|cancelled)$/);
      expect(result.status, result.reason || result.log.slice(-1200)).toBe(expected);
      if (expected === 'failed') {
        expect(result.diagnostics.some(d => d.severity === 'error')).toBe(true);
      } else {
        expect(result.stale).toBe(false);
        const pdf = await fetch(base + '/api/builds/' + result.id + '/artifacts/' + result.pdf);
        expect(pdf.ok).toBe(true);
        const pages = (await PDFDocument.load(await pdf.arrayBuffer())).getPageCount();
        if (project === english && targetId === 'main') expect(pages).toBe(8);
        else expect(pages).toBeGreaterThan(0);
      }
      return result;
    }
    async function switchPaper(id: string, marker: string) {
      await button('切换论文').click();
      const dialog = page.getByRole('dialog', {name: '切换论文'});
      await dialog.getByRole('navigation').getByRole('button').filter({hasText: id}).click();
      await expect(button('切换论文')).toContainText(id);
      await expect(editor).toContainText(marker);
    }
    async function checkSheet(n: number, text: RegExp) {
      const sheet = sheets.nth(n - 1);
      // A pre-rendered neighbour can briefly enter the viewport during smooth scrolling.
      await expect.poll(() => sheet.evaluate(node =>
        Math.abs(node.getBoundingClientRect().top - node.closest('.pdf-scroll')!.getBoundingClientRect().top),
      )).toBeLessThan(16);
      await expect(number).toHaveValue(String(n));
      await expect(sheet).toHaveAttribute('data-render-state', 'ready', {timeout: 15_000});
      await expect(sheet.locator('.textLayer')).toContainText(text);
      expect(await sheet.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
        const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3] && pixels[i] < 128) return true;
        return false;
      })).toBe(true);
    }

    await start();
    await request('/api/projects', {id: 'Eight', title: 'Eight sheets', template: 'english'});
    await request('/api/projects', {id: 'Han', title: '中文示例', template: 'chinese'});
    const baseline = (await request<{history: HistoryEntry[]}>(english + '/history')).history[0];
    await page.goto(base + '/#/papers/Eight/writing');
    await expect(editor).toContainText('Sheet 8');
    const initial = await compile(english, 'succeeded');
    await expect(sheets).toHaveCount(8);
    await expect(page.locator('.preview-footer')).toContainText('最新编译版本');
    for (const n of [1, 7, 2, 6, 3, 5, 4, 8]) {
      await number.fill(String(n));
      await number.press('Enter');
      await checkSheet(n, new RegExp('Sheet\\s*' + n + '\\b'));
    }
    await page.screenshot({path: info.outputPath('english.png')});
    await button('AI 助手').click();
    await expect(page.getByText('AI 助手尚未配置', {exact: true})).toBeVisible();
    await expect(button('新建 AI 对话')).toBeEnabled();
    const message = page.getByRole('textbox', {name: 'AI 消息'});
    await message.fill(draft);
    await expect(message).toHaveValue(draft);
    await expect(button('发送 AI 消息')).toBeDisabled();
    await message.press('Enter');
    await expect(message).toHaveValue(/\.\n$/);
    await message.press('Backspace');
    await expect(page.locator('.ai-config-notice')).toHaveCount(1);
    await expect(page.locator('.ai-panel [role="alert"]')).toHaveCount(0);
    await page.screenshot({path: info.outputPath('unsent-draft.png')});
    await button('关闭 AI 助手').click();

    await switchPaper('Han', 'ctexart');
    const han = await compile(chinese, 'succeeded');
    await checkSheet(1, /文\s*章\s*标\s*题/);
    await page.screenshot({path: info.outputPath('chinese.png')});
    await switchPaper('Eight', 'Sheet 8');
    await expect(sheets).toHaveCount(8);
    await button('AI 助手').click();
    await expect(message).toHaveValue(draft);
    await button('关闭 AI 助手').click();

    // Break the same target, so the old PDF must remain readable and correctly marked.
    const missing = 'absent-fixture-section';
    const save = waitForWrite(english + '/file', 'PUT');
    await editor.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText(source.replace('\\end{document}', '\\input{' + missing + '}\n\\end{document}'));
    expect((await save).ok()).toBe(true);
    await expect(page.locator('.pdf-version-status')).toContainText('待更新');
    expect((await request<Build>('/api/builds/' + initial.id)).stale).toBe(true);
    const failed = await compile(english, 'failed');
    expect(failed.log).toContain(missing);
    expect(failed.diagnostics.filter(item=>item.severity==='error'&&item.message.includes(missing))).toHaveLength(1);
    await expect(page.locator('.pdf-version-status')).toContainText('编译失败');
    await expect(page.getByRole('link', {name: '下载 PDF'})).toHaveAttribute('href', '/api/builds/' + initial.id + '/artifacts/' + initial.pdf);
    await expect(sheets).toHaveCount(8);
    await page.screenshot({path: info.outputPath('previous-pdf.png')});

    await button('投稿菜单').click();
    await page.getByRole('menuitem', {name: '版本记录'}).click();
    await page.locator('.history-item').filter({hasText: baseline.hash.slice(0, 7)}).click();
    await expect(page.locator('.diff-output')).toContainText(missing);
    page.once('dialog', dialog => dialog.accept());
    await button('恢复该文件').click();
    await expect(page.locator('.diff-output')).toContainText('该文件与选中版本一致');
    expect((await read(main)).content).toBe(source);
    const history = (await request<{history: HistoryEntry[]}>(english + '/history')).history;
    expect(history.length).toBeGreaterThan(1);
    expect((await request<{diff: string}>(english + '/diff?path=' + encodeURIComponent(main) + '&ref=' + history[0].hash)).diff).toContain(missing);
    expect((await request<Build>('/api/builds/' + initial.id)).stale).toBe(false);

    await button('审稿与回复').click();
    page.once('dialog', dialog => dialog.accept('Synthetic review'));
    await button('新建审稿轮次').click();
    await button('添加一条审稿意见').click();
    await page.getByLabel('意见 1 的审稿人').fill('Reviewer 1');
    await page.getByPlaceholder('粘贴完整的原始意见').fill('How many pages?');
    await page.getByPlaceholder('写下回应、证据与具体修改').fill('The example contains eight pages.');
    await page.getByLabel('意见 1 的状态').selectOption('addressed');
    const reviewSave = page.waitForResponse(r => r.url().startsWith(base + english + '/reviews/') && r.request().method() === 'PUT');
    await button('保存回复').click();
    const review: ReviewRoundDocument = await (await reviewSave).json();
    expect(review.items[0]).toMatchObject({status: 'addressed', comment: 'How many pages?'});
    expect(review.needsSourceSync).toBeFalsy();
    const reply = 'reviews/' + review.id + '/response/';
    expect((await read(reply + 'main.tex')).content).toBe(await fs.readFile(path.join(templates, 'response/main.tex'), 'utf8'));
    expect((await read(reply + 'responses.tex')).content).toContain(review.items[0].response);
    const responseBuild = await compile(english, 'succeeded', review.targetId);

    await button('投稿快照').click();
    const submissionResponse = waitForWrite(english + '/submissions');
    await button('创建投稿快照').click();
    const submission: Submission = await (await submissionResponse).json();
    expect(submission).toMatchObject({targetId: 'main', sourceHash: initial.sourceHash, verified: true});
    await expect(page.getByText('独立编译通过', {exact: true})).toBeVisible();
    await page.screenshot({path: info.outputPath('verified-snapshot.png')});
    const downloading = page.waitForEvent('download');
    await page.getByRole('link', {name: '下载 ZIP'}).click();
    const archive = await JSZip.loadAsync(await fs.readFile(await (await downloading).path()), {checkCRC32: true});
    expect(await archive.file('source/main.tex')!.async('string')).toBe(source);
    expect((await PDFDocument.load(await archive.file('paper.pdf')!.async('uint8array'))).getPageCount()).toBe(8);
    expect(JSON.parse(await archive.file('checks.json')!.async('string')).independentCompilationSucceeded).toBe(true);
    expect(JSON.parse(await archive.file('compile.json')!.async('string'))).toMatchObject({engine: 'tectonic', sourceHash: initial.sourceHash});
    expect(Object.keys(archive.files).filter(name => /(^|\/)(notes|reviews|\.git)\//.test(name))).toEqual([]);

    // Close the first server, then reopen only the disposable workspace on a fresh port.
    await page.goto('about:blank');
    await app!.close();
    await start();
    const projects = (await request<{projects: Project[]}>('/api/projects')).projects;
    expect(projects.map(p => p.id).sort()).toEqual(['Eight', 'Han']);
    for (const b of [initial, han, failed, responseBuild]) {
      expect(await request('/api/builds/' + b.id)).toMatchObject({status: b.status, sourceHash: b.sourceHash, targetId: b.targetId});
    }
    expect((await request<{history: HistoryEntry[]}>(english + '/history')).history).toEqual(history);
    expect((await request<{rounds: ReviewRoundDocument[]}>(english + '/reviews')).rounds).toContainEqual(review);
    expect((await request<{submissions: Submission[]}>(english + '/submissions')).submissions).toContainEqual(submission);
    await page.goto(base + '/#/papers/Eight/writing');
    await expect(sheets).toHaveCount(8);
    await checkSheet(1, /Sheet\s*1\b/);
    await expect(page.locator('.preview-footer')).toContainText('最新编译版本');
    await button('AI 助手').click();
    await expect(message).toHaveValue(draft);
    expect(faults).toEqual([]);
  } finally {
    await app?.close();
    for (const [key, value] of Object.entries({WORKBENCH_RUNTIME_DIR: runtime, WORKBENCH_DIST_DIR: dist})) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(root, {recursive: true, force: true});
  }
});
