import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { prepareEditorCommit } from '../agents/editor-barrier.ts';
import { saveDocument } from '../files.ts';
import { assertNoSymlinks, HttpError } from '../security.ts';
import { atomicWrite, hash, preserveRecovery, withProjectMutation } from '../storage.ts';
import { isPrivateOutline, MAX_TEXT, readBytes, readPaperText, writablePaperPath } from './paths.ts';

const directory = '.workbench/plugin-changes';
const pending = directory + '/pending';
const idPattern = /^pc-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const statuses = ['proposed', 'applying', 'applied', 'undoing', 'undone', 'conflicted'] as const;
type Status = typeof statuses[number];
const inFlight = (status: Status) => status === 'applying' || status === 'undoing';
type Input = { path: string; expectedHash: string | null; expectedManifestHash?: string; content: string; description?: string };
interface Entry {
  version: 1;
  projectId: string;
  changeId: string;
  path: string;
  description: string;
  beforeHash: string | null;
  expectedManifestHash?: string;
  afterHash: string;
  confirmHash: string;
  status: Status;
  createdAt: string;
  updatedAt: string;
}

const isHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const invalidJournal = () => new HttpError(409, '变更记录或快照损坏，已停止操作并保留原件。');
const validText = (value: unknown): value is string =>
  typeof value === 'string' && !value.includes('\0') && Buffer.byteLength(value) <= MAX_TEXT &&
  Buffer.from(value, 'utf8').toString('utf8') === value;

// The digest binds a review to one immutable proposal. The caller controls write permission.
function confirmation(entry: Entry) {
  return hash(JSON.stringify([entry.version, entry.projectId, entry.changeId, entry.path,
    entry.beforeHash, entry.afterHash, entry.description, entry.createdAt,
    // Keep the original digest for proposals made before target pinning.
    ...(entry.expectedManifestHash ? [entry.expectedManifestHash] : [])]));
}

async function checkManifest(root:string, expected?:string) {
  if (expected === undefined) return;
  if (!isHash(expected)) throw new HttpError(400, 'Invalid expected manifest hash.');
  const snapshot = await readBytes(root, 'project.json', 256 * 1024);
  if (hash(snapshot) !== expected)
    throw new HttpError(409, '论文配置已变化，请重新核对主稿入口和文件版本。');
  const project=JSON.parse(snapshot.toString('utf8'));
  if (project?.id!==path.basename(root) || project.archived || project.trashed)
    throw new HttpError(409, 'Only an active, matching paper can be updated.');
}

async function clearMarker(root: string, changeId: string) {
  await fs.rm(await assertNoSymlinks(root, pending + '/' + changeId, true), { force: true });
}

async function record(root: string, entry: Entry, status: Status) {
  const updatedAt = new Date().toISOString();
  // Write the marker first, remove it last. A crash can leave an extra marker,
  // but no in-flight record can become invisible to recovery.
  if (inFlight(status)) await atomicWrite(await assertNoSymlinks(root, pending + '/' + entry.changeId, true), '');
  const filename = await assertNoSymlinks(root, directory + '/' + entry.changeId + '.json', true);
  await atomicWrite(filename, JSON.stringify({ ...entry, status, updatedAt }) + '\n');
  if (inFlight(entry.status) && !inFlight(status)) await clearMarker(root, entry.changeId);
  entry.status = status;
  entry.updatedAt = updatedAt;
}

async function load(root: string, changeId: string): Promise<Entry> {
  if (typeof changeId !== 'string' || !idPattern.test(changeId)) throw new HttpError(400, '变更编号无效。');
  const bytes = await readBytes(root, directory + '/' + changeId + '.json', 32768);
  let entry: Entry;
  try { entry = JSON.parse(bytes.toString('utf8')); } catch { throw invalidJournal(); }
  if (!entry || entry.version !== 1 || entry.changeId !== changeId || entry.projectId !== path.basename(root) ||
      !statuses.includes(entry.status) || !isHash(entry.afterHash) || entry.beforeHash === entry.afterHash ||
      !(entry.beforeHash === null || isHash(entry.beforeHash)) || !validText(entry.description) ||
      entry.description.length > 1000 || typeof entry.createdAt !== 'string' || typeof entry.updatedAt !== 'string' ||
      (entry.expectedManifestHash !== undefined && !isHash(entry.expectedManifestHash)) ||
      entry.confirmHash !== confirmation(entry)) throw invalidJournal();
  writablePaperPath(entry.path);
  return entry;
}

