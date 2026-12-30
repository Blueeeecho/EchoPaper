import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fingerprint } from '../server/compile-utils.ts';
import { hash } from '../server/storage.ts';
import { writingCheck } from '../server/plugin/writing-check.ts';
import type { Binding } from '../server/plugin/profile.ts';

const main = 'manuscript/entry.tex';
const intro = 'manuscript/tex/1_Introduction.tex';
const figure = 'manuscript/tab_and_fig/figure.tex';
const sectionNames = ['0_Abstract', '1_Introduction', '2_Related_work', '4_Method', '5_Experiments', '6_Conclusions', 'X_Appendix'];
const sections = sectionNames.map(name => String.raw`\input{tex/${name}}`).join('\n');
const run = (binding: Binding) => writingCheck(binding, { projectId: 'paper', targetId: 'main' });

async function fixture(t: TestContext) {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'echopaper-writing-check-')));
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const root = path.join(workspace, 'papers', 'paper');
  const binding: Binding = { workspace, project: 'paper', allowWrite: false, allowBuild: false };
  const files = new Map<string, string>();
  async function put(relative: string, content: string) {
    files.set(relative, content);
    const file = path.join(root, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  }
  await put('project.json', JSON.stringify({ id: 'paper', targets: [
    { id: 'main', main }, { id: 'reply', main: 'reviews/r1/response/main.tex' },
    { id: 'other', main: 'manuscript/other.tex' },
  ] }));
  await put(main, ['\\begin{document}', sections, '\\end{document}', '\\input{private-after-end}'].join('\n'));
  for (const name of sectionNames) await put(`manuscript/tex/${name}.tex`, 'A synthetic sentence.\n');
  await put(intro, String.raw`We make three contributions.
\begin{itemize}
\item We make a synthetic observation.
\item We test an artificial mechanism.
\item We report the behavior in a fixture.
\end{itemize}`);
  await put('manuscript/tex/X_Appendix.tex', '\\appendix\n');
  await put('manuscript/tex/5_Experiments.tex', '\\input{tab_and_fig/figure}\n');
  await put(figure, String.raw`\begin{figure}
\includegraphics[width=.5\linewidth]{tab_and_fig/image}
\caption{A fixture.}
\label{fig:fixture}
\end{figure}`);
  await put('manuscript/tab_and_fig/image.svg', '<svg/>');
  return { workspace, root, files, binding, put };
}

test('uses only the configured literal input graph and detects a clean numbered structure', async t => {
  const { put, binding, files } = await fixture(t);
  await put('manuscript/other.tex', '\\input{this-missing-target-must-not-be-checked}');
  await put('manuscript/tab_and_fig/unused.tex', '\\begin{figure} no caption or label');
  await put(main, files.get(main)!.replace(sections, [
    '% \\input{commented-missing}', '\\verb|\\input{inline-example}|',
    '\\begin{verbatim}', '\\input{example-missing}', '\\end{verbatim}', sections,
  ].join('\n')));
  const result = await run(binding);
  assert.equal(result.status, 'ok');
  assert.equal(result.filesChecked, 9);
  assert.deepEqual(result.issues, []);
  const reachable = [...files].filter(([file]) => [main, figure].includes(file) || file.startsWith('manuscript/tex/'));
  const expected = fingerprint(reachable.sort(([a], [b]) => a.localeCompare(b, 'en')).map(([path, text]) => ({ path, hash: hash(text) })));
  assert.equal(result.checkedTexHash, expected);
  await put('manuscript/other.tex', 'Another revision of the unused target.');
  assert.equal((await run(binding)).checkedTexHash, expected);
});

test('locates ordering, absent sections, inline floats, contributions and unusable figures', async t => {
  const { put, binding, files } = await fixture(t);
  await put(main, files.get(main)!.replace(sections, [sections.split('\n')[1], sections.split('\n')[0], ...sections.split('\n').slice(3)].join('\n')));
  await put(intro, String.raw`Our contributions are:
\begin{enumerate}
\item \textbf{Finding:} A synthetic point.
\item A second point.
\end{enumerate}
\begin{table} inline \end{table}`);
  await put(figure, files.get(figure)!.replace('tab_and_fig/image', 'elsewhere.png').replace('\\label{fig:fixture}', ''));
  const report = await run(binding);
  assert.equal(report.status, 'issues');
  const issues = Object.fromEntries(report.issues.map(issue => [issue.code, [issue.path, issue.line]]));
  assert.deepEqual(issues.section_order, [main, 3]);
  assert.deepEqual(issues.sections_missing, [main, 1]);
  assert.deepEqual(issues.contribution_count, [intro, 2]);
  assert.deepEqual(issues.contribution_heading, [intro, 3]);
  assert.deepEqual(issues.inline_float, [intro, 6]);
  assert.deepEqual(issues.graphic_path, [figure, 2]);
  assert.deepEqual(issues.graphic_missing, [figure, 2]);
  assert.deepEqual(issues.float_metadata, [figure, 1]);
});

test('stops following conditional, protected and linked paths without exposing their contents', async t => {
  const { put, workspace, root, binding, files } = await fixture(t);
  await put('manuscript/credentials.tex', 'PRIVATE_MARKER');
  await fs.symlink(path.join(root, 'manuscript', 'credentials.tex'), path.join(root, 'manuscript', 'linked.tex'));
  await put(main, files.get(main)!.replace(sections, [
    '\\iffalse \\input{conditional} \\fi',
    '\\IfFileExists{conditional}{\\input{conditional}}{}',
    '\\newcommand{\\foo}{\\input{macro}}',
    '\\input{credentials}', '\\input{linked}', '\\input{/private/Unrelated}', sections,
  ].join('\n')));
  const result = await run(binding);
  assert.equal(result.status, 'partial');
  assert.equal(result.filesChecked, 9);
  assert.deepEqual(result.issues.map(issue => [issue.code, issue.line]), [['input_path', 5], ['input_unavailable', 6], ['input_path', 7]]);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_MARKER|Unrelated|credentials/);
  assert.ok(!JSON.stringify(result).includes(workspace));
  await assert.rejects(writingCheck(binding, { projectId: 'unrelated', targetId: 'main' }), { statusCode: 403 });
});

test('reports legacy manuscripts and skips non-manuscript compile targets', async t => {
  const { binding, put } = await fixture(t);
  await put(main, '\\begin{document} A single-file legacy paper. \\end{document}');
  const legacy = await run(binding);
  assert.equal(legacy.filesChecked, 1);
  assert.deepEqual(legacy.issues.map(issue => issue.code), ['legacy_layout']);
  const reply = await writingCheck(binding, { projectId: 'paper', targetId: 'reply' });
  assert.equal(reply.status, 'not_applicable');
  assert.equal(reply.filesChecked, 0);
});
