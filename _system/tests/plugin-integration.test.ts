import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { workspaceMaintenance } from '../server/maintenance.ts';
import { invokeTool } from '../server/plugin/operations.ts';
import { resolveBinding } from '../server/plugin/profile.ts';
import { listTools } from '../server/plugin/tools.ts';
import { listPapers, paperContext, readPaper } from '../server/plugin/read.ts';

const projectId='sample', file='manuscript/main.tex';
const entry=fileURLToPath(new URL('../scripts/echopaper.mjs', import.meta.url));
async function fixture(t:TestContext) {
  const workspace=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'EchoPaper plugin ')));
  t.after(()=>fs.rm(workspace,{recursive:true,force:true}));
  const root=path.join(workspace,'papers',projectId);
  await fs.mkdir(path.join(root,'manuscript'),{recursive:true});
  await fs.writeFile(path.join(root,'project.json'),JSON.stringify({
    id:projectId,title:'Fixture',targets:[{id:'main',main:file}],stage:'writing',
  }));
  await fs.writeFile(path.join(root,file),'A synthetic manuscript.\n');
  const binding=await resolveBinding({workspace:root,allowBuild:false,allowWrite:false});
  function cli(args:string[],input?:object) {
    const result=spawnSync(process.execPath,[entry,'plugin',...args],{
      cwd:workspace,encoding:'utf8',timeout:15000,input:JSON.stringify(input),
      env:{...process.env,ECHOPAPER_CONFIG_DIR:path.join(workspace,'config')},
    });
    assert.ifError(result.error);
    return {code:result.status,output:JSON.parse(result.stdout||result.stderr.trim().split('\n').at(-1)!)};
  }
  return {root,workspace,binding,cli};
}

test('source CLI binds a single paper, rejects stale rebinds and emits a reusable MCP configuration',async t=>{
  const {root,workspace,cli}=await fixture(t);
  assert.equal(cli(['projects']).output.status,404);
  const first=cli(['bind','--workspace',root]);
  assert.equal(first.code,0);
  assert.deepEqual(first.output.binding,{workspace,project:projectId,allowWrite:false,allowBuild:false});
  assert.equal(cli(['profile']).output.hash,first.output.hash);
  const server=cli(['config']).output.mcpServers.echopaper;
  assert.deepEqual(server.args,[entry,'plugin','mcp','--profile','default']);
  assert.equal(cli(['call','paper_context','--input','-'],{}).output.projectId,projectId);
  assert.equal(cli(['project','other']).output.status,403);
  assert.equal(cli(['projects','--allow-write']).code,2);
  assert.equal(cli(['bind','--workspace',root,'--allow-write']).output.status,409);
  const edited=cli(['bind','--workspace',root,'--allow-write','--expected-hash',first.output.hash]);
  assert.equal(edited.output.binding.allowWrite,true);
  assert.equal(cli(['bind','--workspace',root,'--expected-hash',first.output.hash]).output.status,409);
  assert.deepEqual(await fs.readdir(root),['manuscript','project.json']);
});

test('paper_context intersects binding permissions with paper and path restrictions', async t => {
  const { root, workspace, binding } = await fixture(t);
  await fs.writeFile(path.join(root, 'manuscript', 'template.sty'), 'fixture');
  await fs.writeFile(path.join(root, 'manuscript', '00_core.tex'), '% EchoPaper: private outline\nprivate');
  const manifest = path.join(root, 'project.json');
  const project = JSON.parse(await fs.readFile(manifest, 'utf8'));
  project.targets.push({ id: 'internal', main: 'manuscript/00_core.tex' });
  for (const archived of [false, true]) {
    await fs.writeFile(manifest, JSON.stringify({ ...project, archived }));
    for (const allowWrite of [false, true]) for (const allowBuild of [false, true]) {
      const scoped = { ...binding, allowWrite, allowBuild };
      const expected = { allowWrite: allowWrite && !archived, allowBuild: allowBuild && !archived };
      const context = await invokeTool(scoped, 'paper_context', {}) as Awaited<ReturnType<typeof paperContext>>;
      const list = await invokeTool({ ...scoped, project: undefined }, 'paper_context', {}) as Awaited<ReturnType<typeof listPapers>>;
      assert.deepEqual(context.permissions, expected);
      assert.deepEqual(list.papers[0].permissions, expected);
      assert.equal(context.files.find(item => item.path === file)?.writable, expected.allowWrite);
      assert.equal(context.files.find(item => item.path.endsWith('.sty'))?.writable, false);
      assert.equal(context.targets.find(target => target.id === 'internal')?.sourceState, 'unavailable');
      assert.ok(!JSON.stringify([context, list]).includes('00_core.tex'));
      assert.ok(!JSON.stringify([context, list]).includes(JSON.stringify(workspace).slice(1, -1)));
    }
  }
});

test('paper_read distinguishes complete files from complete ranges and rejoins long lines at Unicode boundaries', async t => {
  const { root, binding } = await fixture(t);
  const read = async (args: object) => await invokeTool(binding, 'paper_read', args) as Awaited<ReturnType<typeof readPaper>>;
  const request = { projectId, path: file };
  const short = await read(request);
  assert.equal(short.complete, true);
  assert.equal(short.next, undefined);
  const range = await read({ ...request, endLine: 1 });
  assert.equal(range.truncated, false);
  assert.equal(range.complete, false);
  assert.equal(range.next, undefined);

  const longLine = 'a'.repeat(23999) + '🌏'.repeat(13000) + '结束';
  const source = longLine + '\r\n' + '行\n'.repeat(401) + 'last\n';
  await fs.writeFile(path.join(root, file), source);
  let page = await read(request);
  assert.equal(page.lineClipped, true);
  assert.equal(page.content.length, 23999);
  assert.equal(page.next?.startColumn, 24000);
  const version = page.hash;
  let assembled = '';
  let count = 0;
  while (true) {
    assert.ok(++count < 10);
    assert.equal(page.complete, false);
    assert.equal(page.hash, version);
    assert.equal(page.truncated, Boolean(page.next));
    assert.ok(page.content.length <= 24000);
    assert.ok(page.endLine - page.startLine < 400);
    assert.equal(Buffer.from(page.content).toString('utf8'), page.content);
    assembled += page.content;
    if (!page.next) break;
    assert.equal(page.next.expectedHash, version);
    if (!page.lineClipped) assembled += '\n';
    page = await read(page.next);
  }
  assert.equal(assembled, source);
  await assert.rejects(read({ ...request, startColumn: 24001 }), { statusCode: 400 });
  await assert.rejects(read({ ...request, startColumn: source.length + 1 }), { statusCode: 416 });
});

