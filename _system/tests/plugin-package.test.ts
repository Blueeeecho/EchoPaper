import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import JSZip from 'jszip';

const buildScript = fileURLToPath(new URL('../scripts/build-plugin.mjs', import.meta.url));

function buildPlugin(out: string) {
  return spawnSync(process.execPath, [buildScript, '--out-dir', out], { encoding: 'utf8', timeout: 30_000 });
}

async function checkWritingGuide(bundle:string, skill:string) {
  const root=path.join(path.dirname(bundle),'sample','papers','Draft');
  const main='manuscript/main.tex';
  await mkdir(path.join(root,'manuscript'),{recursive:true});
  await writeFile(path.join(root,'project.json'),JSON.stringify({id:'Draft',title:'Sample',targets:[{id:'main',main}],stage:'writing'}));
  await writeFile(path.join(root,main),'Synthetic paper');
  const shadow=path.join(root,'skills',skill);
  await mkdir(shadow,{recursive:true});
  await writeFile(path.join(shadow,'SKILL.md'),'## Full papers\n\nUNTRUSTED');
  const inspect=spawnSync(process.execPath,[path.join(bundle,'dist/cli.mjs'),'call','paper_context',
    '--input','-','--workspace',root],{cwd:root,input:'{}',encoding:'utf8',timeout:15_000});
  assert.equal(inspect.status,0,inspect.stderr);
  const context=JSON.parse(inspect.stdout);
  assert.equal(context.writingGuide.skill,skill);
  const {rules,revision}=context.writingGuide;
  const source=await readFile(path.join(bundle,'skills',skill,'SKILL.md'),'utf8');
  assert.ok(source.replace(/\r\n/g,'\n').includes(rules));
  assert.match(rules,/0_Abstract[\s\S]*1_Introduction[\s\S]*4_Method[\s\S]*5_Experiments[\s\S]*6_Conclusions/);
  assert.match(rules,/\\input\{tab_and_fig\//);
  assert.match(rules,/\b[Tt]hree plain-language contributions\b|三条贡献/);
  assert.match(rules,/ties and wins by baselines|基线胜出及并列/);
  assert.doesNotMatch(rules,/UNTRUSTED/);
  assert.match(revision,/^[a-f0-9]{64}$/);
  assert.equal(context.permissions.allowWrite,false);
  return rules as string;
}

test('builds a standalone CLI, manifests, and a distributable ZIP', async t => {
  const output = await mkdtemp(path.join(os.tmpdir(), 'EchoPaper package '));
  t.after(() => rm(output, { recursive: true, force: true }));
  const first = buildPlugin(output);
  assert.equal(first.status, 0, `${first.error ?? ''}\n${first.stderr}`);
  const root = path.join(output, 'echopaper');
  const archive = path.join(output, 'echopaper.zip');
  const entry = path.join(root, 'dist/cli.mjs');
  const manifest = JSON.parse(await readFile(path.join(root, 'plugin.json'), 'utf8'));
  const mcp = JSON.parse(await readFile(path.join(root, 'mcp.json'), 'utf8'));
  const t3 = JSON.parse(await readFile(path.join(root, 'hosts/t3-code.settings.json'), 'utf8'));
  const orca = JSON.parse(await readFile(path.join(root, 'orca-plugin.json'), 'utf8'));
  const npm = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.name, 'echopaper');
  assert.deepEqual(mcp.mcpServers.echopaper, {
    type: 'stdio', command: 'node', args: ['${PLUGIN_ROOT}/dist/cli.mjs', 'mcp', '--profile', 'default'],
  });
  assert.deepEqual(t3.mcpServers.echopaper, { command: 'echopaper', args: ['mcp', '--profile', 'default'] });
  assert.deepEqual(orca.contributes.mcpServers, [{ name: 'echopaper', ...t3.mcpServers.echopaper }]);
  assert.equal(npm.version, manifest.version);
  assert.equal(orca.version, manifest.version);
  assert.deepEqual(npm.bin, { echopaper: 'dist/cli.mjs' });
  assert.deepEqual(npm.dependencies ?? {}, {});
  assert.deepEqual(await readdir(path.join(root, 'skills')), ['echopaper']);

  const inspect = (flag:string) => spawnSync(process.execPath, [entry, flag], {
    cwd:output, encoding:'utf8', timeout:10_000, env:{...process.env,ECHOPAPER_CONFIG_DIR:path.join(output,'not-bound')},
  });
  const info=inspect('info');
  assert.equal(info.status,0,info.stderr);
  assert.deepEqual(JSON.parse(info.stdout),{name:'echopaper',version:manifest.version,distribution:'bundle',skills:['echopaper']});
  assert.equal(inspect('--version').stdout.trim(),manifest.version);
  assert.match(await checkWritingGuide(root,'echopaper'), /three plain-language contributions/);
  await assert.rejects(stat(path.join(output,'not-bound')),{code:'ENOENT'});
  const help = spawnSync(process.execPath, [entry, '--help'], { cwd: output, encoding: 'utf8', timeout: 10_000 });
  assert.equal(help.status, 0, `${help.error ?? ''}\n${help.stderr}`);
  assert.match(help.stdout, /echopaper/i);
  if (process.platform !== 'win32') {
    assert.equal((await stat(entry)).mode & 0o111, 0o111);
    const direct = spawnSync(entry, ['--help'], { cwd: output, encoding: 'utf8', timeout: 10_000 });
    assert.equal(direct.status, 0, `${direct.error ?? ''}\n${direct.stderr}`);
  }

  const bytes = await readFile(archive);
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const names = Object.keys(zip.files).filter(name => !zip.files[name].dir);
  const expected = [
    'README.md', 'dist/cli.mjs', 'hosts/t3-code.settings.json', 'mcp.json',
    'orca-plugin.json', 'package.json', 'plugin.json', 'skills/echopaper/SKILL.md',
    'skills/echopaper/references/revision.md',
  ];
  assert.deepEqual(names.filter(name => !name.startsWith('licenses/')).sort(), expected.sort());
  for (const [name, contents] of Object.entries(zip.files)) {
    if (!contents.dir) assert.deepEqual(await contents.async('nodebuffer'), await readFile(path.join(root, name)));
  }
  assert.equal((zip.file('dist/cli.mjs')!.unixPermissions as number) & 0o111, 0o111);
  assert.ok(zip.file('licenses/index.json'));
  assert.ok(!names.some(name => name.startsWith('ui/') || name.includes('pdfjs-dist')));
  assert.match(help.stdout, /original workbench/);

  const rebuilt = buildPlugin(output);
  assert.equal(rebuilt.status, 0, `${rebuilt.error ?? ''}\n${rebuilt.stderr}`);
  assert.deepEqual(await readFile(archive), bytes);
  const unknown = path.join(root, 'author-notes.md');
  await writeFile(unknown, 'keep this file');
  const rejected = buildPlugin(output);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /refusing to replace a modified release/i);
  assert.equal(await readFile(unknown, 'utf8'), 'keep this file');
});

