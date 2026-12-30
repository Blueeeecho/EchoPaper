import { createHash } from 'node:crypto';
import { isBuiltin } from 'node:module';
import { constants } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import JSZip from 'jszip';

const systemDir = fileURLToPath(new URL('../', import.meta.url));
const sourceDir = path.join(systemDir, 'plugin');
const defaultCcfaDir = path.resolve(systemDir, '../shared/skills/ccfa-writing');
const packageName = 'echopaper';
const receiptName = '.echopaper-release.json';
const cliPath = 'dist/cli.mjs';
const packageFiles = [
  'README.md', 'plugin.json', 'mcp.json', 'orca-plugin.json',
  'hosts/t3-code.settings.json', 'skills/echopaper/SKILL.md',
  'skills/echopaper/references/revision.md',
];
const ccfaFiles = [
  'SKILL.md',
  'assets/00_core.tex', 'assets/tab_ablation.tex', 'assets/tab_grouped_main.tex',
  'assets/tab_main.tex', 'assets/tab_mechanism.tex',
  'references/01-macro-skeleton-and-archetypes.md',
  'references/02-section-by-section-blueprint.md',
  'references/03-anti-ai-and-stance-rules.md',
  'references/04-latex-and-table-conventions.md',
  'references/05-self-review-and-rebuttal-gate.md',
  'references/06-multi-model-quality-gates.md',
  'scripts/audit_manuscript.py',
];

const json = value => `${JSON.stringify(value, null, 2)}\n`;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));

