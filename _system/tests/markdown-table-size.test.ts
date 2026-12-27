import test from 'node:test';
import assert from 'node:assert/strict';
import {EditorState} from '@codemirror/state';
import {liveMarkdown, liveMarkdownExtensions} from '../src/academic/markdownLivePreview';
import {readTableSizes, resizeTableAxis} from '../src/academic/tableSizing';
import {researchMarkdownLanguage} from '../src/academic/researchMarkdownLanguage';

test('restore finite sizes within the current grid and use automatic sizes for missing cells', () => {
  const raw = JSON.stringify({columns: [215.6, 0, 22, 7000, 51], rows: [0, 74, 3]});
  assert.deepEqual(readTableSizes(raw, 4, 5), {columns: [216, 0, 48, 2048], rows: [0, 74, 28, 0, 0]});
  for (const invalid of [null, 'null', '{', 'false', '{"columns":"123","rows":["40",-5]}']) {
    assert.deepEqual(readTableSizes(invalid, 2, 2), {columns: [0, 0], rows: [0, 0]});
  }
});

test('inserting or deleting rows and columns shifts the corresponding manual sizes', () => {
  const original = [0, 155, 94, 0, 212];
  const inserted = resizeTableAxis(original, 2, 2);
  assert.deepEqual(inserted, [0, 155, 0, 0, 94, 0, 212]);
  assert.deepEqual(resizeTableAxis(inserted, 2, -2), original);
  assert.deepEqual(resizeTableAxis(original, 1, -1), [0, 94, 0, 212]);
  assert.deepEqual(original, [0, 155, 94, 0, 212]);
});

test('identical tables have distinct layout slots, stable through title and value edits', () => {
  const table = '| Method | Result |\n| --- | ---: |\n| Sample | 45% |';
  const doc = [table, '***', '```md\n' + table + '\n```', table].join('\n\n');
  const initial = EditorState.create({doc, extensions: [researchMarkdownLanguage, ...liveMarkdownExtensions]});
  function slots(state: EditorState) {
    const result: number[] = [];
    state.field(liveMarkdown).between(0, state.doc.length, (_from, _to, decoration) => {
      const slot = decoration.spec.widget?.slot;
      if (slot >= 0) result.push(slot);
    });
    return result;
  }
  assert.deepEqual(slots(initial), [0, 1]);
  const index = doc.indexOf('45%');
  const updated = initial.update({changes: [{from: 0, insert: '# Results\n\n'}, {from: index, to: index+3, insert: '48%'}]}).state;
  assert.deepEqual(slots(updated), [0, 1]);
  assert.equal(updated.doc.toString(), '# Results\n\n' + doc.replace('45%', '48%'));
});