test('CLI can finish a clipped range and rejects changed files before serving a continuation', async t => {
  const { root, cli } = await fixture(t);
  const filename = path.join(root, file);
  await fs.writeFile(filename, 'start\n' + 'x'.repeat(24001) + '\nend');
  const first = cli(['call', 'paper_read', '--workspace', root, '--input', '-'], {
    projectId, path: file, startLine: 2, endLine: 2,
  }).output;
  assert.equal(first.next.startLine, 2);
  assert.equal(first.next.endLine, 2);
  const args = ['call', 'paper_read', '--workspace', root, '--input', '-'];
  const tail = cli(args, first.next).output;
  assert.equal(tail.content, 'x');
  assert.equal(tail.complete, false);
  assert.equal(tail.truncated, false);
  assert.equal(tail.next, undefined);
  await fs.appendFile(filename, 'new version');
  assert.equal(cli(args, first.next).output.status, 409);
});

test('least privilege, scope fields, active legacy owner and backup conflicts fail closed',async t=>{
  const {workspace,binding,root}=await fixture(t);
  const writer={...binding,allowWrite:true};
  const req={projectId,path:'notes/new.md',content:'Review',expectedHash:null};
  assert.equal(listTools(binding).length,6);
  assert.equal(listTools(writer).length,10);
  assert.equal(listTools({...binding,allowBuild:true}).length,7);
  await assert.rejects(invokeTool(binding,'change_preview',req),{statusCode:403});
  await assert.rejects(invokeTool(writer,'build_start',{}),{statusCode:403});
  await assert.rejects(invokeTool(binding,'paper_context',{workspace}),{statusCode:400});
  await assert.rejects(invokeTool(writer,'change_preview',{...req,projectId:'foreign'}),{statusCode:403});
  await assert.rejects(invokeTool(binding,'__proto__',{}),{statusCode:400});
  assert.deepEqual(await fs.readdir(workspace),['papers']);
  const runtime=path.join(workspace,'_system/runtime');
  await fs.mkdir(runtime,{recursive:true});
  const instance=path.join(runtime,'instance.json');
  await fs.writeFile(instance,JSON.stringify({pid:process.pid,port:4173}));
  await assert.rejects(invokeTool(writer,'change_preview',req),{statusCode:409});
  await fs.unlink(instance);
  const state=workspaceMaintenance(workspace);
  await state.withMaintenance(async()=>{
    await assert.rejects(invokeTool(writer,'change_preview',req),{statusCode:503});
  });
  await state.withOperation(async()=>{
    await assert.rejects(state.withMaintenance(async()=>{}),{statusCode:409});
  });
  assert.deepEqual(await fs.readdir(root),['manuscript','project.json']);
});

test('builds require the inspected hash, use offline Tectonic, reuse a job and detect later changes',
  {skip:process.platform==='win32'},async t=>{
  const {root,workspace,binding}=await fixture(t);
  const compiler=path.join(workspace,'test-compiler');
  const previous=process.env.TECTONIC_PATH;
  t.after(()=>{if(previous===undefined)delete process.env.TECTONIC_PATH;else process.env.TECTONIC_PATH=previous;});
  await fs.writeFile(compiler,[
    '#!/usr/bin/env node',
    'const args=process.argv.slice(2);',
    'if(args.includes("--version"))process.exit(0);',
    'if(!args.includes("--only-cached")||!args.includes("--untrusted"))process.exit(2);',
    'require("node:fs").writeFileSync(require("node:path").join(args[args.indexOf("--outdir")+1],"main.pdf"),"%PDF-test");',
  ].join('\n'),{mode:0o700});
  process.env.TECTONIC_PATH=compiler;
  const builder={...binding,allowBuild:true};
  const ctx=await paperContext(workspace,projectId);
  const request={projectId,targetId:'main',expectedSourceHash:ctx.targets[0].sourceHash,requestId:'build-once'};
  await assert.rejects(invokeTool(builder,'build_start',{...request,expectedSourceHash:'0'.repeat(64)}),{statusCode:409});
  await assert.rejects(fs.stat(path.join(root,'build')),{code:'ENOENT'});
  const job=await invokeTool(builder,'build_start',request) as {status:string;buildId:string;stale:boolean};
  assert.equal(job.status,'succeeded');
  assert.equal(job.stale,false);
  const replay=await invokeTool(builder,'build_start',request) as typeof job;
  assert.equal(replay.buildId,job.buildId);
  assert.deepEqual(await fs.readdir(path.join(root,'build')),[job.buildId]);
  await fs.appendFile(path.join(root,file),'Changed externally.\n');
  const status=await invokeTool(binding,'build_status',{projectId,buildId:job.buildId}) as typeof job;
  assert.equal(status.stale,true);
  await assert.rejects(invokeTool(builder,'build_start',request),{statusCode:409});
});
