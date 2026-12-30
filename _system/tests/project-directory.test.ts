import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {prepareWorkspace} from '../scripts/workspace-layout.mjs';
import {history} from '../server/history.ts';
import {ensureTopicDirectory,snapshotPaperDirectories} from '../server/layout.ts';
import {listProjects} from '../server/projects.ts';
import {HttpError} from '../server/security.ts';

async function writePaper(parent:string,id:string){
 const directory=path.join(parent,id);
 const updatedAt='2026-01-01T00:00:00Z';
 await fsp.mkdir(path.join(directory,'manuscript'),{recursive:true});
 await fsp.writeFile(path.join(directory,'manuscript','main.tex'),'Example manuscript.\n');
 await fsp.writeFile(path.join(directory,'project.json'),JSON.stringify({
  id,title:id,stage:'writing',updatedAt,createdAt:updatedAt,tags:[],deadline:null,
  autoCompile:false,targets:[{id:'main',label:'主稿',main:'manuscript/main.tex'}],
 }));
 return directory;
}

test('portable directory reads the workspace once while preserving validation and initial history',async t=>{
 const root=await fsp.mkdtemp(path.join(await fsp.realpath(os.tmpdir()),'ep-paper-directory-'));
 t.after(()=>fsp.rm(root,{recursive:true,force:true}));
 await prepareWorkspace(root,{create:true});
 const topicA=await ensureTopicDirectory(root,'topic-a','第一课题');
 const topicB=await ensureTopicDirectory(root,'topic-b','第二课题');
 const alpha=await writePaper(path.join(topicA,'写作'),'Alpha');
 const beta=await writePaper(path.join(topicB,'写作'),'Beta');
 const original=fs.readdirSync;
 let workspaceScans=0;
 const spy=t.mock.method(fs,'readdirSync',function(...args:unknown[]){
  if(args[0]===root)workspaceScans++;
  return Reflect.apply(original,fs,args);
 });
 try{
  const papers=await listProjects(root);
  assert.deepEqual(papers.map(paper=>paper.id).sort(),['Alpha','Beta']);
  assert.equal(workspaceScans,1);
 }finally{spy.mock.restore();}
 assert.equal((await history(alpha))[0]?.message,'接入工作台：原始版本');
 const snapshot=await snapshotPaperDirectories(root);
 const moved=path.join(topicB,'已移出论文');
 await fsp.rename(beta,moved);
 await fsp.symlink(moved,beta,'dir');
 await assert.rejects(snapshot.open('Beta'),error=>error instanceof HttpError&&error.statusCode===403);
 await assert.rejects(snapshot.open('Unknown'),error=>error instanceof HttpError&&error.statusCode===404);
 await writePaper(path.join(topicB,'写作'),'Alpha');
 await assert.rejects(listProjects(root),error=>error instanceof HttpError&&error.statusCode===409);
});

test('default directory still lists only registered papers and initializes their original versions',async t=>{
 const root=await fsp.mkdtemp(path.join(await fsp.realpath(os.tmpdir()),'ep-legacy-paper-directory-'));
 t.after(()=>fsp.rm(root,{recursive:true,force:true}));
 const project=await writePaper(path.join(root,'papers'),'Alpha');
 await fsp.mkdir(path.join(root,'papers','Unregistered'));
 const papers=await listProjects(root);
 assert.deepEqual(papers.map(paper=>paper.id),['Alpha']);
 assert.equal((await history(project))[0]?.message,'接入工作台：原始版本');
});
