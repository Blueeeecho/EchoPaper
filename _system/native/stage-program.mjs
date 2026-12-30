import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const system = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [output, buildDirectory] = process.argv.slice(2);
const target = path.join(output, '_system');
const desktop = path.join(system, 'desktop');
const lock = JSON.parse(fs.readFileSync(path.join(desktop, 'runtime-lock.json'), 'utf8'));
const runtime = lock[`${process.platform}-${process.arch}`];
if (!runtime || process.platform !== 'darwin') throw new Error('轻量启动器的当前发行目标为 Apple Silicon macOS。');
const installed = path.join(system, 'node_modules');
const packageLock = JSON.parse(fs.readFileSync(path.join(system, 'package-lock.json'), 'utf8'));
// Web dependencies are already in dist. The launcher always runs the server
// in external-harness mode, so it needs neither Vite nor the embedded agents.
const serverPackages = [
  '@fastify/multipart', '@fastify/static', '@napi-rs/canvas', '@xmldom/xmldom',
  'better-sqlite3', 'fastify', 'jszip', 'pdf-lib', 'pdfjs-dist',
  'pptx-automizer', 'pptxgenjs', 'tsx', 'yaml', 'zod',
];

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: system, stdio: 'inherit', ...options });
  if (result.error || result.status !== 0) throw result.error ?? new Error(`${command} exited ${result.status}`);
}

function copy(from, to, filter) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true, filter });
}

function hasNoPrivateMetadata(filename) {
  return !['.git', '.DS_Store', '.env', '__pycache__'].includes(path.basename(filename)) &&
    !fs.lstatSync(filename).isSymbolicLink();
}

function unpack(name, tarArgs) {
  const { filename, url, sha256 } = runtime[name];
  const cached = path.join(desktop, '.cache', filename);
  const archive = fs.existsSync(cached) ? cached : path.join(buildDirectory, filename);
  if (archive !== cached) run('/usr/bin/curl', ['--fail', '--location', '--proto', '=https', '--connect-timeout', '15', '--retry', '2', '--output', archive, url]);
  const actual = createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  if (actual !== sha256) throw new Error(`运行组件校验失败：${filename}`);
  const destination = path.join(output, 'tools', name);
  fs.mkdirSync(destination, { recursive: true });
  run('/usr/bin/tar', ['-xzf', archive, '-C', destination, ...tarArgs]);
}

function collectPackage(name, importer = '', seen = new Set()) {
  let location = importer;
  for (;;) {
    const entry = path.posix.join(location, 'node_modules', name);
    const spec = packageLock.packages[entry];
    if (spec && fs.existsSync(path.join(system, entry))) {
      if (seen.has(entry)) break;
      seen.add(entry);
      for (const dependency of Object.keys({ ...spec.dependencies, ...spec.peerDependencies, ...spec.optionalDependencies })) {
        collectPackage(dependency, entry, seen);
      }
      break;
    }
    if (!location) break;
    const parent = location.lastIndexOf('/node_modules/');
    location = parent < 0 ? '' : location.slice(0, parent);
  }
  return seen;
}

// Keep just the editor / translation / export dependencies shared with standalone mode.
const sharedAgentFiles = new Set(['maintenance.ts','editor-barrier.ts','model-gateway.ts','conversation-compactions.ts']);
for (const name of ['server', 'shared', 'package.json']) copy(path.join(system, name), path.join(target, name), filename => {
  if (path.basename(path.dirname(filename))==='agents' && !sharedAgentFiles.has(path.basename(filename))) return false;
  return hasNoPrivateMetadata(filename);
});
for (const name of [
  'control.mjs', 'agent-runtime.mjs', 'echopaper.mjs', 'graceful-stop.mjs', 'workspace-layout.mjs', 'migrate-workspace.mts',
  'provider-keychain.py', 'backup-archive.py', 'import-project-zip.py', 'submission-archive.py',
]) copy(path.join(system, 'scripts', name), path.join(target, 'scripts', name), hasNoPrivateMetadata);
for (const name of ['templates', 'checklists', 'presentation-styles']) {
  copy(path.join(system, '..', 'shared', name), path.join(output, 'shared', name), hasNoPrivateMetadata);
}

const packages = new Set();
for (const name of serverPackages) {
  if (!fs.existsSync(path.join(installed, name))) throw new Error(`缺少服务依赖：${name}`);
  collectPackage(name, '', packages);
}
for (const name of [...packages].sort()) {
  const source = path.join(system, name);
  copy(source, path.join(target, name), filename => {
    if (filename === source) return true;
    if (['node_modules', '.git', '.DS_Store', '.env'].includes(path.basename(filename)) ||
        /\.(?:map|d\.ts|d\.mts)$/.test(filename)) return false;
    const rel=path.relative(source,filename);
    if (name==='node_modules/pdfjs-dist' && ['build','types','web','legacy/web','legacy/image_decoders'].includes(rel)) return false;
    return true;
  });
}

const pluginOut=path.join(buildDirectory,'plugin-release');
const writingSkill=path.join(system,'../shared/skills/ccfa-writing/SKILL.md');
const personal=fs.existsSync(writingSkill);
run(process.execPath,[path.join(system,'scripts/build-plugin.mjs'),'--out-dir',pluginOut,...(personal?['--with-ccfa']:[])]);
copy(path.join(pluginOut,personal?'echopaper-personal':'echopaper'),path.join(output,'plugin'),hasNoPrivateMetadata);

// Only reachable frontend assets are copied by a clean Vite production build.
run(process.execPath, [path.join(installed, 'vite/bin/vite.js'), 'build', '--outDir', path.join(target, 'dist'), '--emptyOutDir']);
const nodePrefix = runtime.node.filename.replace(/\.tar\.gz$/, '');
unpack('node', ['--strip-components=1', `${nodePrefix}/bin/node`, `${nodePrefix}/LICENSE`]);
unpack('python', ['--strip-components=1', '--exclude', 'python/include', '--exclude', 'python/share', '--exclude', 'python/lib/python3.12/site-packages/pip*']);
unpack('tectonic', []);
fs.writeFileSync(path.join(target, '.echopaper-packaged'), '');
run(path.join(output, 'tools/node/bin/node'), ['--import', 'tsx', '--input-type=module', '-e',
  "await import('./server/index.ts'); const { createRequire } = await import('node:module'); const require = createRequire(import.meta.url); const sqlite = new (require('better-sqlite3'))(':memory:'); sqlite.prepare('select 1').get(); sqlite.close(); require('@napi-rs/canvas').createCanvas(1,1);"],
{ cwd: target });
run(path.join(output, 'tools/node/bin/node'), ['scripts/echopaper.mjs','plugin','help'], { cwd: target });
