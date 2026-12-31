import fs from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import { validateProvenance, type ProvenanceRange } from '../shared/writing-provenance.ts';
import { assertNoSymlinks } from './security.ts';
import { atomicWrite, hash } from './storage.ts';

const directory = '.workbench/writing-provenance';
const sidecarPath = (file: string) => directory + '/' + hash(file) + '.json';
// Index filenames once per rename. Unmarked papers and binary assets need no content scan.
export async function writingProvenanceIndex(root: string) {
  try {
    const names = new Set(await fs.readdir(await assertNoSymlinks(root, directory)));
    return (file: string) => names.has(hash(file) + '.json');
  } catch { return () => false; }
}

const maxBytes = 2 * 1024 * 1024;
const maxSourceBytes = 3 * 1024 * 1024;

// Digest belongs to this revision's canonical nonempty range set, not to the
// manuscript bytes. Empty and missing range sets convey the same unknown state.
export const provenanceHash = (ranges: ProvenanceRange[] | undefined) =>
  ranges?.length ? hash(JSON.stringify(ranges)) : undefined;

// Use both the bytes and the local file revision. In particular, an external
// editor or a restored file may produce identical bytes with unknown authorship.
export const sourceRevision = (stat: BigIntStats) =>
  [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');

interface Record {
  version: 1;
  path: string;
  hash: string;
  revision: string;
  ranges: ProvenanceRange[];
}

/** Provenance is optional. Invalid, missing, too large or inaccessible metadata
 * never makes a manuscript unreadable, and must never supply guessed labels. */
export async function readWritingProvenance(root: string, file: string, contentHash: string, revision: string, length: number): Promise<ProvenanceRange[] | undefined> {
  try {
    const filename = await assertNoSymlinks(root, sidecarPath(file));
    const stat = await fs.stat(filename);
    if (!stat.isFile() || stat.size > maxBytes) return;
    const record = JSON.parse(await fs.readFile(filename, 'utf8')) as Partial<Record>;
    if (record?.version !== 1 || record.path !== file || record.hash !== contentHash || record.revision !== revision) return;
    return validateProvenance(record.ranges, length) ?? undefined;
  } catch { return undefined; }
}

/** Remove a previous association without following links or directories. */
export async function clearWritingProvenance(root: string, file: string): Promise<void> {
  try {
    const filename = await assertNoSymlinks(root, sidecarPath(file), true);
    await fs.rm(filename, { force: true });
  } catch { /* A mismatched source revision is still ignored on read. */ }
}

/** Called after a successful source replacement, under the existing file lock.
 * Return only confirmed metadata. A metadata failure never rolls back the paper.
 * Old sidecars are tied to the pre-save revision and cannot colour the new text. */
export async function writeWritingProvenance(root: string, file: string, contentHash: string, ranges: ProvenanceRange[] | undefined, staged?: BigIntStats): Promise<ProvenanceRange[] | undefined> {
  if (!ranges?.length) {
    await clearWritingProvenance(root, file);
    return ranges;
  }
  try {
    const source = await assertNoSymlinks(root, file);
    // The identity comes from the source file *before* its controlled rename.
    // A new inode or an in-place modification with changed mtime is not our
    // file. Verify bytes and a stable open-handle revision as well: an external
    // process can still change the path after our content CAS succeeds.
    if (!staged) return;
    const handle = await fs.open(source, 'r');
    let revision: string;
    try {
      const stat = await handle.stat({ bigint: true });
      if (!stat.isFile() || stat.size > BigInt(maxSourceBytes) || stat.dev !== staged.dev || stat.ino !== staged.ino || stat.size !== staged.size || stat.mtimeNs !== staged.mtimeNs) return;
      revision = sourceRevision(stat);
      if (hash(await handle.readFile()) !== contentHash || sourceRevision(await handle.stat({ bigint: true })) !== revision) return;
    } finally { await handle.close(); }
    const record: Record = { version: 1, path: file, hash: contentHash, revision, ranges };
    const bytes = JSON.stringify(record);
    if (Buffer.byteLength(bytes) > maxBytes) return;
    const relative = sidecarPath(file);
    const filename = await assertNoSymlinks(root, relative, true);
    await atomicWrite(filename, bytes, async () => { await assertNoSymlinks(root, relative, true); });
    if (sourceRevision(await fs.stat(source, { bigint: true })) !== revision) return;
    return ranges;
  } catch { return undefined; }
}