// Content-addressed snapshots keep startup recovery independent of manuscript size.
async function snapshot(root: string, digest: string, file?: string) {
  const bytes = await readBytes(root, directory + '/' + digest + '.txt', MAX_TEXT);
  if (bytes.includes(0) || hash(bytes) !== digest || (file && isPrivateOutline(file, bytes))) throw invalidJournal();
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw invalidJournal(); }
}

async function storeSnapshot(root: string, digest: string, content: string) {
  const filename = await assertNoSymlinks(root, directory + '/' + digest + '.txt', true);
  if (await fs.lstat(filename).catch(error => { if (error.code !== 'ENOENT') throw error; })) {
    await snapshot(root, digest);
  } else {
    await atomicWrite(filename, content);
  }
}

async function current(root: string, file: string) {
  try {
    const document = await readPaperText(root, file);
    // A case alias on a case-insensitive volume must not bypass the open editor's path.
    const resolved = await fs.realpath(path.join(root, file));
    const canonical = path.relative(await fs.realpath(root), resolved).split(path.sep).join('/');
    if (canonical.normalize('NFC') !== file.normalize('NFC')) {
      throw new HttpError(409, '文件路径与磁盘上的名称不一致，请使用文件列表中的原始路径。');
    }
    return document;
  }
  catch (error) {
    if (error instanceof HttpError && error.statusCode === 404) return null;
    throw error;
  }
}

function conflict(file: string, currentHash?: string | null) {
  return new HttpError(409, '文件版本已变化，请比较当前内容后重新预览。', { path: file, currentHash });
}

