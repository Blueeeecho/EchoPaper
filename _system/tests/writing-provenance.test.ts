import assert from 'node:assert/strict';
import {test} from 'node:test';
import {EditorState, Transaction, type TransactionSpec} from '@codemirror/state';
import {history, redo, undo, undoDepth} from '@codemirror/commands';
import {MAX_PROVENANCE_RANGES, validateProvenance, type ProvenanceRange, type WritingOrigin} from '../shared/writing-provenance';
import {mapProvenance, provenanceHistory, provenanceInput, writingProvenance} from '../src/writingProvenance';

const r = (from: number, to: number, origin: WritingOrigin): ProvenanceRange => ({from, to, origin});
function editor(doc = '', ranges: ProvenanceRange[] = []) {
  const target = {
    state: EditorState.create({doc, extensions: [history(), writingProvenance.init(() => ranges), provenanceHistory]}),
    dispatch(tr: Transaction) { target.state = tr.state; },
  };
  return {
    target,
    update(spec: TransactionSpec) { target.dispatch(target.state.update(spec)); },
    get doc() { return target.state.doc.toString(); },
    get ranges() { return target.state.field(writingProvenance); },
    undo() { assert(undo(target)); },
    redo() { assert(redo(target)); },
  };
}

test('validates offsets, ordering, labels and range cap, and coalesces same-origin adjacency', () => {
  assert.deepEqual(validateProvenance([], 0), []);
  assert.deepEqual(validateProvenance([r(0, 2, 'human'), r(2, 5, 'human'), r(6, 7, 'ai')], 7), [r(0, 5, 'human'), r(6, 7, 'ai')]);
  for (const bad of [
    null, {}, [{from: '0', to: 1, origin: 'ai'}], [{from: 0, to: 1, origin: 'unknown'}],
    [r(-1, 2, 'human')], [r(0, 0, 'ai')], [r(0, 9, 'human')], [r(2, 5, 'ai'), r(4, 6, 'mixed')],
    [r(2, 5, 'ai'), r(0, 2, 'human')], [r(0.5, 2, 'human')], [r(0, NaN, 'ai')],
    Array.from({length: MAX_PROVENANCE_RANGES + 1}, (_, i) => r(i, i + 1, 'human')),
  ]) assert.equal(validateProvenance(bad, 7), null);
});

test('human typing is recorded, unmarked text and paste/drop are not guessed', () => {
  const e = editor('old');
  e.update({changes: {from: 3, insert: 'abc'}, userEvent: 'input.type'});
  assert.deepEqual(e.ranges, [r(3, 6, 'human')]);
  e.update({changes: {from: 6, insert: 'P'}, userEvent: 'input.paste'});
  e.update({changes: {from: 0, insert: 'D'}, userEvent: 'input.drop'});
  e.update({changes: {from: 0, insert: '!'}});
  assert.equal(e.doc, '!DoldabcP');
  assert.deepEqual(e.ranges, [r(5, 8, 'human')]);
});

test('explicit AI edits use exact positions including duplicate strings', () => {
  const e = editor('abc abc abc', [r(0, 3, 'human')]);
  e.update({changes: [{from: 0, to: 1, insert: 'x'}, {from: 8, to: 9, insert: 'x'}], annotations: provenanceInput.of('ai')});
  assert.equal(e.doc, 'xbc abc xbc');
  assert.deepEqual(e.ranges, [r(0, 1, 'mixed'), r(1, 3, 'human'), r(8, 9, 'ai')]);
});

test('human modification of AI output marks only the changed span mixed', () => {
  const e = editor('hello', [r(0, 5, 'ai')]);
  e.update({changes: {from: 2, to: 3, insert: 'XY'}, userEvent: 'input.type'});
  assert.deepEqual(e.ranges, [r(0, 2, 'ai'), r(2, 4, 'mixed'), r(4, 6, 'ai')]);
  e.update({changes: {from: 1, insert: '!'}, userEvent: 'input.type'});
  assert.deepEqual(e.ranges, [r(0, 1, 'ai'), r(1, 2, 'mixed'), r(2, 3, 'ai'), r(3, 5, 'mixed'), r(5, 7, 'ai')]);
  e.update({changes: {from: 0, insert: 'a'}, userEvent: 'input.type'});
  e.update({changes: {from: e.doc.length, insert: 'b'}, userEvent: 'input.type'});
  assert.deepEqual(e.ranges, [r(0, 1, 'human'), r(1, 2, 'ai'), r(2, 3, 'mixed'), r(3, 4, 'ai'), r(4, 6, 'mixed'), r(6, 8, 'ai'), r(8, 9, 'human')]);
});

test('deletion and pasted replacement never paint new text as human or AI', () => {
  const e = editor('123456789', [r(0, 3, 'human'), r(3, 6, 'mixed'), r(6, 9, 'ai')]);
  e.update({changes: {from: 1, to: 8, insert: 'there'}, userEvent: 'input.paste'});
  assert.equal(e.doc, '1there9');
  assert.deepEqual(e.ranges, [r(0, 1, 'human'), r(6, 7, 'ai')]);
  e.update({changes: {from: 0, to: 7}, userEvent: 'delete.selection'});
  assert.deepEqual(e.ranges, []);
});

