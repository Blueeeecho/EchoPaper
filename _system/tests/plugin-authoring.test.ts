import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { prepareWorkspace } from '../scripts/workspace-layout.mjs';
import { createApp } from '../server/index.ts';
import { paperDirectory, paperIds } from '../server/layout.ts';
import { invokeTool } from '../server/plugin/operations.ts';
import { resolveBinding, type Binding } from '../server/plugin/profile.ts';
import { listTools } from '../server/plugin/tools.ts';

const read = {allowWrite:false,allowBuild:false,authoring:true};
const main = 'manuscript/article.tex';
const pixel='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT3sAAAAASUVORK5CYII=';
const pixelHash=createHash('sha256').update(Buffer.from(pixel,'base64')).digest('hex');
const shared = fileURLToPath(new URL('../../shared/', import.meta.url));
const cli = fileURLToPath(new URL('../scripts/echopaper.mjs', import.meta.url));
const call = (binding:Binding, name:string, args:object={}) => invokeTool(binding,name,args) as Promise<any>;

async function temporary(t:TestContext, portable=false, close?:()=>Promise<void>) {
  const workspace=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'EchoPaper Author ')));
  t.after(async()=>{
    try { await close?.(); } finally { await fs.rm(workspace,{recursive:true,force:true}); }
  });
  if (portable) await prepareWorkspace(workspace,{create:true,seedDirectory:shared});
  else await fs.mkdir(path.join(workspace,'papers'));
  return workspace;
}

async function addPaper(workspace:string,id:string,title:string,extra:Record<string,unknown>={}) {
  const root=path.join(workspace,'papers',id);
  await fs.mkdir(path.join(root,'manuscript'),{recursive:true});
  await fs.writeFile(path.join(root,main),'Saved draft.\n');
  await fs.writeFile(path.join(root,'project.json'),JSON.stringify({id,title,stage:'writing',targets:[{id:'main',main}],...extra}));
  return root;
}

test('writing lookup uses exact IDs, normalized names and explicit associations without changing files',async t=>{
  const workspace=await temporary(t);
  const root=await addPaper(workspace,'one','A Paper');
  await addPaper(workspace,'two','A  Paper');
  await addPaper(workspace,'old','Old',{archived:true});
  await fs.mkdir(path.join(workspace,'workspace'));
  const link=(id:string,title:string,paperIds:string[])=>({id,title,paperIds});
  await fs.writeFile(path.join(workspace,'workspace','catalog.json'),JSON.stringify({version:1,resources:[],roots:[],topics:[
    link('current','一个课题',['one','old']),link('ambiguous','Shared',['one','two']),
    link('unused','New topic',[]),link('collision','two',['one']),
  ]}));
  const binding=await resolveBinding({workspace,...read});
  const resolve=(args:object)=>call(binding,'paper_resolve',args);
  for (const query of ['Ａ Paper','Shared','two'])
    assert.deepEqual((await resolve({query})).choices.map((c:any)=>c.projectId).sort(),['one','two']);
  assert.equal((await resolve({query:'Paper'})).state,'not_found');
  assert.equal((await resolve({query:'old'})).state,'not_found');
  assert.equal((await resolve({query:'New topic'})).state,'empty_topic');
  assert.equal((await resolve({projectId:'two',topicId:'current'})).state,'not_found');
  assert.equal((await resolve({projectId:'two'})).projectId,'two');
  assert.equal((await resolve({})).state,'needs_selector');
  const resolved=await resolve({query:'一个课题'});
  assert.equal(resolved.state,'ready');
  assert.equal(resolved.target.main,main);
  assert.match(resolved.workspaceKey,/^[a-f0-9]{32}$/);
  assert.equal(resolved.workspaceKey,(await call(binding,'paper_context',{projectId:'one'})).workspaceKey);
  assert.equal(resolved.projectId,'one');
  assert.equal(resolved.researchBasis.state,'missing');
  assert.equal(resolved.permissions.allowWrite,false);
  assert.ok(!JSON.stringify(resolved).includes(workspace));
  assert.deepEqual((await fs.readdir(root)).sort(),['manuscript','project.json']);
  const single=await resolveBinding({...binding,project:'one'});
  assert.equal((await call(single,'paper_resolve')).projectId,'one');
  assert.equal((await call(single,'paper_resolve',{query:'Shared'})).projectId,'one');
  await assert.rejects(call(single,'paper_resolve',{projectId:'two'}),{statusCode:403});
  await assert.rejects(resolve({projectId:'one',query:'another'}),{statusCode:400});
});

