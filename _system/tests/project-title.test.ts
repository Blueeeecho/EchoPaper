import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {extractManuscriptTitle} from '../server/manuscript-title.ts';
import {getProject, patchProject, appendTarget} from '../server/projects.ts';
import {projectDisplayTitle} from '../shared/types.ts';

test('use the long title, excluding comments, running heads, typesetting and author notes', () => {
  const source = String.raw`% \title{Obsolete}
    \begin{verbatim}\title{Example}\end{verbatim}
    \icmltitlerunning{Short title}
    \icmltitle{A \textbf{Strong \emph{Result}}:\\[2pt]
       Questions \& Answers\thanks{Funding \textit{note}}}`;
  assert.equal(extractManuscriptTitle(source), 'A Strong Result: Questions & Answers');
  assert.equal(extractManuscriptTitle(String.raw`\title[Short]{Full % comment
     title at 90\%}`), 'Full title at 90%');
  for (const title of ['文章标题', 'Untitled Manuscript', '\\customTitle{}', '']) {
    assert.equal(extractManuscriptTitle('\\title{'+title+'}'), undefined);
  }
  assert.equal(extractManuscriptTitle('\\title{Partial'), undefined);
});

async function fixture(t:import('node:test').TestContext) {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'ep-title-'));
  t.after(()=>fs.rm(workspace,{recursive:true,force:true}));
  const root = path.join(workspace,'papers','Alpha');
  const config = path.join(root,'project.json'), main = path.join(root,'manuscript','draft.tex');
  await fs.mkdir(path.dirname(main),{recursive:true});
  await fs.writeFile(path.join(root,'manuscript','extra.tex'),'\\title{Supplement}');
  await fs.writeFile(main,'\\title{Actual title}');
  await fs.writeFile(config,JSON.stringify({schemaVersion:1,id:'Alpha',title:'Working name',stage:'writing',
    updatedAt:'2026-01-01T00:00:00.000Z', venue:'', deadline:'', targets:[
      {id:'review',label:'Review',main:'reviews/R1/response/main.tex'},
      {id:'extra',label:'Supplement',main:'manuscript/extra.tex'},
      {id:'main',label:'Paper',main:'manuscript/draft.tex'},
    ]}));
  return {workspace,root,main,config,read:()=>getProject(workspace,'Alpha')};
}

test('default follows saved source, renaming is reversible and never changes the manuscript',async t=>{
  const {workspace,main,config,read} = await fixture(t);
  const before = await fs.readFile(config,'utf8');
  const project = await read();
  assert.equal(projectDisplayTitle(project),'Actual title');
  assert.equal(project.title,'Working name');
  assert.equal(await fs.readFile(config,'utf8'),before);
  await fs.writeFile(main,'\\title{Revised title}');
  assert.equal(projectDisplayTitle(await read()),'Revised title');
  const renamed = await patchProject(workspace,'Alpha',{title:'  Short name  ',expectedUpdatedAt:project.updatedAt});
  assert.equal(renamed.titleMode,'custom');
  await fs.writeFile(main,'\\title{Final title}');
  assert.equal(projectDisplayTitle(await read()),'Short name');
  await assert.rejects(patchProject(workspace,'Alpha',{title:'Stale',expectedUpdatedAt:project.updatedAt}),{statusCode:409});
  assert.equal(projectDisplayTitle(await read()),'Short name');
  const automatic = await patchProject(workspace,'Alpha',{titleMode:'auto',expectedUpdatedAt:renamed.updatedAt});
  assert.equal(projectDisplayTitle(automatic),'Final title');
  assert.equal(await fs.readFile(main,'utf8'),'\\title{Final title}');
  await appendTarget(workspace,'Alpha',{id:'third',label:'Another target',main:'manuscript/other.tex'});
  const saved = JSON.parse(await fs.readFile(config,'utf8'));
  assert.equal(saved.title,'Short name');
  assert.equal(saved.manuscriptTitle,undefined);
  assert.equal(projectDisplayTitle(await read()),'Final title');
});

test('missing or unsafe main source falls back to the saved project name',async t=>{
  const {workspace,root,main,read} = await fixture(t);
  await fs.unlink(main);
  assert.equal(projectDisplayTitle(await read()),'Working name');
  await fs.symlink(path.join(root,'manuscript','extra.tex'),main);
  assert.equal(projectDisplayTitle(await read()),'Working name');
  const {updatedAt}=await read();
  await assert.rejects(patchProject(workspace,'Alpha',{title:' ',expectedUpdatedAt:updatedAt}),{statusCode:400});
  await assert.rejects(patchProject(workspace,'Alpha',{titleMode:'unknown' as 'auto',expectedUpdatedAt:updatedAt}),{statusCode:400});
});
