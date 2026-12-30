import fs from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FileDocument, FileEntry } from '../shared/types.ts';
import { HttpError, assertNoSymlinks, editablePath, relativePath } from './security.ts';
import { hash, preserveRecovery, withLock, withProjectMutation } from './storage.ts';
import { validateProvenance } from '../shared/writing-provenance.ts';
import { clearWritingProvenance, readWritingProvenance, sourceRevision, writeWritingProvenance, provenanceHash } from './writing-provenance.ts';

const excluded = new Set(['.git', 'build', 'submissions', '.workbench', '.DS_Store']);
export async function listFiles(root: string): Promise<FileEntry[]> {
  const entries: FileEntry[] = [];
  async function walk(folder: string, prefix = '') {
    await assertNoSymlinks(root, prefix);
    for (const entry of (await fs.readdir(folder, { withFileTypes: true })).sort((a,b) => a.name.localeCompare(b.name))) {
      if (excluded.has(entry.name) || entry.name.startsWith('.') || (!prefix && entry.name === 'project.json') || entry.isSymbolicLink()) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { entries.push({ path: relative, name: entry.name, type: 'directory' }); await walk(path.join(folder, entry.name), relative); }
      else if (entry.isFile()) entries.push({ path: relative, name: entry.name, type: 'file', size: (await fs.stat(path.join(folder, entry.name))).size });
    }
  }
  await walk(root); return entries;
}
async function documentWithRevision(root: string, value: string): Promise<{document: FileDocument; stat: BigIntStats}> {
  const file = relativePath(value);
  if (file === 'project.json' || file.split('/').some(p => p.startsWith('.')) || ['build','submissions'].includes(file.split('/')[0])) throw new HttpError(403, '此文件不在编辑区内。');
  const filename = await assertNoSymlinks(root, file);
  const stat = await fs.stat(filename, { bigint: true });
  if (!stat.isFile()) throw new HttpError(400, '请选择文件。');
  if (stat.size > BigInt(3 * 1024 * 1024)) throw new HttpError(413, '该文件较大，请下载或使用预览打开。');
  const bytes = await fs.readFile(filename);
  if (bytes.includes(0)) throw new HttpError(415, '二进制文件请使用预览或下载。');
  let content: string;
  try { content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new HttpError(415, '此文件不是有效的 UTF-8 文本，请下载原文件。'); }
  const contentHash = hash(bytes);
  let provenance = await readWritingProvenance(root, file, contentHash, sourceRevision(stat), content.length);
  // If the source changed while we read its bytes/sidecar, the text snapshot
  // may still be useful, but the old physical revision cannot certify labels.
  if (provenance?.length) {
    const latestStat = await fs.stat(filename, { bigint: true }).catch(() => undefined);
    if (!latestStat || sourceRevision(latestStat) !== sourceRevision(stat)) provenance = undefined;
  }
  return { document: { path: file, content, hash: contentHash, ...(provenance ? { provenance } : {}), ...(provenance?.length ? { provenanceHash: provenanceHash(provenance) } : {}) }, stat };
}
export async function document(root: string, value: string): Promise<FileDocument> {
  return (await documentWithRevision(root, value)).document;
}
export async function saveDocument(root: string, value: string, content: unknown, expectedHash: unknown, beforeReplace?: () => void, provenanceValue?: unknown, expectedProvenanceHash?: unknown): Promise<FileDocument> {
  const file = editablePath(value);
  if (typeof content !== 'string' || content.includes('\0') || Buffer.byteLength(content) > 3 * 1024 * 1024) throw new HttpError(400, '文件内容无效或超过 3 MB。');
  const provenance = provenanceValue === undefined ? undefined : validateProvenance(provenanceValue, content.length);
  if (provenance === null) throw new HttpError(400, '文字来源标记无效。');
  const bytes = Buffer.from(content, 'utf8');
  if (bytes.toString('utf8') !== content) throw new HttpError(400, '文件内容无法完整编码为 UTF-8。');
  if (expectedHash !== null && (typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHash))) throw new HttpError(400, '保存时必须提供文件版本；新文件使用 null。');
  if (expectedProvenanceHash !== undefined && expectedProvenanceHash !== null && (typeof expectedProvenanceHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedProvenanceHash))) throw new HttpError(400, '文字来源版本无效。');
  const matches = (current: FileDocument | null) => (current?.hash ?? null) === expectedHash && (expectedProvenanceHash === undefined || (current?.provenanceHash ?? null) === expectedProvenanceHash);
  return withProjectMutation(root, () => withLock(`file:${root}:${file}`, async () => {
    const filename = await assertNoSymlinks(root, file, true);
    let current: FileDocument | null = null;
    try { current = await document(root, file); } catch (error) { if ((error as HttpError).statusCode !== 404) throw error; }
    if (!matches(current)) throw new HttpError(409, '磁盘文件或文字来源已变化，已保留双方内容。请比较后再保存。', { current });
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await assertNoSymlinks(root, file, true);
    const temporary = path.join(path.dirname(filename), `.${path.basename(filename)}.${randomUUID()}.tmp`);
    let staged: BigIntStats | undefined;
    try {
      await fs.writeFile(temporary, bytes, {flag:'wx'});
      if (provenance?.length) staged = await fs.stat(temporary, { bigint: true }).catch(() => undefined);
      if (current) await preserveRecovery(root, file, Buffer.from(current.content, 'utf8'));
      // Recheck after preparing the replacement so an external editor cannot be
      // overwritten merely because it saved while we were writing the temp file.
      let latest: FileDocument | null = null;
      try { latest = await document(root, file); } catch (error) { if ((error as HttpError).statusCode !== 404) throw error; }
      if (!matches(latest)) throw new HttpError(409, '磁盘文件或文字来源在保存期间发生变化，浏览器草稿已保留。', { current: latest });
      await assertNoSymlinks(root, file, true);
      beforeReplace?.();
      await fs.rename(temporary, filename);
    } finally { await fs.rm(temporary, {force:true}); }
    const contentHash = hash(bytes);
    const savedProvenance = await writeWritingProvenance(root, file, contentHash, provenance, staged);
    return { path: file, content, hash: contentHash, ...(savedProvenance ? { provenance: savedProvenance } : {}), ...(savedProvenance?.length ? { provenanceHash: provenanceHash(savedProvenance) } : {}) };
  }));
}
export async function renameDocument(root: string, fromValue: string, toValue: string, expectedHash: unknown): Promise<FileDocument> {
  const from = editablePath(fromValue), to = editablePath(toValue);
  if (from === to) return document(root, from);
  return withProjectMutation(root, () => withLock(`rename:${root}`, () => withLock(`file:${root}:${from}`, () => withLock(`file:${root}:${to}`, async () => {
    const source = await document(root, from);
    if (source.hash !== expectedHash) throw new HttpError(409, '文件已变化，请重新载入后再重命名。', { current: source });
    const destination = await assertNoSymlinks(root, to, true);
    if (await fs.lstat(destination).then(() => true).catch(error => { if (error.code === 'ENOENT') return false; throw error; })) throw new HttpError(409, '目标文件已存在。');
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await assertNoSymlinks(root, to, true);
    const latest = await documentWithRevision(root, from);
    if (latest.document.hash !== expectedHash) throw new HttpError(409, '文件在重命名期间发生变化，请重新载入。', { current: latest.document });
    await fs.rename(path.join(root, from), destination);
    const provenance = await writeWritingProvenance(root, to, latest.document.hash, latest.document.provenance, latest.stat);
    await clearWritingProvenance(root, from);
    return { path: to, content: latest.document.content, hash: latest.document.hash, ...(provenance ? { provenance } : {}), ...(provenance?.length ? { provenanceHash: provenanceHash(provenance) } : {}) };
  }))));
}
export async function upload(root: string, directory: string, name: string, buffer: Buffer): Promise<string> {
  if (!name || name.includes('/') || name.includes('\\') || name.startsWith('.')) throw new HttpError(400, '上传文件名无效。');
  const target = editablePath(directory ? `${relativePath(directory)}/${name}` : name);
  return withProjectMutation(root, () => withLock(`file:${root}:${target}`, async () => {
    const filename = await assertNoSymlinks(root, target, true);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await assertNoSymlinks(root, target, true);
    try { await fs.writeFile(filename, buffer, { flag: 'wx' }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new HttpError(409, '同名文件已存在，请更名后上传。'); throw error; }
    await clearWritingProvenance(root, target);
    return target;
  }));
}
export async function createDirectory(root:string,value:unknown,expectedHash:unknown):Promise<{path:string}> {
  const folder=editablePath(value);
  if(folder.split('/')[0]==='project.json')throw new HttpError(403,'项目配置不允许作为新建目录的路径。');
  if(expectedHash!==null)throw new HttpError(400,'新建目录必须使用 expectedHash:null。');
  return withProjectMutation(root,()=>withLock(`file:${root}:${folder}`,async()=>{
    const filename=await assertNoSymlinks(root,folder,true);
    await fs.mkdir(path.dirname(filename),{recursive:true});
    await assertNoSymlinks(root,folder,true);
    try{await fs.mkdir(filename);}catch(error){if((error as NodeJS.ErrnoException).code==='EEXIST')throw new HttpError(409,'同名文件或目录已存在，请更名后创建。');throw error;}
    return{path:folder};
  }));
}
export async function search(root: string, query: string): Promise<{ path: string; line: number; text: string }[]> {
  if (!query.trim()) return [];
  if (query.length > 200) throw new HttpError(400, '搜索词过长。');
  const results: { path: string; line: number; text: string }[] = [];
  for (const entry of await listFiles(root)) {
    if (entry.type !== 'file' || !/\.(tex|bib|md|txt|json|csv|sty|cls|bst)$/i.test(entry.path) || (entry.size ?? 0) > 2 * 1024 * 1024) continue;
    const content = await fs.readFile(await assertNoSymlinks(root, entry.path), 'utf8');
    for (const [index, line] of content.split('\n').entries()) {
      if (line.toLowerCase().includes(query.toLowerCase())) results.push({ path: entry.path, line: index + 1, text: line.slice(0, 400) });
      if (results.length >= 200) return results;
    }
  }
  return results;
}