test('multi-cursor editing and Unicode offsets follow CM UTF-16 coordinates', () => {
  const e = editor('🙂文🙂字', [r(0, 2, 'ai'), r(3, 6, 'human')]);
  e.update({changes: [{from: 0, to: 2, insert: '😀'}, {from: 5, to: 6, insert: '字字'}], userEvent: 'input.type.compose'});
  assert.equal(e.doc, '😀文🙂字字');
  assert.deepEqual(e.ranges, [r(0, 2, 'mixed'), r(3, 7, 'human')]);
});

test('undo and redo restore both text and origins', () => {
  const e = editor('old text', [r(0, 3, 'ai'), r(4, 8, 'human')]);
  e.update({changes: {from: 1, to: 6, insert: 'new'}, userEvent: 'input.type', annotations: Transaction.time.of(1000)});
  const changed = [...e.ranges];
  e.undo();
  assert.equal(e.doc, 'old text');
  assert.deepEqual(e.ranges, [r(0, 3, 'ai'), r(4, 8, 'human')]);
  e.redo();
  assert.equal(e.doc, 'onewxt');
  assert.deepEqual(e.ranges, changed);
});

test('merged typing, IME and adjacent deletions undo/redo with exact labels', () => {
  const e = editor('ABCD', [r(0, 2, 'ai'), r(2, 4, 'human')]);
  e.update({changes: {from: 1, to: 2, insert: 'x'}, userEvent: 'input.type', annotations: Transaction.time.of(1000)});
  e.update({changes: {from: 2, to: 3, insert: 'y'}, userEvent: 'input.type', annotations: Transaction.time.of(1100)});
  e.update({changes: {from: 2, to: 3, insert: '字'}, userEvent: 'input.type.compose', annotations: Transaction.time.of(1200)});
  const changed = [...e.ranges];
  e.undo();
  assert.equal(e.doc, 'ABCD');
  assert.deepEqual(e.ranges, [r(0, 2, 'ai'), r(2, 4, 'human')]);
  e.redo();
  assert.equal(e.doc, 'Ax字D');
  assert.deepEqual(e.ranges, changed);
});

test('non-history updates never reintroduce historical source metadata', () => {
  const e = editor('123', [r(0, 3, 'ai')]);
  e.update({changes: {from: 1, to: 2, insert: 'A'}, userEvent: 'input.type'});
  e.update({changes: {from: 1, to: 2, insert: 'X'}, annotations: Transaction.addToHistory.of(false)});
  assert.deepEqual(e.ranges, [r(0, 1, 'ai'), r(2, 3, 'ai')]);
  // CodeMirror may drop the collided undo event; in either case no old known
  // characters should be labeled at the external edit position.
  undo(e.target);
  assert(e.ranges.every(range => range.to <= 1 || range.from >= 2));
});

test('pure mapping and editor update agree; maps remain bounded', () => {
  const e = editor('abc', [r(0, 3, 'human')]);
  const spec = {from: 1, to: 2, insert: 'xy'};
  const expected = mapProvenance(e.ranges, e.target.state.changes(spec), 'ai');
  e.update({changes: spec, annotations: provenanceInput.of('ai')});
  assert.deepEqual(e.ranges, expected);
  const huge = Array.from({length: MAX_PROVENANCE_RANGES}, (_, i) => r(i * 2, i * 2 + 1, 'ai'));
  const state = EditorState.create({doc: '.'.repeat(MAX_PROVENANCE_RANGES * 2)});
  assert.deepEqual(mapProvenance(huge, state.changes({from: 1, insert: 'x'}), 'human'), []);
});

test('deterministic mixed-origin edits preserve provenance across history grouping', () => {
  let seed = 12345678;
  const rng = (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % max;
  };
  for (let run = 0; run < 100; run++) {
    const e = editor('abcdef', [r(0, 2, 'ai'), r(2, 4, 'mixed'), r(4, 6, 'human')]);
    const snapshot = () => JSON.stringify([e.doc, e.ranges]);
    const snapshots = [snapshot()];
    for (let i = 0; i < 30; i++) {
      const from = rng(e.doc.length + 1), to = from + rng(Math.min(3, e.doc.length - from) + 1);
      const insert = String.fromCharCode(65 + i).repeat(rng(4));
      if (from === to && !insert) continue;
      e.update({
        changes: {from, to, insert},
        userEvent: rng(3) === 0 ? 'input.type.compose' : 'input.type',
        annotations: [Transaction.time.of(i * 100 + 1000), provenanceInput.of((['human', 'ai', 'unknown'] as const)[rng(3)])],
      });
      snapshots[undoDepth(e.target.state)] = snapshot();
    }
    // CodeMirror may create a no-op history event when nearby insert/delete
    // transactions cancel one another. Exclude consecutive identical states.
    const expected = snapshots.filter((value, i) => i === 0 || value !== snapshots[i - 1]);
    const undone = [snapshot()];
    while (undo(e.target)) {
      const value = snapshot();
      if (value !== undone.at(-1)) undone.push(value);
    }
    assert.deepEqual(undone, [...expected].reverse());
    const redone = [snapshot()];
    while (redo(e.target)) {
      const value = snapshot();
      if (value !== redone.at(-1)) redone.push(value);
    }
    assert.deepEqual(redone, expected);
  }
});