test('exact selectors do not scan unrelated topics or silently resolve a lone manuscript',async t=>{
  const workspace=await temporary(t);
  await addPaper(workspace,'only','One Paper');
  await fs.mkdir(path.join(workspace,'workspace'));
  const topics=Array.from({length:110},(_,i)=>({id:'t'+i,title:'Topic '+i,paperIds:i===109?['only']:[]}));
  await fs.writeFile(path.join(workspace,'workspace','catalog.json'),JSON.stringify({version:1,resources:[],roots:[],topics}));
  const lookup=await resolveBinding({workspace,...read});
  assert.equal((await call(lookup,'paper_resolve')).state,'needs_selector');
  await assert.rejects(call(lookup,'paper_resolve',{query:'Topic 109'}),{statusCode:409});
  for (const args of [{topicId:'t109'},{projectId:'only'}])
    assert.equal((await call(lookup,'paper_resolve',args)).projectId,'only');
});

test('resolver refuses to guess ambiguous, unavailable and review targets',async t=>{
  const workspace=await temporary(t);
  const root=await addPaper(workspace,'one','Old title',{targets:[
    {id:'review',main:'reviews/round-01/response/letter.tex'},
    {id:'one',main},{id:'two',main:'manuscript/missing.tex'},
  ]});
  await fs.writeFile(path.join(root,main),'\\title{Updated Paper}\n');
  const b=await resolveBinding({workspace,...read});
  for (const query of ['Old title','Updated Paper'])
    assert.equal((await call(b,'paper_resolve',{query})).state,'ambiguous_target');
  for (const targetId of ['review','two','nonexistent'])
    assert.equal((await call(b,'paper_resolve',{projectId:'one',targetId})).state,'unavailable_target');
  assert.equal((await call(b,'paper_resolve',{projectId:'one',targetId:'one'})).target.main,main);
});

test('read, authoring, single-paper writes, creation and builds are independent and survive CLI config',async t=>{
  const workspace=await temporary(t);
  const root=await addPaper(workspace,'draft','Draft');
  const def=await resolveBinding({workspace,...read,authoring:false});
  assert.equal(listTools(def).length,6);
  for (const name of ['paper_resolve','writing_sources','writing_check','paper_create'])
    await assert.rejects(call(def,name),{statusCode:403});
  const writer=await resolveBinding({workspace:root,...read,allowWrite:true});
  await assert.rejects(resolveBinding({workspace,...read,allowWrite:true}),{statusCode:400});
  await assert.rejects(resolveBinding({workspace,...read,allowBuild:true}),{statusCode:400});
  assert.equal(listTools(writer).some(t=>t.name==='paper_create'||t.name==='build_start'),false);
  await assert.rejects(resolveBinding({...writer,allowCreate:true}),{statusCode:400});
  await assert.rejects(resolveBinding({...def,allowCreate:true}),{statusCode:400});
  const required=(name:string)=>(listTools({...writer,allowBuild:true}).find(t=>t.name===name)?.inputSchema as {required:string[]}).required;
  assert.ok(required('change_preview').includes('expectedManifestHash'));
  assert.ok(required('build_start').includes('expectedTargetMain'));
  const create=await resolveBinding({workspace,...read,allowCreate:true});
  assert.deepEqual(listTools(create).filter(t=>!t.annotations.readOnlyHint).map(t=>t.name),['paper_create']);
  for (const args of [
    {projectId:'one',title:'Draft'}, {projectId:'con',title:'Name',topicId:'x'},
    {projectId:'one',title:'Draft',topicId:'a',newTopic:'Another'},
    {projectId:'one',title:'Draft',topicId:'x',importPath:'archive'},
  ]) await assert.rejects(call(create,'paper_create',args),{statusCode:400});
  await assert.rejects(call(create,'paper_create',{projectId:'one',title:'Draft',newTopic:'New'}),{statusCode:503});
  assert.deepEqual(await paperIds(workspace),['draft']);
  function run(...args:string[]) {
    const p=spawnSync(process.execPath,[cli,'plugin',...args],{encoding:'utf8',cwd:workspace,timeout:20000,
      env:{...process.env,ECHOPAPER_CONFIG_DIR:path.join(workspace,'config')}});
    assert.ifError(p.error);
    return JSON.parse(p.stdout||p.stderr.trim().split('\n').at(-1)!);
  }
  assert.equal(run('resolve','draft','--workspace',workspace,'--authoring').target.main,main);
  assert.equal(run('bind','--workspace',workspace,'--authoring','--profile','lookup').binding.authoring,true);
  assert.equal(run('doctor','--profile','lookup').permissions.allowCreate,false);
  assert.equal(run('doctor','--profile','lookup','--allow-create').status,400);
  const input=path.join(workspace,'figure.png');
  await fs.writeFile(input,Buffer.from(pixel,'base64'));
  const version=(await call(writer,'paper_context')).manifestHash;
  const figure=['figure','add',input,'--expected-manifest-hash',version,'--workspace',workspace,'--project','draft','--authoring'];
  assert.equal(run(...figure).status,403);
  assert.equal(run(...figure,'--allow-write').afterHash,pixelHash);
  assert.equal(run(...figure,'--allow-write').status,409);
  assert.deepEqual(await fs.readFile(path.join(root,'manuscript/tab_and_fig/figure.png')),Buffer.from(pixel,'base64'));
  const config=run('config','--workspace',workspace,'--authoring','--allow-create');
  assert.deepEqual(config.mcpServers.echopaper.args.slice(-4),['--workspace',workspace,'--authoring','--allow-create']);
});