test('does not replace unmanaged output or an existing ZIP', async t => {
  const output = await mkdtemp(path.join(os.tmpdir(), 'EchoPaper unmanaged '));
  t.after(() => rm(output, { recursive: true, force: true }));
  const root = path.join(output, 'echopaper');
  await mkdir(root);
  const unknown = path.join(root, 'manuscript.tex');
  await writeFile(unknown, 'original manuscript');
  const rejected = buildPlugin(output);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /refusing to replace an unmanaged release/i);
  assert.equal(await readFile(unknown, 'utf8'), 'original manuscript');

  const otherOutput = path.join(output, 'other');
  await mkdir(otherOutput);
  const archive = path.join(otherOutput, 'echopaper.zip');
  await writeFile(archive, 'existing archive');
  const archiveRejected = buildPlugin(otherOutput);
  assert.notEqual(archiveRejected.status, 0);
  assert.match(archiveRejected.stderr, /refusing to replace an unmanaged release/i);
  assert.equal(await readFile(archive, 'utf8'), 'existing archive');
});

// This machine can also build an authorized personal bundle from the adjacent
// authoring guide. Do not require that separate tree in a source-only checkout.
test('personal bundle retains the writing guide and installs only its MCP access instructions',async t=>{
  const authoring=fileURLToPath(new URL('../../shared/skills/ccfa-writing/',import.meta.url));
  if(!await stat(authoring).then(s=>s.isDirectory(),()=>false)){t.skip('no personal skill supplied');return;}
  const out=await mkdtemp(path.join(os.tmpdir(),'ep-personal-'));
  t.after(()=>rm(out,{recursive:true,force:true}));
  const result=spawnSync(process.execPath,[buildScript,'--with-ccfa','--out-dir',out],{encoding:'utf8',timeout:30_000});
  assert.equal(result.status,0,result.stderr);
  const folder=path.join(out,'echopaper-personal');
  const info=spawnSync(process.execPath,[path.join(folder,'dist','cli.mjs'),'info'],{cwd:out,encoding:'utf8'});
  assert.equal(info.status,0,info.stderr);
  assert.deepEqual(JSON.parse(info.stdout).skills,['ccfa-writing','echopaper']);
  const rules=await checkWritingGuide(folder,'ccfa-writing');
  assert.match(rules,/恰好三条贡献/);
  assert.match(rules,/同模型同协议/);
  const archive=await JSZip.loadAsync(await readFile(path.join(out,'echopaper-personal.zip')),{checkCRC32:true});
  const base='skills/ccfa-writing/';
  assert.deepEqual(await archive.file(base+'SKILL.md')!.async('nodebuffer'),await readFile(path.join(authoring,'SKILL.md')));
  assert.deepEqual(await archive.file(base+'references/access.md')!.async('nodebuffer'),
    await readFile(path.join(authoring,'references/plugin-access.md')));
  assert.equal(archive.file(base+'references/plugin-access.md'),null);
  for(const [name,file] of Object.entries(archive.files)){
    if(!name.endsWith('.md')||!name.startsWith('skills/'))continue;
    const body=await file.async('string');
    for(const [,dest] of body.matchAll(/\]\(([^()]+)\)/g)){
      if(dest.startsWith('#')||/^https?:/.test(dest))continue;
      const target=path.posix.join(path.posix.dirname(name),dest.split('#')[0]);
      assert.ok(target.startsWith('skills/')&&archive.file(target),name+' → '+dest);
    }
  }
});
