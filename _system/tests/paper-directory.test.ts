import test from 'node:test';
import assert from 'node:assert/strict';
import type {Project} from '../shared/types';
import type {PaperTopic} from '../src/academic/researchContext';
import {paperDirectory, paperRows} from '../src/academic/paperDirectory';

function paper(id: string, fields: Partial<Project> = {}): Project {
  return {
    id, title: id, schemaVersion: 1, stage: 'writing', venue: '', deadline: '',
    targets: [{id: 'main', label: '正文', main: 'manuscript/main.tex'}],
    createdAt: '2026-01-01', updatedAt: '2026-01-01', autoCompile: false, ...fields,
  };
}
const projects = [
  paper('obsolete', {archived: true}),
  paper('gone', {archived: true, trashed: true}),
  paper('shared', {manuscriptTitle: 'Contrastive Search', stage: 'rebuttal', venue: 'ACL'}),
  paper('old-topic', {lastEditedAt: '2026-03-08'}),
  paper('new-topic', {lastEditedAt: '2026-03-01'}),
  paper('independent'),
];
const topics: PaperTopic[] = [
  {id: 'a', title: '文献检索', archived: false, paperIds: ['old-topic', 'shared', 'shared']},
  {id: 'b', title: '过程监督', archived: false, paperIds: ['new-topic', 'shared', 'obsolete', 'gone', 'missing']},
  {id: 'c', title: '空课题', archived: false, paperIds: []},
  {id: 'closed', title: '旧课题', archived: true, paperIds: ['independent', 'shared']},
];
const ids = (rows: Project[]) => rows.map(p => p.id);

test('a topic constrains current papers, resume candidates, archived items and trash', () => {
  const {groups, topic} = paperDirectory(projects, topics, 'b');
  assert.equal(topic?.title, '过程监督');
  assert.deepEqual(ids(groups.current), ['shared', 'new-topic']);
  assert.deepEqual(ids(groups.archived), ['obsolete']);
  assert.deepEqual(ids(groups.trash), ['gone']);
  assert.equal(groups.current.find(p => p.id === 'old-topic'), undefined);
});

test('empty, missing, archived or not yet loaded topics never fall back to a different paper', () => {
  for (const topic of ['c', 'missing', 'closed']) {
    assert.deepEqual(paperDirectory(projects, topics, topic).groups, {current: [], archived: [], trash: []});
  }
  assert.equal(paperDirectory(projects, undefined, 'b').groups.current.length, 0);
  assert.equal(paperDirectory(projects, undefined).groups.current.length, 4);
});

test('all papers include independent manuscripts, shared papers once, and only live topic labels', () => {
  const {groups, byPaper} = paperDirectory(projects, topics);
  assert.deepEqual(ids(groups.current), ['shared', 'old-topic', 'new-topic', 'independent']);
  assert.deepEqual(byPaper.get('shared')?.map(t => t.id), ['a', 'b']);
  assert.equal(byPaper.has('independent'), false);
});

test('search combines topic, title, venue and file terms with stage and sort inside the selected scope', () => {
  const {groups, byPaper} = paperDirectory(projects, topics, 'b');
  const list = (stage: string, text: string) => ids(paperRows(groups.current, byPaper, stage, text, 'updated'));
  assert.deepEqual(list('all', '过程监督'), ['new-topic', 'shared']);
  assert.deepEqual(list('rebuttal', '检索 acl Search MAIN.tex'), ['shared']);
  assert.deepEqual(list('writing', '检索'), []);
  assert.deepEqual(list('all', 'old-topic'), []);
  assert.deepEqual(ids(paperRows(groups.current, byPaper, 'all', '', 'name')), ['shared', 'new-topic']);
  assert.deepEqual(ids(groups.current), ['shared', 'new-topic']);
});
