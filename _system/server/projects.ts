import { internalRoot,isPortable,paperContainer,paperIds,snapshotPaperDirectories,topicDirectories } from './layout.ts';
import { withManuscriptTitle } from './manuscript-title.ts';
import {RESEARCH_BASIS_TEMPLATE} from '../shared/research-basis.ts';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CompileTarget, DeadlineSource, Project, Stage } from '../shared/types.ts';
import { STAGES, LEGACY_STAGES, normalizeStage } from '../shared/types.ts';
import { validateDeadlineConfiguration, validLegacyDeadline } from '../shared/deadline.ts';
import { HttpError, assertNoSymlinks, projectId, relativePath, registeredRoot } from './security.ts';
import { hash, readJson, withLock, writeJson, withProjectMutation } from './storage.ts';
import { checkpoint, ensureInitialCheckpoint } from './history.ts';

async function readSettings(root: string): Promise<Project> {
  const project = await readJson<Project>(path.join(root, 'project.json'));
  return {...project, stage:normalizeStage(project.stage)};
}
export async function getProject(workspaceRoot: string, id: string): Promise<Project> {
  const root = await registeredRoot(workspaceRoot, id);
  return withManuscriptTitle(root, await readSettings(root));
}
async function latestSourceChange(root: string, baseline: string): Promise<string> {
  let latest = Date.parse(baseline) || 0;
  const directories = ['manuscript', 'notes', 'reviews'].map(name => path.join(root, name));
  for (let i = 0; i < directories.length; i++) {
    const directory = directories[i];
    if (!(await fs.lstat(directory).catch(() => null))?.isDirectory()) continue;
    const entries = await fs.readdir(directory, {withFileTypes: true}).catch(() => []);
    const files: string[] = [];
    for (const entry of entries) {
      if (entry.name.startsWith('.') || ['build', 'submissions', 'node_modules'].includes(entry.name)) continue;
      if (entry.isDirectory()) directories.push(path.join(directory, entry.name));
      else if (entry.isFile()) files.push(path.join(directory, entry.name));
    }
    // A large figure directory must not enqueue an unbounded number of filesystem requests.
    for (let start = 0; start < files.length; start += 16) {
      const stats = await Promise.all(files.slice(start, start + 16).map(file => fs.lstat(file).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null; // A concurrent rename or removal is normal while editing.
      })));
      for (const stat of stats) if (stat?.isFile()) latest = Math.max(latest, stat.mtimeMs);
    }
  }
  return new Date(latest).toISOString();
}
export async function listProjects(workspaceRoot: string, paperId?: string): Promise<Project[]> {
  const projects: Project[] = [];
  const {ids:registered,open}=await snapshotPaperDirectories(workspaceRoot);
  // Validate a direct link against the same registry as the directory. Work on that paper only.
  const ids=paperId===undefined?registered:registered.filter(id=>id===paperId);
  const readProject = async (id: string) => {
    try {
      const root = await open(id);
      const project = await withManuscriptTitle(root, await readSettings(root));
      if (project.id !== id) return;
      await ensureInitialCheckpoint(root);
      project.lastEditedAt = await latestSourceChange(root, project.updatedAt);
      return project;
    } catch (error) { if ((error as HttpError).statusCode === 404 || error instanceof SyntaxError) return; throw error; }
  };
  // Limit concurrent Git processes and retain discovery order for equal timestamps.
  for (let start = 0; start < ids.length; start += 4) {
    const batch = await Promise.all(ids.slice(start, start + 4).map(readProject));
    for (const project of batch) if (project) projects.push(project);
  }
  return projects.sort((a,b) => b.updatedAt.localeCompare(a.updatedAt));
}
function stringValue(value: unknown, label: string, max = 1000): string {
  if (typeof value !== 'string' || value.length > max) throw new HttpError(400, `${label}无效。`);
  return value;
}
export function validateTargets(value: unknown): CompileTarget[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 30) throw new HttpError(400, '请保留至少一个编译目标，最多 30 个。');
  const ids = new Set<string>();
  return value.map(target => {
    if (!target || typeof target !== 'object') throw new HttpError(400, '编译目标无效。');
    const id = projectId(target.id); if (ids.has(id)) throw new HttpError(400, '编译目标编号重复。'); ids.add(id);
    const main = relativePath(target.main);
    if (!main.endsWith('.tex') || main.split('/').some(p => p.startsWith('.')) || ['notes','literature','build','submissions'].includes(main.split('/')[0]) || main.split('/').length < 2) throw new HttpError(400, '主文件必须是项目内源码子目录中的 .tex 文件，不能使用笔记、文献、投稿快照或缓存目录。');
    if (main.startsWith('reviews/') && !/^reviews\/[^/]+\/response\/.+\.tex$/.test(main)) throw new HttpError(400, '审稿目标只能选择 reviews/轮次/response/ 内的回复文档，原始意见不能作为投稿源码。');
    return { id, label: stringValue(target.label, '目标名称', 100), main };
  });
}
function validateDeadlineSource(value: unknown): DeadlineSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, '会议截止来源无效。');
  const data = value as Record<string, unknown>;
  const allowed = new Set(['sourceUrl','conferenceId','year','roundId','fetchedAt','officialUrl','notes']);
  if (Object.keys(data).some(key => !allowed.has(key))) throw new HttpError(400, '会议截止来源包含不支持的字段。');
  const sourceUrl = stringValue(data.sourceUrl,'来源地址',2000);
  let parsed: URL; try { parsed = new URL(sourceUrl); } catch { throw new HttpError(400, 'CCFDDL 来源地址无效。'); }
  if (parsed.protocol !== 'https:' || !['ccfddl.top','www.ccfddl.top'].includes(parsed.hostname) || parsed.port || parsed.username || parsed.password) throw new HttpError(400, '来源地址须为 https://ccfddl.top/。');
  const conferenceId = stringValue(data.conferenceId,'会议编号',100), roundId = stringValue(data.roundId,'投稿轮次',160), fetchedAt = stringValue(data.fetchedAt,'来源获取时间',80);
  if (!conferenceId.trim() || !roundId.trim() || typeof data.year !== 'number' || !Number.isSafeInteger(data.year) || data.year < 1970 || data.year > 9999 || !Number.isFinite(Date.parse(fetchedAt)) || new Date(fetchedAt).toISOString() !== fetchedAt) throw new HttpError(400, '会议编号、年份、轮次或来源时间无效。');
  const result: DeadlineSource = {sourceUrl:parsed.href,conferenceId,year:data.year,roundId,fetchedAt};
  if (data.officialUrl !== undefined) {
    const officialUrl=stringValue(data.officialUrl,'会议官网',2000);let website:URL;try{website=new URL(officialUrl);}catch{throw new HttpError(400,'会议官网地址无效。');}
    if(!['https:','http:'].includes(website.protocol)||website.username||website.password)throw new HttpError(400,'会议官网地址应为普通网页地址。');result.officialUrl=website.href;
  }
  if(data.notes!==undefined)result.notes=stringValue(data.notes,'截止来源说明',8000);
  return result;
}
export async function patchProject(workspaceRoot: string, id: string, patch: Partial<Project> & { expectedUpdatedAt?: string }): Promise<Project> {
  return withProjectMutation(await registeredRoot(workspaceRoot,id), () => withLock(`project:${id}`, async () => {
    const root = await registeredRoot(workspaceRoot, id); const current = await readSettings(root);
    if (patch.expectedUpdatedAt !== undefined) {
      if (typeof patch.expectedUpdatedAt !== 'string' || patch.expectedUpdatedAt.length > 80) throw new HttpError(400, '项目设置版本无效。');
      if (patch.expectedUpdatedAt !== current.updatedAt) throw new HttpError(409, '项目设置已被其他窗口修改，当前表单已保留。请比较最新设置后重试。', {current:await withManuscriptTitle(root,current)});
    }
    const previousDeadlineAt = current.deadlineAt, previousTimezone = current.deadlineTimezone, previousVenue = current.venue;
    if (patch.title !== undefined) { current.title = stringValue(patch.title, '标题', 1000).trim(); if (!current.title) throw new HttpError(400, '标题不能为空。'); }
    if (patch.titleMode !== undefined) {
      if (patch.titleMode !== 'auto' && patch.titleMode !== 'custom') throw new HttpError(400, '项目名称来源无效。');
      current.titleMode = patch.titleMode;
    } else if (patch.title !== undefined) current.titleMode = 'custom';
    if (patch.venue !== undefined) current.venue = stringValue(patch.venue, '会议或期刊', 200);
    try {
      if (patch.deadlineAt !== undefined || patch.deadlineTimezone !== undefined) {
        const at = patch.deadlineAt !== undefined ? patch.deadlineAt : current.deadlineAt;
        const zone = patch.deadlineTimezone !== undefined ? patch.deadlineTimezone : current.deadlineTimezone;
        const clearAt = patch.deadlineAt !== undefined && (patch.deadlineAt === '' || patch.deadlineAt === null), clearZone = patch.deadlineTimezone !== undefined && (patch.deadlineTimezone === '' || patch.deadlineTimezone === null);
        if (clearAt || clearZone) {
          if ((clearAt && patch.deadlineTimezone !== undefined && !clearZone) || (clearZone && patch.deadlineAt !== undefined && !clearAt)) throw new Error('清除截止时间时，请不要同时填写另一项截止配置。');
          delete current.deadlineAt; delete current.deadlineTimezone; delete current.deadlineSource; current.deadline = '';
        } else Object.assign(current, validateDeadlineConfiguration(at, zone));
      } else if (patch.deadline !== undefined) {
        const value = validLegacyDeadline(patch.deadline);
        if (value !== current.deadline) { delete current.deadlineAt; delete current.deadlineTimezone; delete current.deadlineSource; }
        current.deadline = value;
      }
    } catch (error) { throw new HttpError(400, (error as Error).message); }

    if (patch.deadlineSource !== undefined) {
      if (patch.deadlineSource === null || (patch.deadlineSource as unknown) === '') delete current.deadlineSource;
      else {
        if (!current.deadlineAt || !current.deadlineTimezone || !current.venue.trim()) throw new HttpError(400,'保存会议来源时须同时提供投稿目标与完整正文截止时间。');
        current.deadlineSource = validateDeadlineSource(patch.deadlineSource);
      }
    } else if (previousDeadlineAt !== current.deadlineAt || previousTimezone !== current.deadlineTimezone || previousVenue !== current.venue) delete current.deadlineSource;

    if (patch.stage !== undefined) { if (!STAGES.includes(patch.stage as Stage) && !Object.hasOwn(LEGACY_STAGES,patch.stage)) throw new HttpError(400, '文章阶段无效。'); current.stage = normalizeStage(patch.stage); }
    for(const key of ['archived','trashed'] as const)if(patch[key]!==undefined){if(typeof patch[key]!=='boolean')throw new HttpError(400,'项目管理状态无效。');current[key]=patch[key];}
    if (patch.autoCompile !== undefined) { if (typeof patch.autoCompile !== 'boolean') throw new HttpError(400, '自动编译设置无效。'); current.autoCompile = patch.autoCompile; }
    if (patch.targets !== undefined) { current.targets = validateTargets(patch.targets); for (const target of current.targets) await assertNoSymlinks(root, target.main, true); }
    current.updatedAt = new Date(Math.max(Date.now(), Number.isFinite(Date.parse(current.updatedAt)) ? Date.parse(current.updatedAt) + 1 : 0)).toISOString(); await writeJson(path.join(root, 'project.json'), current); return withManuscriptTitle(root, current);
  }));
}
export async function appendTarget(workspaceRoot: string, id: string, target: CompileTarget): Promise<void> {
  await withLock(`project:${id}`, async () => {
    const root = await registeredRoot(workspaceRoot,id); const project = await readSettings(root);
    project.targets = validateTargets([...project.targets,target]);
    await assertNoSymlinks(root,target.main,true);
    project.updatedAt = new Date(Math.max(Date.now(), Number.isFinite(Date.parse(project.updatedAt)) ? Date.parse(project.updatedAt) + 1 : 0)).toISOString(); await writeJson(path.join(root,'project.json'),project);
  });
}
// Portable workspaces keep their own seed. Only replace a known, untouched single-file
// starter when creating a new paper, without rewriting any workspace or imported files.
const previousStarters = new Map([
  ['english', 'c42e39b430551cda2ca8f51715ebbf7a9c769072de9598aa893f02a1cc63046b'],
  ['chinese', '4fb592169b621820cea8d5345f81e5fe92a35027d1d5b9e1738977826e43a50f'],
]);

