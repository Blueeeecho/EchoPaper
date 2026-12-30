import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, {type TestContext} from 'node:test';
import {createProject} from '../server/projects.ts';

const sections = [
  '0_Abstract',
  '1_Introduction',
  '2_Related_work',
  '4_Method',
  '5_Experiments',
  '6_Conclusions',
];
const optionalSections = ['3_Problem_Formulation', '7_Limitation', 'X_Appendix'];

function withoutComments(source: string) {
  return source.replace(/(?<!\\)%[^\r\n]*/g, '').trim();
}

async function templateWorkspace(t: TestContext, template: string) {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'echopaper-numbered-'));
  t.after(() => fs.rm(workspace, {recursive: true, force: true}));
  const source = new URL(`../../shared/templates/${template}/`, import.meta.url);
  await fs.cp(source, path.join(workspace, 'shared', 'templates', template), {recursive: true});
  return workspace;
}

for (const [template, placeholder] of [['english', 'Untitled Manuscript'], ['chinese', '文章标题']]) {
  test(`create a numbered manuscript from the ${template} template`, async t => {
    const workspace = await templateWorkspace(t, template);
    const title = 'New draft';
    const project = await createProject(workspace, {id: 'Draft', title, template});
    const manuscript = path.join(workspace, 'papers', project.id, 'manuscript');
    assert.equal(project.targets.find(target => target.id === 'main')?.main, 'manuscript/main.tex');
    assert.equal(project.title, title);
    assert.equal(Reflect.get(project, 'manuscriptTitle'), undefined);
    assert.deepEqual((await fs.readdir(manuscript)).sort(), ['main.tex', 'tab_and_fig', 'tex']);
    assert.deepEqual(await fs.readdir(path.join(manuscript, 'tab_and_fig')), []);
    assert.deepEqual((await fs.readdir(path.join(manuscript, 'tex'))).sort(), sections.map(name => `${name}.tex`));

    const main = await fs.readFile(path.join(manuscript, 'main.tex'), 'utf8');
    const printed = withoutComments(main);
    assert.ok(printed.includes(`\\title{${placeholder}}`));
    const inputs = [...printed.matchAll(/\\input\{([^}]+)\}/g)].map(match => match[1]);
    assert.deepEqual(inputs, sections.map(name => `tex/${name}`));
    assert.match(printed, /\\begin\{abstract\}\s*\\input\{tex\/0_Abstract\}\s*\\end\{abstract\}/);
    const optionalInputs = [...main.matchAll(/^%\s*\\input\{tex\/([^}]+)\}/gm)].map(match => match[1]);
    assert.deepEqual(optionalInputs, optionalSections);

    const [abstract, ...bodySections] = sections;
    assert.equal(withoutComments(await fs.readFile(path.join(manuscript, 'tex', `${abstract}.tex`), 'utf8')), '');
    for (const name of bodySections) {
      const content = await fs.readFile(path.join(manuscript, 'tex', `${name}.tex`), 'utf8');
      assert.match(withoutComments(content), /^\\section\{[^{}]+\}$/, name);
    }
  });
}

test('empty manuscripts and local source imports preserve the original layout', async t => {
  const workspace = await templateWorkspace(t, 'empty');
  const sourceDir = path.join(workspace, 'source');
  const importedSource = '\\documentclass{article}\n\\begin{document}\nImported text.\n\\end{document}\n';
  await fs.mkdir(sourceDir);
  await fs.writeFile(path.join(sourceDir, 'main.tex'), importedSource);

  await createProject(workspace, {id: 'Blank', title: 'Blank', template: 'empty'});
  const blank = path.join(workspace, 'papers', 'Blank', 'manuscript');
  assert.deepEqual(await fs.readdir(blank), ['main.tex']);
  const emptySource = path.join(workspace, 'shared', 'templates', 'empty', 'main.tex');
  assert.deepEqual(await fs.readFile(path.join(blank, 'main.tex')), await fs.readFile(emptySource));

  await createProject(workspace, {id: 'Imported', title: 'Imported', importPath: 'source'});
  const imported = path.join(workspace, 'papers', 'Imported', 'manuscript');
  assert.deepEqual(await fs.readdir(imported), ['main.tex']);
  assert.equal(await fs.readFile(path.join(imported, 'main.tex'), 'utf8'), importedSource);
});

// Keep these archived starters literal so changes to the new templates cannot affect the test.
const previous = {
  english: String.raw`\documentclass[11pt]{article}
\usepackage[a4paper,margin=25mm]{geometry}
\usepackage{amsmath,amssymb,graphicx,booktabs}
\usepackage[colorlinks=true,linkcolor=blue,citecolor=blue,urlcolor=blue]{hyperref}
\title{Untitled Manuscript}
\date{}
\begin{document}
\maketitle
\begin{abstract}
Write the abstract here.
\end{abstract}
\section{Introduction}
Write the manuscript here.
\end{document}
`,
  chinese: String.raw`\documentclass[UTF8,fontset=fandol]{ctexart}
\usepackage[a4paper,margin=25mm]{geometry}
\usepackage{amsmath,amssymb,graphicx,booktabs}
\usepackage[colorlinks=true,linkcolor=blue,urlcolor=blue]{hyperref}
\title{文章标题}
\date{}
\begin{document}
\maketitle
\begin{abstract}
请在此撰写摘要。
\end{abstract}
\section{引言}
请在此撰写正文。公式示例：$E=mc^2$。
\end{document}
`,
};

for (const [template, starter] of Object.entries(previous)) {
  test(`new drafts use numbered files for untouched ${template} seeds, preserving customizations`, async t => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'echopaper-seed-'));
    t.after(() => fs.rm(workspace, {recursive: true, force: true}));
    const seed = path.join(workspace, 'shared', 'templates', template);
    await fs.mkdir(seed, {recursive: true});
    const main = path.join(seed, 'main.tex');
    const original = template === 'english' ? starter.replace(/\n/g, '\r\n') : starter;
    await fs.writeFile(main, original);
    const fresh = async (id: string) => {
      await createProject(workspace, {id, title: 'New draft', template});
      return path.join(workspace, 'papers', id, 'manuscript');
    };
    const numbered = await fresh('New');
    assert.deepEqual((await fs.readdir(numbered)).sort(), ['main.tex', 'tab_and_fig', 'tex']);
    assert.deepEqual((await fs.readdir(path.join(numbered, 'tex'))).sort(), sections.map(s => s+'.tex'));
    assert.equal(await fs.readFile(main, 'utf8'), original);

    const custom = starter + '% custom layout\n';
    await fs.writeFile(main, custom);
    const edited = await fresh('Custom');
    assert.deepEqual(await fs.readdir(edited), ['main.tex']);
    assert.equal(await fs.readFile(path.join(edited, 'main.tex'), 'utf8'), custom);
    await fs.writeFile(main, original);
    await fs.writeFile(path.join(seed, 'extra.tex'), '% keep this');
    const extra = await fresh('Extended');
    assert.deepEqual((await fs.readdir(extra)).sort(), ['extra.tex', 'main.tex']);
    assert.equal(await fs.readFile(path.join(extra, 'main.tex'), 'utf8'), original);
  });
}
