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
import { paperContext } from '../server/plugin/read.ts';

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
