import fs, { type FileHandle } from 'node:fs/promises';
import { constants, type BigIntStats } from 'node:fs';
import path from 'node:path';
import { agentPath } from '../agent-path.ts';
import { assertNoSymlinks, editablePath, HttpError } from '../security.ts';
import { hash } from '../storage.ts';

export const MAX_TEXT = 3 * 1024 * 1024;
export const TEXT_EXTENSION = /\.(?:tex|bib|md|txt|json|csv|tsv|yaml|yml|toml|rst|svg|xml|py|r|js|ts|sh|sty|cls|bst)$/i;
const PRIVATE_COMPONENT = /^(?:archive|backups?|build|submissions|node_modules|workspace|_system|agent[-_]runs|ai[-_]conversations|pdf[-_]annotations|credentials?|secrets?|tokens?|api[-_]?keys?)(?:\.|$)/i;
const PRIVATE_OUTLINE = '% EchoPaper: private outline';

export function isPrivateOutline(file: string, bytes: Buffer): boolean {
  return path.posix.basename(file).toLowerCase() === '00_core.tex' &&
    bytes.toString('utf8', 0, 96).split('\n', 1)[0].trim() === PRIVATE_OUTLINE;
}

export function paperPath(value: unknown): string {
  const file = agentPath(value);
  if (file.length > 1000 || /[:\x00-\x1f\x7f]/.test(file)) throw new HttpError(400, '文件路径无效。');
  const parts = file.split('/');
  if (parts.some(part => PRIVATE_COMPONENT.test(part) || /^project\.json$/i.test(part) || /[ .]$/.test(part)) ||
      /^reviews\/[^/]+\/round\.json$/i.test(file)) throw new HttpError(403, '此路径属于工作台内部状态或私有资料。');
  return file;
}

export function writablePaperPath(value: unknown): string {
  const file = editablePath(paperPath(value));
  const parts = file.split('/');
  if (Buffer.from(file, 'utf8').toString('utf8') !== file ||
      !/^(?:manuscript|notes|reviews\/[A-Za-z0-9][\w.-]{0,79}\/response)\//.test(file) ||
      !/\.(tex|bib|md|txt)$/i.test(file) ||
      /^reviews\/[^/]+\/response\/responses\.tex$/i.test(file) ||
      parts.some(part => /[<>"|?*]/.test(part) || /^(?:AGENTS|SKILL|CLAUDE|GEMINI)\.md$/i.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new HttpError(403, '插件只允许修改正文、笔记和回复信中的文本，不允许修改模板、内部记录或生成文件。');
  }
  return file;
}

export function textPath(value: unknown): string {
  const file = paperPath(value);
  if (!TEXT_EXTENSION.test(file)) throw new HttpError(415, '仅支持读取论文中的 UTF-8 文本文件。');
  return file;
}

const sameFile = (a: BigIntStats, b: BigIntStats) =>
  a.dev === b.dev && a.ino === b.ino && a.nlink === b.nlink && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

export async function withBoundedFile<T>(
  root: string,
  relative: string,
  maxBytes: number,
  inspect: (file: string, handle: FileHandle, size: number) => Promise<T>,
): Promise<T> {
  const validate = () => assertNoSymlinks(root, relative);
  const file = await validate();
  const before = await fs.lstat(file, { bigint: true });
  if (!before.isFile()) throw new HttpError(415, '请选择普通文件。');
  if (before.nlink > 1n) throw new HttpError(403, '不允许通过硬链接访问文件。');
  if (before.size > maxBytes) throw new HttpError(413, '文件超过读取上限。');
  let handle: FileHandle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') throw new HttpError(403, '不允许通过符号链接访问文件。');
    throw error;
  }
  try {
    await validate();
    if (!sameFile(before, await handle.stat({ bigint: true }))) throw new HttpError(409, '文件在读取期间变化，请重新读取。');
    const result = await inspect(file, handle, Number(before.size));
    await validate();
    if (!sameFile(before, await handle.stat({ bigint: true })) || !sameFile(before, await fs.lstat(file, { bigint: true })))
      throw new HttpError(409, '文件在读取期间变化，请重新读取。');
    return result;
  } finally {
    await handle.close();
  }
}

export function readBytes(root: string, relative: string, maxBytes: number) {
  return withBoundedFile(root, relative, maxBytes, async (_file, handle, size) => {
    const bytes = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await handle.read(bytes, offset, size - offset, offset);
      if (!bytesRead) throw new HttpError(409, '文件在读取期间变化，请重新读取。');
      offset += bytesRead;
    }
    return bytes;
  });
}

export async function readPaperText(root: string, relative: unknown) {
  const file = textPath(relative);
  const bytes = await readBytes(root, file, MAX_TEXT);
  if (isPrivateOutline(file, bytes))
    throw new HttpError(403, '作者的私有提纲不属于插件读取范围。');
  if (bytes.includes(0)) throw new HttpError(415, '文件不是 UTF-8 文本。');
  let content: string;
  try { content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new HttpError(415, '文件不是 UTF-8 文本。'); }
  return { path: file, size: bytes.length, hash: hash(bytes), content };
}
