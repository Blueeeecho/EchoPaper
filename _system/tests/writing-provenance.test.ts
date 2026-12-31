import assert from 'node:assert/strict';
import {test} from 'node:test';
import {EditorState, Transaction, type TransactionSpec} from '@codemirror/state';
import {history, redo, undo, undoDepth} from '@codemirror/commands';
import {MAX_PROVENANCE_RANGES, validateProvenance, type ProvenanceRange, type WritingOrigin} from '../shared/writing-provenance';
import {editedParagraphs, editorRanges, mapProvenance, provenanceHistory, writingProvenance} from '../src/writingProvenance';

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

test('view-only CRLF conversion keeps marks aligned without changing saved offsets', () => {
  const original = '中\r\n😀\r\n文';
  const marks = [r(3,5,'edited'),r(7,8,'edited')];
  assert.deepEqual(editorRanges(original, marks), [r(2,4,'edited'),r(5,6,'edited')]);
  assert.equal(marks[1].from,7);
  assert.equal(editorRanges('中\n😀\n文',marks),marks);
});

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

test('old manually edited spans are projected once, AI-only spans stay plain', () => {
  const doc = 'First. Next.\n\nSecond.';
  assert.deepEqual(editorRanges(doc,[r(0,3,'ai'),r(4,6,'mixed'),r(14,21,'ai')]),[r(0,12,'edited')]);
  assert.deepEqual(editorRanges(doc,[r(0,3,'ai')]),[]);
});

test('natural paragraphs include sentences and wrapped lines, excluding headings, lists and explicit breaks', () => {
  const text = '\\section{Overview}\n第一句。再说一句！\nThis is still paragraph one.\n \nSecond.\\par Third.\n\\begin{itemize}\n\\item A\ncontinued\n\\item B\n\\end{itemize}\n# Next\nUntouched';
  const picks = ['再说','Third','continued'].map(s => ({from:text.indexOf(s),to:text.indexOf(s)+s.length}));
  assert.deepEqual(editedParagraphs(text,picks).map(r => text.slice(r.from,r.to).trim()),[
    '第一句。再说一句！\nThis is still paragraph one.','Third.','\\item A\ncontinued',
  ]);
});

test('typing, paste, dropping and IME count as personal edits, controlled changes do not', () => {
  for (const userEvent of ['input.type','input.type.compose','input.paste','input.drop','input.replace','move.drop']) {
    const e = editor('one\n\ntwo');
    e.update({changes:{from:6,insert:'🙂'},userEvent});
    assert.deepEqual(e.ranges,[r(5,10,'edited')]);
    e.undo();
    assert.deepEqual(e.ranges,[]);
    e.redo();
    assert.deepEqual(e.ranges,[r(5,10,'edited')]);
  }
  const e = editor('plain');
  e.update({changes:{from:1,insert:'other'}});
  assert.deepEqual(e.ranges,[]);
});

test('deletion alone marks the surviving paragraph and undo removes the mark', () => {
  for (const at of [0,1,2]) {
    const e = editor('abc\n\nxyz');
    e.update({changes:{from:at,to:at+1},userEvent:'delete.forward'});
    assert.deepEqual(e.ranges,[r(0,2,'edited')]);
    e.undo();
    assert.deepEqual(e.ranges,[]);
    e.redo();
    assert.deepEqual(e.ranges,[r(0,2,'edited')]);
  }
  const e = editor('abc\n\nxyz',[r(0,3,'edited')]);
  e.update({changes:{from:0,to:5},userEvent:'delete.selection'});
  assert.equal(e.doc,'xyz');
  assert.deepEqual(e.ranges,[]);
  e.undo();
  assert.deepEqual(e.ranges,[r(0,3,'edited')]);
});

test('multi-cursor editing, paste across paragraphs, and Unicode follow UTF-16 positions', () => {
  const e = editor('🙂文\n\nskip\n\n字');
  e.update({changes:[{from:0,to:2,insert:'😀'},{from:11,to:12,insert:'字字'}],userEvent:'input.type.compose'});
  assert.deepEqual(e.ranges,[r(0,3,'edited'),r(11,13,'edited')]);
  e.update({changes:{from:0,to:e.doc.length,insert:'one\n\ntwo\n\nthree'},userEvent:'input.paste'});
  assert.deepEqual(e.ranges,[r(0,3,'edited'),r(5,8,'edited'),r(10,15,'edited')]);
});

test('AI changes keep existing marks on surviving prose without marking unrelated suggestions', () => {
  const e = editor('abc\n\nabc\n\nabc',[r(5,8,'edited')]);
  const changes = e.target.state.changes([{from:0,to:1,insert:'more'},{from:12,to:13,insert:'other'}]);
  const expected = mapProvenance(e.ranges,changes,changes.apply(e.target.state.doc));
  e.update({changes});
  assert.deepEqual(e.ranges,[r(8,11,'edited')]);
  assert.deepEqual(e.ranges,expected);
  e.undo();
  assert.deepEqual(e.ranges,[r(5,8,'edited')]);
  e.redo();
  assert.deepEqual(e.ranges,expected);
});

test('merged typing, composition and adjacent deletions undo and redo as one edit', () => {
  const e = editor('ABCD');
  e.update({changes:{from:1,to:2,insert:'x'},userEvent:'input.type',annotations:Transaction.time.of(1000)});
  e.update({changes:{from:2,to:3,insert:'y'},userEvent:'input.type',annotations:Transaction.time.of(1100)});
  e.update({changes:{from:2,to:3,insert:'字'},userEvent:'input.type.compose',annotations:Transaction.time.of(1200)});
  e.undo();
  assert.equal(e.doc,'ABCD');
  assert.deepEqual(e.ranges,[]);
  e.redo();
  assert.equal(e.doc,'Ax字D');
  assert.deepEqual(e.ranges,[r(0,4,'edited')]);
});

test('non-history updates never reintroduce historical marks', () => {
  const e = editor('123',[r(0,3,'edited')]);
  e.update({changes:{from:1,to:2,insert:'A'},userEvent:'input.type'});
  e.update({changes:{from:0,to:3,insert:'new text'},annotations:Transaction.addToHistory.of(false)});
  assert.deepEqual(e.ranges,[]);
  undo(e.target);
  assert.deepEqual(e.ranges,[]);
});

test('paragraph maps remain bounded', () => {
  const text = 'a\n\n'.repeat(MAX_PROVENANCE_RANGES+1);
  assert.deepEqual(editedParagraphs(text,[{from:0,to:text.length}]),[]);
});

test('deterministic mixed edits preserve manual marks across history grouping', () => {
  let seed = 12345678;
  const rng = (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % max;
  };
  for (let run = 0; run < 100; run++) {
    const e = editor('abc\n\ndef', [r(0, 3, 'edited')]);
    const snapshot = () => JSON.stringify([e.doc, e.ranges]);
    const snapshots = [snapshot()];
    for (let i = 0; i < 30; i++) {
      const from = rng(e.doc.length + 1), to = from + rng(Math.min(3, e.doc.length - from) + 1);
      const insert = String.fromCharCode(65 + i).repeat(rng(4));
      if (from === to && !insert) continue;
      e.update({
        changes: {from, to, insert},
        userEvent: [undefined,'input.type.compose','input.type'][rng(3)],
        annotations: Transaction.time.of(i * 100 + 1000),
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