async function lstatIfPresent(file) {
  return lstat(file).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

async function writeReleaseFile(root, relative, contents) {
  const file = path.join(root, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, contents);
}

async function copyReleaseFile(from, to, relative) {
  const source = path.join(from, relative);
  const sourceRoot = await realpath(from);
  if (!(await lstat(source)).isFile() || !(await realpath(source)).startsWith(`${sourceRoot}${path.sep}`)) {
    throw new Error(`Release input is outside its source directory: ${source}`);
  }
  const file = path.join(to, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await copyFile(source, file);
}

async function bundleCli(root) {
  const result = await build({
    absWorkingDir: systemDir,
    entryPoints: ['server/plugin/main.ts'],
    outfile: path.join(root, cliPath),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    legalComments: 'eof',
    metafile: true,
    banner: { js: "#!/usr/bin/env node\nimport { createRequire as _createRequire } from 'node:module';\nconst require = _createRequire(import.meta.url);" },
  });
  const [output] = Object.values(result.metafile.outputs);
  const external = output.imports.filter(item => item.external && !isBuiltin(item.path));
  if (external.length > 0) {
    throw new Error(`CLI has external runtime dependencies: ${external.map(item => item.path).join(', ')}`);
  }
  await chmod(path.join(root, cliPath), 0o755);
  return Object.keys(output.inputs);
}

async function writeLicenses(root, inputs) {
  const dependencyDirs = new Set();
  for (const input of inputs) {
    const segments = input.split('/');
    const modulesIndex = segments.lastIndexOf('node_modules');
    if (modulesIndex < 0) {
      // Reuse the app's route, workspace identity, and local instance discovery.
      if (['scripts/graceful-stop.mjs', 'scripts/workspace-layout.mjs', 'src/academic/navigation.ts'].includes(input)) continue;
      if (!['server', 'shared'].includes(segments[0])) throw new Error(`Unexpected bundle input: ${input}`);
      continue;
    }
    if (segments[0] !== 'node_modules') throw new Error(`Unexpected dependency location: ${input}`);
    const packageEnd = modulesIndex + (segments[modulesIndex + 1].startsWith('@') ? 3 : 2);
    dependencyDirs.add(path.resolve(systemDir, ...segments.slice(0, packageEnd)));
  }
  const notices = new Map();
  for (const dir of [...dependencyDirs].sort()) {
    const { name, version, license } = await readJson(path.join(dir, 'package.json'));
    const key = `${name}@${version}`;
    const entries = await readdir(dir, { withFileTypes: true });
    const files = entries.filter(entry => entry.isFile() && /^(licen[cs]e|copying|notice|unlicense)(?:[._-].*)?$/i.test(entry.name));
    if (!files.some(file => !/^notice/i.test(file.name))) throw new Error(`Missing bundled license for ${key}`);
    const label = `licenses/${key}`;
    for (const { name: file } of files) await copyReleaseFile(dir, path.join(root, label), file);
    notices.set(key, { name, version, license, directory: label });
  }
  await writeReleaseFile(root, 'licenses/index.json', json([...notices.values()]));
}

async function copyCcfaSkill(root, ccfaDir) {
  const skill = path.join(root, 'skills/ccfa-writing');
  for (const file of ccfaFiles) await copyReleaseFile(ccfaDir, skill, file);
  // Share writing rules verbatim. Only the access guide depends on the host.
  await copyReleaseFile(ccfaDir, skill, 'references/plugin-access.md');
  await rename(path.join(skill, 'references/plugin-access.md'), path.join(skill, 'references/access.md'));
}

async function inventory(root, dir = '') {
  const entries = await readdir(path.join(root, dir), { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    const relative = dir ? `${dir}/${entry.name}` : entry.name;
    const absolute = path.join(root, relative);
    if (relative === receiptName && entry.isFile()) continue;
    if (entry.isDirectory()) {
      files.push([relative, null], ...await inventory(root, relative));
    } else if (entry.isFile()) {
      files.push([relative, sha256(await readFile(absolute))]);
    } else {
      throw new Error(`Unexpected file type in release: ${absolute}`);
    }
  }
  return files;
}

async function createArchive(root, archive) {
  const files = await inventory(root);
  const zip = new JSZip();
  const date = new Date('2000-01-01T00:00:00Z');
  for (const [relative, hash] of files) {
    if (hash === null) continue;
    zip.file(relative, await readFile(path.join(root, relative)), {
      date, createFolders: false, unixPermissions: relative === cliPath ? 0o100755 : 0o100644,
    });
  }
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', platform: 'UNIX' });
  await writeFile(archive, bytes, { flag: 'wx' });
  return { generator: packageName, files, archiveHash: sha256(bytes) };
}

async function checkExistingRelease(root, archive) {
  const [existingRoot, existingArchive] = await Promise.all([lstatIfPresent(root), lstatIfPresent(archive)]);
  if (!existingRoot && !existingArchive) return { root: false, archive: false };
  const receiptFile = path.join(root, receiptName);
  if (!existingRoot?.isDirectory() || (existingArchive && !existingArchive.isFile()) || !(await lstatIfPresent(receiptFile))?.isFile()) {
    throw new Error(`Refusing to replace an unmanaged release in ${path.dirname(root)}`);
  }
  const receipt = await readJson(receiptFile);
  if (receipt.generator !== packageName || JSON.stringify(receipt.files) !== JSON.stringify(await inventory(root)) ||
      (existingArchive && sha256(await readFile(archive)) !== receipt.archiveHash)) {
    throw new Error(`Refusing to replace a modified release in ${path.dirname(root)}`);
  }
  return { root: true, archive: Boolean(existingArchive) };
}

class ReleaseRecoveryError extends Error {}

async function publish(stage, stagedRoot, stagedArchive, root, archive, previous) {
  const previousRoot = path.join(stage, 'previous-release');
  const previousArchiveCopy = path.join(stage, 'previous.zip');
  let archiveMoved = false;
  let rootMoved = false;
  let rootPublished = false;
  try {
    if (previous.archive) {
      await rename(archive, previousArchiveCopy);
      archiveMoved = true;
    }
    if (previous.root) {
      await rename(root, previousRoot);
      rootMoved = true;
    }
    await rename(stagedRoot, root);
    rootPublished = true;
    await copyFile(stagedArchive, archive, constants.COPYFILE_EXCL);
  } catch (error) {
    try {
      if (rootPublished) await rename(root, stagedRoot);
      if (rootMoved) await rename(previousRoot, root);
      if (archiveMoved) await copyFile(previousArchiveCopy, archive, constants.COPYFILE_EXCL);
    } catch (rollbackError) {
      throw new ReleaseRecoveryError(`Release recovery needed. Previous files are in ${stage}.`, { cause: rollbackError });
    }
    throw error;
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    'out-dir': { type: 'string' }, 'with-ccfa': { type: 'boolean' }, 'ccfa-source': { type: 'string' },
  } });
  const personal = values['with-ccfa'] === true;
  const ccfaDir = values['ccfa-source'] ?? defaultCcfaDir;
  if (values['ccfa-source'] !== undefined && !personal) throw new Error('--ccfa-source requires --with-ccfa');
  if (personal && !path.isAbsolute(ccfaDir)) throw new Error('--ccfa-source must be an absolute path');
  const outDir = values['out-dir'] ?? path.join(systemDir, 'release-plugin');
  if (!path.isAbsolute(outDir)) throw new Error('--out-dir must be an absolute path');
  await mkdir(outDir, { recursive: true });
  const parent = await realpath(outDir);
  const releaseName = personal ? 'echopaper-personal' : packageName;
  const root = path.join(parent, releaseName);
  const archive = path.join(parent, `${releaseName}.zip`);
  const lock = path.join(parent, '.echopaper-build.lock');
  await mkdir(lock);
  let stage;
  let keepStage = false;
  try {
    await checkExistingRelease(root, archive);
    stage = await mkdtemp(path.join(parent, '.echopaper-stage-'));
    const release = path.join(stage, packageName);
    const releaseArchive = path.join(stage, `${packageName}.zip`);
    const inputs = await bundleCli(release);
    await writeLicenses(release, inputs);
    for (const file of packageFiles) await copyReleaseFile(sourceDir, release, file);
    const { version, description } = await readJson(path.join(release, 'plugin.json'));
    const orca = await readJson(path.join(release, 'orca-plugin.json'));
    if (orca.version !== version) throw new Error('Plugin versions must match');
    await writeReleaseFile(release, 'package.json', json({
      name: packageName, version, description, private: true, type: 'module',
      engines: { node: '>=22.13.0' }, bin: { [packageName]: cliPath },
    }));
    if (personal) await copyCcfaSkill(release, ccfaDir);
    const receipt = await createArchive(release, releaseArchive);
    await writeReleaseFile(release, receiptName, json({ ...receipt, edition: personal ? 'personal' : 'public' }));
    const previous = await checkExistingRelease(root, archive);
    try {
      await publish(stage, release, releaseArchive, root, archive, previous);
    } catch (error) {
      keepStage = error instanceof ReleaseRecoveryError;
      throw error;
    }
    console.log(archive);
  } finally {
    try {
      if (stage && !keepStage) await rm(stage, { recursive: true, force: true });
    } finally {
      await rmdir(lock);
    }
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