async function sourceTemplate(workspaceRoot: string, name: string): Promise<string> {
  const relative = 'shared/templates/' + name;
  const folder = await assertNoSymlinks(internalRoot(workspaceRoot), relative);
  const fingerprint = previousStarters.get(name);
  if (!fingerprint) return folder;
  const entries = (await fs.readdir(folder)).filter(entry => entry !== '.DS_Store');
  if (entries.length !== 1 || entries[0] !== 'main.tex') return folder;
  const file = await assertNoSymlinks(folder, 'main.tex');
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > 1024) return folder;
  const text = (await fs.readFile(file, 'utf8')).replace(/\r\n/g, '\n');
  if (hash(text) !== fingerprint) return folder;
  return assertNoSymlinks(fileURLToPath(new URL('../../', import.meta.url)), relative);
}

async function safeCopy(source: string, destination: string): Promise<void> {
  await fs.mkdir(destination, { recursive: true });
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || ['build','submissions','node_modules'].includes(entry.name)) continue;
    if (entry.isSymbolicLink()) throw new HttpError(400, '导入目录含符号链接，请先移除链接或复制实际文件。');
    if (entry.isDirectory()) await safeCopy(path.join(source, entry.name), path.join(destination, entry.name));
    else if (entry.isFile()) await fs.copyFile(path.join(source, entry.name), path.join(destination, entry.name));
  }
}
async function findMain(root: string): Promise<string> {
  try { if ((await fs.stat(path.join(root, 'main.tex'))).isFile()) return 'main.tex'; } catch { /* Search nested source directories. */ }
  const found: string[] = [];
  async function walk(dir: string, prefix = '') { for (const entry of await fs.readdir(dir, { withFileTypes: true })) { const rel = prefix ? `${prefix}/${entry.name}` : entry.name; if (entry.isDirectory()) await walk(path.join(dir, entry.name), rel); else if (entry.name === 'main.tex') found.push(rel); } }
  await walk(root); if (found.length !== 1) throw new HttpError(400, found.length ? '导入目录中有多个 main.tex，请选择更具体的源码目录。' : '导入目录中没有 main.tex。'); return found[0];
}
export interface PaperOwner {
  topics():{id:string;title:string;paperIds:string[];archived?:boolean}[];
  createTopic(input:{title:string}):Promise<{id:string}>;
  linkCreatedPaper(paperId:string,topicId:string):Promise<unknown>;
}
export interface NewPaper {id?:string;title?:string;template?:string;importPath?:string;topicId?:string}
export async function createProject(workspaceRoot:string, body:NewPaper,
    imported?:{source:string;main:string;beforePublish?:(root:string)=>Promise<void>},owner?:PaperOwner,newTopicTitle?:string):Promise<Project> {
  const id = projectId(body.id); const title = stringValue(body.title, '标题').trim(); if (!title) throw new HttpError(400, '请输入文章标题。');
  return withLock(`create:${workspaceRoot}:${id.toLowerCase()}`, async () => {
    const portable = isPortable(workspaceRoot);
    if ((await paperIds(workspaceRoot)).some(existing=>existing.toLowerCase()===id.toLowerCase())) throw new HttpError(409,'项目编号已存在。');
    if (body.topicId && owner && !owner.topics().some(t=>t.id===body.topicId && !t.archived))
      throw new HttpError(400,'当前科研项目不存在或已归档。');
    let source: string;
    if(imported){source=imported.source;await assertNoSymlinks(source);}else if (body.importPath) {
      source = path.resolve(workspaceRoot, stringValue(body.importPath, '导入目录', 2000));
      const rel = path.relative(workspaceRoot, source).split(path.sep).join('/');
      if (!rel || rel.startsWith('../') || path.isAbsolute(rel) || ['papers','_system','archive','shared','workspace','materials','backups','.echopaper','共享文献'].includes(rel.split('/')[0]) || (portable && [...topicDirectories(workspaceRoot).values()].some(dir=>dir===source||source.startsWith(dir+path.sep)))) throw new HttpError(400, '请将待导入源码放在工作台根目录下的独立目录中，不能导入系统、归档或已有项目。');
      await assertNoSymlinks(workspaceRoot, rel); if (!(await fs.stat(source)).isDirectory()) throw new HttpError(400, '请选择源码目录。');
    } else {
      const template = body.template ?? 'english'; if (!['english','chinese','empty'].includes(template)) throw new HttpError(400, '模板无效。');
      source = await sourceTemplate(workspaceRoot, template);
    }
    const staging=portable ? internalRoot(workspaceRoot) : await paperContainer(workspaceRoot);
    let created = false;const root=await fs.mkdtemp(path.join(staging,'.create-'));
    try {
      created = true;
      for (const folder of ['manuscript','notes','literature','reviews','submissions','build']) await fs.mkdir(path.join(root, folder), { recursive: true });
      await safeCopy(source, path.join(root, 'manuscript'));
      // Git cannot keep an empty directory. Only prepare it for the built-in numbered templates.
      if (!imported && !body.importPath && previousStarters.has(body.template ?? 'english')
          && (await fs.lstat(path.join(root, 'manuscript', 'tex', '0_Abstract.tex')).catch(() => undefined))?.isFile()) {
        await fs.mkdir(path.join(root, 'manuscript', 'tab_and_fig'), { recursive: true });
      }
      const main = imported?relativePath(imported.main):await findMain(path.join(root, 'manuscript'));await assertNoSymlinks(root,`manuscript/${main}`);
      const now = new Date().toISOString(); const result: Project = { schemaVersion: 1, id, title, stage: 'writing', venue: '', deadline: '', targets: [{ id: 'main', label: '主论文', main: `manuscript/${main}` }], autoCompile: false, createdAt: now, updatedAt: now };
      await writeJson(path.join(root, 'project.json'), result);
      await fs.writeFile(path.join(root, 'notes', 'writing.md'), '# 写作记录\n\n在这里记录目标、待办、证据和本轮修改。\n');
      await fs.writeFile(path.join(root, 'notes', 'research-basis.md'), RESEARCH_BASIS_TEMPLATE, {flag:'wx'});
      await imported?.beforePublish?.(root);
      await checkpoint(root, imported?'导入 ZIP 源码（原始包已备份）':body.importPath ? '导入本地源码（原目录保留）' : '从模板创建论文');
      // Stage and validate the template before creating any requested topic.
      // Legacy workspaces use the same catalog link but retain papers/<id>.
      const topicId=body.topicId || (portable || newTopicTitle ? (await owner?.createTopic({title:newTopicTitle || title}))?.id : undefined);
      const papers=await paperContainer(workspaceRoot,topicId);
      const finalRoot=path.join(papers,id);
      if(await fs.lstat(finalRoot).then(()=>true).catch(()=>false)) throw new HttpError(409,'项目编号已存在。');
      await fs.rename(root,finalRoot);
      created=false;
      if (topicId && owner) {
        try { await owner.linkCreatedPaper(id,topicId); }
        catch { throw new HttpError(409,'论文已保存，但科研项目关联未完成。刷新后请在项目中关联已有论文，避免重复创建。'); }
      }
      return withManuscriptTitle(finalRoot, result);
    } catch (error) { if (created) await fs.rm(root, { recursive: true, force: true }); throw error; }
  });
}