// One hunk, linear scan. Cap each side separately so a large deletion cannot hide the addition.
function describe(entry: Entry, before: string, after: string) {
  let start = 0, suffix = 0, line = 1;
  const common = Math.min(before.length, after.length);
  while (start < common && before[start] === after[start]) {
    if (before[start++] === '\n') line++;
  }
  while (suffix < common - start && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  const from = start ? Math.max(before.lastIndexOf('\n', start - 1) + 1, start - 120) : 0;
  const context = after.slice(after.length - suffix, after.length - suffix + 120).split('\n')[0].length;
  let truncated = false;
  function side(mark: string, text: string) {
    let body = text.slice(from, text.length - suffix + context);
    if (body.length > 3072) {
      body = body.slice(0, 1536) + '\n… [中间内容已省略] …\n' + body.slice(-1536);
      truncated = true;
    }
    return mark + body.replaceAll('\r', '\\r').replaceAll('\n', '\n' + mark);
  }
  const diff = ['--- ' + (entry.beforeHash === null ? '/dev/null' : 'a/' + entry.path),
    '+++ b/' + entry.path, '@@ 第 ' + line + ' 行 @@', side('-', before), side('+', after)].join('\n');
  const { changeId, confirmHash, status, path, description, beforeHash, afterHash, createdAt, updatedAt } = entry;
  return { changeId, confirmHash, status, path, description, beforeHash, afterHash, createdAt, updatedAt, diff, truncated,
    ...(entry.expectedManifestHash ? {expectedManifestHash:entry.expectedManifestHash} : {}) };
}

export async function previewChange(root: string, input: Input) {
  const file = writablePaperPath(input?.path);
  const { expectedHash, content, description = '' } = input;
  if (expectedHash !== null && !isHash(expectedHash)) throw new HttpError(400, '请提供读取时的 SHA-256，新文件使用 null。');
  if (!validText(content) || !validText(description) || description.length > 1000) {
    throw new HttpError(400, '请输入不超过 3 MB 的 UTF-8 文本和不超过 1000 字符的说明。');
  }
  if (isPrivateOutline(file, Buffer.from(content.slice(0, 96)))) throw new HttpError(403, '不能通过插件创建私有提纲。');
  return withProjectMutation(root, async () => {
    await checkManifest(root,input.expectedManifestHash);
    const before = await current(root, file);
    if ((before?.hash ?? null) !== expectedHash) throw conflict(file, before?.hash ?? null);
    const afterHash = hash(content);
    if (expectedHash === afterHash) throw new HttpError(400, '文件内容没有变化。');
    const folder = await assertNoSymlinks(root, directory, true);
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    if (before) await storeSnapshot(root, before.hash, before.content);
    await storeSnapshot(root, afterHash, content);
    const entry: Entry = {
      version: 1, changeId: 'pc-' + randomUUID(), projectId: path.basename(root), path: file,
      description, expectedManifestHash:input.expectedManifestHash, beforeHash: expectedHash, afterHash, status: 'proposed', confirmHash: '',
      createdAt: new Date().toISOString(), updatedAt: '',
    };
    entry.confirmHash = confirmation(entry);
    await record(root, entry, 'proposed');
    return describe(entry, before?.content ?? '', content);
  });
}

async function images(root: string, entry: Entry) {
  const before = entry.beforeHash === null ? '' : await snapshot(root, entry.beforeHash, entry.path);
  return { before, after: await snapshot(root, entry.afterHash, entry.path) };
}

export async function inspectChange(root: string, changeId: string) {
  const entry = await load(root, changeId);
  const { before, after } = await images(root, entry);
  return describe(entry, before, after);
}

async function createExclusive(root: string, file: string, content: string | Buffer, check?: () => void) {
  const filename = await assertNoSymlinks(root, file, true);
  const folder = path.dirname(filename);
  await fs.mkdir(folder, { recursive: true });
  await assertNoSymlinks(root, file, true);
  const temporary = path.join(folder, '.plugin-' + randomUUID() + '.tmp');
  try {
    await fs.writeFile(temporary, content, { flag: 'wx' });
    await assertNoSymlinks(root, file, true);
    check?.();
    // Linking a complete file fails atomically if another writer has created the target.
    await fs.link(temporary, filename);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw conflict(file);
    throw error;
  } finally { await fs.rm(temporary, { force: true }); }
}

// Binary uploads share the create-only primitive. Never read an arbitrary
// host path here, execute a decoder, overwrite a previous asset or log its bytes.
export async function addFigure(root:string, input:{
  filename:string; expectedManifestHash:string; contentHash:string; contentBase64:string;
}) {
  const bytes=Buffer.from(input.contentBase64,'base64');
  if (bytes.length>3*1024*1024 || bytes.toString('base64')!==input.contentBase64 || hash(bytes)!==input.contentHash)
    throw new HttpError(400,'Invalid figure encoding, size or checksum.');
  const ext=path.extname(input.filename);
  const recognized=ext==='.pdf' ? bytes.subarray(0,5).equals(Buffer.from('%PDF-')) && bytes.subarray(-1024).includes('%%EOF')
    : ext==='.png' ? bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) && bytes.subarray(-12).includes('IEND')
    : ['.jpg','.jpeg'].includes(ext) && bytes[0]===255 && bytes[1]===216 && bytes.at(-2)===255 && bytes.at(-1)===217;
  if (!recognized || /[\\/]/.test(input.filename)) throw new HttpError(400,'Figure signature does not match the selected file type.');
  const file='manuscript/tab_and_fig/'+input.filename;
  return withProjectMutation(root,async()=>{
    await checkManifest(root,input.expectedManifestHash);
    await createExclusive(root,file,bytes);
    const afterHash=hash(await readBytes(root,file,3*1024*1024));
    if (afterHash!==input.contentHash) throw conflict(file,afterHash);
    return {status:'created',path:file,afterHash,size:bytes.length};
  });
}

