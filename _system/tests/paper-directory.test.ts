import test from 'node:test';
import assert from 'node:assert/strict';
import type {Project} from '../shared/types';
import type {PaperTopic} from '../src/academic/researchContext';
import {paperDirectory, paperRows} from '../src/academic/paperDirectory';

const paper = (id: string, changes: Partial<Project> = {}): Project => ({
  id, title: id, schemaVersion: 1, stage: 'writing', venue: '', deadline: '', autoCompile: false,
  createdAt: '2026-01-01', updatedAt: '2026-01-01',
  targets: [{id: 'main', label: '正文', main: 'manuscript/main.tex'}], ...changes,
});
const projects = [
  paper('older', {lastEditedAt: '2026-03-08'}),
  paper('shared', {title: 'A Shared Study', stage: 'rebuttal', venue: 'TEST'}),
  paper('new', {lastEditedAt: '2026-03-01'}),
  paper('archived', {archived: true}),
  paper('removed', {archived: true, trashed: true}),
  paper('independent'),
];
const topics: PaperTopic[] = [
  {id: 'a', title: '文献检索', archived: false, paperIds: ['older', 'shared', 'shared']},
  {id: 'b', title: '过程监督', archived: false, paperIds: ['new', 'shared', 'archived', 'removed', 'missing']},
  {id: 'c', title: '新建课题', archived: false, paperIds: []},
  {id: 'closed', title: '历史课题', archived: true, paperIds: ['independent', 'shared']},
];
const ids = (rows: Project[]) => rows.map(p => p.id);

test('the previous topic does not affect current papers, resume candidates, archive or trash', () => {
  const {groups, topic} = paperDirectory(projects, topics, 'b');
  assert.equal(topic?.title, '过程监督');
  assert.deepEqual(ids(groups.all), ['shared', 'new']);
  assert.deepEqual(ids(groups.archived), ['archived']);
  assert.deepEqual(ids(groups.trash), ['removed']);
  assert.equal(groups.all.find(p => p.id === 'older'), undefined);
});

test('explicit empty, missing, archived and loading topics have no fallback rows', () => {
  for (const topic of ['c', 'missing', 'closed']) {
    assert.deepEqual(paperDirectory(projects, topics, topic).groups, {all: [], archived: [], trash: []});
  }
  assert.equal(paperDirectory(projects, undefined, 'b').groups.all.length, 0);
  assert.equal(paperDirectory(projects, undefined).groups.all.length, 4);
});

test('all papers includes independent manuscripts and unique active topic labels', () => {
  const {groups, byPaper} = paperDirectory(projects, topics);
  assert.deepEqual(ids(groups.all), ['older', 'shared', 'new', 'independent']);
  assert.deepEqual(byPaper.get('shared')?.map(t => t.id), ['a', 'b']);
  assert.equal(byPaper.has('independent'), false);
});

test('stage, topic name, paper title, venue, file search and sorting stay within scope', () => {
  const {groups, byPaper} = paperDirectory(projects, topics, 'b');
  const rows = (stage: string, text: string) => ids(paperRows(groups.all, byPaper, stage, text, 'updated'));
  assert.deepEqual(rows('all', '监督'), ['new', 'shared']);
  assert.deepEqual(rows('rebuttal', '检索 test Study main.tex'), ['shared']);
  assert.deepEqual(rows('writing', '检索'), []);
  assert.deepEqual(rows('all', 'older'), []);
  assert.deepEqual(ids(paperRows(groups.all, byPaper, 'all', '', 'name')), ['shared', 'new']);
  assert.deepEqual(ids(groups.all), ['shared', 'new']);
});