for (const portable of [false,true]) {
  test('plugin creates, links and safely edits a single live paper in '+(portable?'portable':'legacy')+' layout',async t=>{
    let app: Awaited<ReturnType<typeof createApp>> | undefined;
    const workspace=await temporary(t,portable,async()=>{await app?.close();});
    if (!portable) await fs.cp(path.join(shared,'templates'),path.join(workspace,'shared/templates'),{recursive:true});
    app=await createApp({workspaceRoot:workspace,externalHarness:true,pluginOwner:true,watch:false});
    await app.listen({host:'127.0.0.1',port:0});
    const lookup=await resolveBinding({workspace,...read});
    const create=await resolveBinding({...lookup,allowCreate:true});
    const args={projectId:'draft',title:'Test Article',newTopic:'Example Study'};
    await assert.rejects(call(lookup,'paper_create',args),{statusCode:403});
    const created=await call(create,'paper_create',args);
    assert.equal(created.state,'created');
    const {topicId}=created;
    assert.ok(topicId);
    const root=await paperDirectory(workspace,'draft');
    assert.equal(path.basename(path.dirname(root)),portable?'写作':'papers');
    assert.ok((await fs.stat(path.join(root,'manuscript/tab_and_fig'))).isDirectory());
    const context=await call(lookup,'paper_resolve',{query:'Example study'});
    assert.equal(context.state,'ready');
    assert.equal(context.projectId,'draft');
    assert.equal(context.target.main,'manuscript/main.tex');
    assert.equal(context.researchBasis.state,'template');
    assert.equal((await call(lookup,'writing_sources',{projectId:'draft'})).items[0].id,topicId);
    const scoped=portable ? await resolveBinding({...create,topic:topicId}) : create;
    const next={projectId:'second',title:'Next study',topicId};
    if (portable) {
      await assert.rejects(call(scoped,'paper_create',{...next,topicId:'wrong'}),{statusCode:403});
      await assert.rejects(call(scoped,'paper_create',args),{statusCode:400});
    }
    await assert.rejects(call(scoped,'paper_create',{...next,title:' TEST  article '}),{statusCode:409});
    await assert.rejects(call(create,'paper_create',{...args,projectId:'another'}),{statusCode:409});
    await assert.rejects(call(create,'paper_create',{...next,projectId:'DRAFT'}),{statusCode:409});
    const second=await call(scoped,'paper_create',portable?{...next,topicId:undefined}:next);
    assert.equal(second.topicId,topicId);
    assert.deepEqual((await paperIds(workspace)).sort(),['draft','second']);
    assert.equal((await call(lookup,'paper_resolve',{topicId})).state,'ambiguous');
    const writer=await resolveBinding({...lookup,project:'draft',allowWrite:true});
    const projectId='draft', file='manuscript/tex/0_Abstract.tex';
    const upload={projectId,filename:'case.png',expectedHash:null,expectedManifestHash:context.manifestHash,contentBase64:pixel,contentHash:pixelHash};
    await assert.rejects(call(lookup,'figure_add',upload),{statusCode:403});
    await assert.rejects(call({...writer,authoring:false},'figure_add',upload),{statusCode:403});
    await assert.rejects(call(writer,'figure_add',{...upload,projectId:'second'}),{statusCode:403});
    for (const extra of [{filename:'../case.png'},{filename:'case.tex'},{filename:'case.jpg'},{filename:'aux.png'},
      {expectedHash:pixelHash},{contentHash:'0'.repeat(64)},{contentBase64:pixel+'=='}])
      await assert.rejects(call(writer,'figure_add',{...upload,...extra}),{statusCode:400});
    await assert.rejects(call(writer,'figure_add',{...upload,expectedManifestHash:'0'.repeat(64)}),{statusCode:409});
    const asset=await call(writer,'figure_add',upload);
    assert.equal(asset.path,'manuscript/tab_and_fig/case.png');
    assert.equal(asset.afterHash,pixelHash);
    await assert.rejects(call(writer,'figure_add',upload),{statusCode:409});
    assert.deepEqual(await fs.readFile(path.join(root,asset.path)),Buffer.from(pixel,'base64'));
    const current=await call(writer,'paper_read',{projectId,path:file});
    const change={projectId,path:file,expectedHash:current.hash,expectedManifestHash:context.manifestHash,content:'A saved draft.\n'};
    await assert.rejects(call(lookup,'change_preview',change),{statusCode:403});
    await assert.rejects(call(writer,'change_preview',{...change,projectId:'second'}),{statusCode:403});
    await assert.rejects(call(writer,'change_preview',{...change,expectedManifestHash:undefined}),{statusCode:400});
    const proposal=await call(writer,'change_preview',change);
    const confirm={projectId,changeId:proposal.changeId,confirmHash:proposal.confirmHash};
    assert.equal((await call(writer,'change_apply',confirm)).status,'applied');
    assert.equal((await call(lookup,'paper_read',{projectId,path:file,expectedHash:proposal.afterHash})).content,change.content);
    assert.equal((await call(lookup,'paper_read',{projectId:'second',path:file})).hash,current.hash);
    assert.equal((await call(lookup,'writing_check',{projectId,targetId:'main'})).targetId,'main');
    const another={...change,content:'Hold this draft.\n',expectedHash:proposal.afterHash};
    const pending=await call(writer,'change_preview',another);
    const config=path.join(root,'project.json');
    const original=JSON.parse(await fs.readFile(config,'utf8'));
    const alternate='manuscript/alternative.tex';
    await fs.writeFile(path.join(root,alternate),'Alternate synthetic entry.\n');
    const beforeSwitch=await call(lookup,'paper_resolve',{projectId});
    await fs.writeFile(config,JSON.stringify({...original,targets:[{id:'main',main:alternate}]}));
    await assert.rejects(call(writer,'change_apply',{projectId,changeId:pending.changeId,confirmHash:pending.confirmHash}),{statusCode:409});
    await assert.rejects(call(writer,'change_preview',another),{statusCode:409});
    assert.equal(await fs.readFile(path.join(root,file),'utf8'),change.content);
    // The file set is unchanged, so the original source hash alone cannot pin the entry.
    const afterSwitch=await call(lookup,'paper_resolve',{projectId});
    assert.equal(afterSwitch.target.sourceHash,beforeSwitch.target.sourceHash);
    const builder=await resolveBinding({...lookup,project:projectId,allowBuild:true});
    const build={projectId,targetId:'main',expectedSourceHash:beforeSwitch.target.sourceHash};
    await assert.rejects(call(builder,'build_start',build),{statusCode:400});
    await assert.rejects(call(builder,'build_start',{...build,expectedTargetMain:beforeSwitch.target.main}),{statusCode:409});
  });
}
