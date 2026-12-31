import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {entryVersion, renameEntry} from '../server/rename-entry.ts';
import {renamedPath} from '../shared/project-entry.ts';
import {hash} from '../server/storage.ts';
import {document,saveDocument} from '../server/files.ts';

const status = (code:number) => (err:unknown) => (err as {statusCode:number}).statusCode === code;
async function workspace(t:import('node:test').TestContext) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(),'ep-rename-'));
  t.after(()=>fs.rm(base,{recursive:true,force:true}));
  const root = path.join(base,'papers','Demo');
  const abs = (file:string)=>path.join(root,file);
  await fs.mkdir(abs('manuscript/tex/plots'),{recursive:true});
  const updatedAt = '2026-01-01T00:00:00.000Z';
  const targets = ['tex/main.tex','text/main.tex'].map((main,i)=>({id:'t'+i,label:'Target '+i,main:'manuscript/'+main}));
  await fs.writeFile(abs('project.json'),JSON.stringify({id:'Demo',title:'Demo',stage:'writing',targets,updatedAt}));
  await fs.writeFile(abs(targets[0].main),'Source text\n');
  const version = async (from:string)=>(await entryVersion(root,from)).hash;
  const rename = async (from:string,to:string,expectedHash?:string,expectedUpdatedAt=updatedAt)=>
    renameEntry(base,'Demo',{from,to,expectedHash:expectedHash??await version(from),expectedUpdatedAt});
  return {root,abs,version,rename,updatedAt};
}

test('moving a folder updates only matching target paths and keeps files intact', async t=>{
  const {root,abs,rename,updatedAt}=await workspace(t);
  const first = await document(root,'manuscript/tex/main.tex');
  const marks = [{from:0,to:6,origin:'ai' as const}];
  await saveDocument(root,first.path,first.content,first.hash,undefined,marks,null);
  await saveDocument(root,'manuscript/tex/plots/labels.tex','Plot',null,undefined,[{from:0,to:4,origin:'mixed'}]);
  const from='manuscript/tex',to='manuscript/章节';
  const bytes=Buffer.from([137,80,78,71,0,255,1]);
  await fs.writeFile(abs(from+'/plots/image.png'),bytes);
  const result=await rename(from,to);
  assert.equal(result.type,'directory');
  assert.equal(result.unrecorded,0);
  assert.deepEqual((await document(root,to+'/main.tex')).provenance,marks);
  assert.equal((await document(root,to+'/plots/labels.tex')).provenance?.[0].origin,'mixed');
  assert.notEqual(result.project?.updatedAt,updatedAt);
  assert.deepEqual(result.project?.targets.map(t=>t.main),[to+'/main.tex','manuscript/text/main.tex']);
  assert.deepEqual(JSON.parse(await fs.readFile(abs('project.json'),'utf8')).targets,result.project?.targets);
  assert.equal(await fs.readFile(abs(to+'/main.tex'),'utf8'),'Source text\n');
  assert.deepEqual(await fs.readFile(abs(to+'/plots/image.png')),bytes);
  assert.equal(renamedPath('manuscript/text/main.tex',from,to),'manuscript/text/main.tex');
  await assert.rejects(fs.stat(abs(from)),{code:'ENOENT'});
});

test('binary and empty directory renames never overwrite siblings, including hard links', async t=>{
  const {abs,version,rename}=await workspace(t);
  const dir='manuscript/tex/plots',from=dir+'/plot.png',to=dir+'/Plot.png';
  await rename(dir,dir+'2');
  await rename(dir+'2',dir);
  const image=Buffer.from([137,80,78,71,0,255,1]);
  await fs.writeFile(abs(from),image);
  assert.equal(await version(from),hash(image));
  await rename(from,to);
  assert.ok((await fs.readdir(abs(dir))).includes('Plot.png'));
  await fs.link(abs(to),abs(dir+'/copy.png'));
  await assert.rejects(rename(to,dir+'/copy.png'),status(409));
  await assert.rejects(rename(to,'manuscript/tex/main.tex'),status(400));
  await fs.mkdir(abs('manuscript/tex/other.tex'));
  await assert.rejects(rename('manuscript/tex/main.tex','manuscript/tex/other.tex'),status(409));
  assert.deepEqual(await fs.readFile(abs(to)),image);
});

test('external changes invalidate an open rename without touching project settings or sources',async t=>{
  const {abs,version,rename}=await workspace(t);
  const dir='manuscript/tex',file=dir+'/main.tex';
  const fileHash=await version(file),dirHash=await version(dir),config=await fs.readFile(abs('project.json'));
  await fs.writeFile(abs(file),'An external change');
  await assert.rejects(rename(file,dir+'/paper.tex',fileHash),status(409));
  await assert.rejects(rename(dir,dir+'2',dirHash),status(409));
  await assert.rejects(rename(file,dir+'/paper.tex',undefined,'older'),status(409));
  await assert.rejects(rename(file,dir+'/paper.pdf'),status(400));
  assert.equal(await fs.readFile(abs(file),'utf8'),'An external change');
  assert.deepEqual(await fs.readFile(abs('project.json')),config);
});

test('managed roots and files, hidden paths, symlinks and unsafe destinations are rejected',async t=>{
  const {abs,version,rename}=await workspace(t);
  for(const path of ['notes','manuscript','project.json','reviews/r/round.json','reviews/r/response','reviews/r/response/responses.tex','submissions/a','build/temp','notes/research-basis.md','manuscript/.git']) {
    await assert.rejects(version(path),status(403));
  }
  const from='manuscript/tex';
  for (const to of ['manuscript/../outside','manuscript/CON','manuscript/tex/sub','manuscript/xx.']) {
    await assert.rejects(rename(from,to),status(400));
  }
  await fs.symlink(abs('manuscript'),abs(from+'/plots/link'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(version(from),status(403));
  await assert.rejects(version(from+'/plots/link'),status(403));
});