async function commit(root: string, changeId: string, confirmHash: string, undo: boolean) {
  async function confirmed() {
    const entry = await load(root, changeId);
    if (entry.confirmHash !== confirmHash) throw new HttpError(409, '确认摘要与预览不符，请重新审阅。');
    return entry;
  }
  const initial = await confirmed();
  // Editor acknowledgement can trigger a normal save. Acquire the mutation lock afterwards.
  const paths = new Set([initial.path, initial.path.normalize('NFC'), initial.path.normalize('NFD')]);
  const release = await prepareEditorCommit(root, [...paths]);
  try {
    return await withProjectMutation(root, async () => {
      const entry = await confirmed();
      const { before, after } = await images(root, entry);
      const expected = undo ? entry.afterHash : entry.beforeHash;
      const desired = undo ? entry.beforeHash : entry.afterHash;
      const final = undo ? 'undone' : 'applied';
      const actual = (await current(root, entry.path))?.hash ?? null;
      if (entry.status === final && actual === desired) return describe(entry, before, after);
      if (entry.status !== (undo ? 'applied' : 'proposed')) throw new HttpError(409, '当前变更状态不允许此操作。');
      if (!undo) await checkManifest(root,entry.expectedManifestHash);
      if (actual !== expected) {
        await record(root, entry, 'conflicted');
        throw conflict(entry.path, actual);
      }
      release.assertActive();
      await record(root, entry, undo ? 'undoing' : 'applying');
      let leaseLost = false;
      const check = () => {
        try { release.assertActive(); }
        catch (error) { leaseLost = true; throw error; }
      };
      try {
        check();
        if (expected === null) {
          await createExclusive(root, entry.path, after, check);
        } else if (desired === null) {
          await preserveRecovery(root, entry.path, after);
          const filename = await assertNoSymlinks(root, entry.path);
          if ((await current(root, entry.path))?.hash !== expected) throw conflict(entry.path);
          check();
          await fs.unlink(filename);
        } else {
          await saveDocument(root, entry.path, undo ? before : after, expected, check);
        }
      } catch (error) {
        if (leaseLost) {
          await record(root, entry, undo ? 'applied' : 'proposed');
          throw error;
        }
        if (error instanceof HttpError && error.statusCode === 409) {
          await record(root, entry, 'conflicted');
          throw conflict(entry.path);
        }
        throw error; // A storage failure leaves an in-flight record for recovery.
      }
      const latest = (await current(root, entry.path))?.hash ?? null;
      if (latest !== desired) {
        await record(root, entry, 'conflicted');
        throw conflict(entry.path, latest);
      }
      await record(root, entry, final);
      return describe(entry, before, after);
    });
  } finally { release(); }
}

export async function applyChange(root: string, changeId: string, confirmHash: string) {
  return commit(root, changeId, confirmHash, false);
}

export async function undoChange(root: string, changeId: string, confirmHash: string) {
  return commit(root, changeId, confirmHash, true);
}

// Single-file operations can be reconciled from disk. Recovery never replays a write or deletion.
export async function recoverChanges(root: string) {
  return withProjectMutation(root, async () => {
    const folder = await assertNoSymlinks(root, pending, true);
    const names = await fs.readdir(folder).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    const recovered: Pick<Entry, 'changeId' | 'path' | 'status'>[] = [];
    for (const name of names) {
      if (!idPattern.test(name)) continue;
      const entry = await load(root, name);
      if (!inFlight(entry.status)) {
        await clearMarker(root, name);
        continue;
      }
      let status: Status = 'conflicted';
      try {
        const actual = (await current(root, entry.path))?.hash ?? null;
        if (actual === entry.afterHash) status = 'applied';
        else if (actual === entry.beforeHash) status = entry.status === 'undoing' ? 'undone' : 'proposed';
      } catch (error) {
        // An external replacement may be binary, too large, private or a symlink.
        if (!(error instanceof HttpError) || ![403, 409, 413, 415].includes(error.statusCode)) throw error;
      }
      await record(root, entry, status);
      recovered.push({ changeId: entry.changeId, path: entry.path, status });
    }
    return recovered;
  });
}
