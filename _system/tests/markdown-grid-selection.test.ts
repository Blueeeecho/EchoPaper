import assert from 'node:assert/strict';
import test from 'node:test';
import {EditorState, type Transaction} from '@codemirror/state';
import {history, isolateHistory, undo, redo} from '@codemirror/commands';
import {columnLabel,selectGrid} from '../src/academic/gridSelection';
import {fillGrid,gridTSV,parseGrid,pasteGridSelection} from '../src/academic/markdownTable';
import {reorderedLayout,tableChange,tableHistory,tableLayoutChange} from '../src/academic/tableHistory';

const grid = parseGrid('| A | B | C | D |\n| :--- | ---: | --- | --- |\n| 10 | 11 | 12 | 13 |\n| 20 | 21 | 22 | 23 |\n| 30 | 31 | 32 | 33 |')!;
const visible = {width: 4, rows: [0,1,3], columns: [0,1,3]};
const a = {r:1,c:1}, b = {r:3,c:3};

test('axis labels and reverse rectangle selections preserve visible table order', () => {
  assert.deepEqual([0,25,26,51,52,701,702].map(columnLabel), ['A','Z','AA','AZ','BA','ZZ','AAA']);
  const selection = selectGrid(visible,'cells',b,a)!;
  assert.deepEqual(selection.rows,[1,3]);
  assert.deepEqual(selection.columns,[1,3]);
  assert.equal(selection.cells.size,4);
  assert.equal(gridTSV(grid,selection.rows,selection.columns,selection.cells),'11\t13\n31\t33');
  assert.equal(selectGrid(visible,'all',a,b)!.cells.size,9);
});

test('whole axes can be toggled without selecting hidden cells or stale ranges', () => {
  const single = selectGrid(visible,'rows',a,a)!;
  const two = selectGrid(visible,'rows',b,b,single)!;
  assert.deepEqual(two.rows,[1,3]);
  assert.equal(two.cells.size,6);
  assert.deepEqual(selectGrid(visible,'rows',a,a,two)?.rows,[3]);
  assert.equal(selectGrid(visible,'rows',a,a,single),undefined);
  const column = selectGrid(visible,'columns',b,b,two)!;
  assert.deepEqual(column.columns,[3]);
  assert.deepEqual(column.rows,[0,1,3]);
});

test('nonadjacent selection fill and spreadsheet paste skip unselected intersections and hidden values', () => {
  const selection = selectGrid(visible,'cells',b,b,selectGrid(visible,'cells',a,a))!;
  const {rows,columns,cells} = selection;
  assert.equal(gridTSV(grid,rows,columns,cells),'11\t\n\t33');
  const filled = parseGrid(fillGrid(grid,rows,columns,'x',cells))!;
  assert.equal(gridTSV(filled,rows,columns),'x\t13\n31\tx');
  assert.equal(pasteGridSelection(grid,selection,'a\tb\tc'),undefined);
  const pasted = parseGrid(pasteGridSelection(grid,selection,'a\tb\nc\td')!)!;
  assert.equal(gridTSV(pasted,[1,2,3],[1,2,3]),'a\t12\t13\n21\t22\t23\n31\t32\td');
});

test('one undo restores the data and its previous hidden axes and custom sizes', () => {
  const before = {rows:[0,39,64,51],columns:[58,180,0,0],hiddenColumns:[2],hiddenRows:[2]};
  const after = reorderedLayout(before,'rows',[0,2]);
  assert.deepEqual(after.rows,[0,64]);
  assert.deepEqual(after.hiddenRows,[1]);
  assert.deepEqual(reorderedLayout(before,'columns',[0,null,1,2,3]).hiddenColumns,[3]);
  let state = EditorState.create({doc:'before',extensions:[history(),tableHistory]});
  const dispatch = (tr:Transaction) => {state=tr.state;};
  dispatch(state.update({changes:{from:0,to:6,insert:'after'},annotations:isolateHistory.of('full'),
   effects:tableChange.of({slot:1,before,after})}));
  assert.deepEqual(state.field(tableLayoutChange)?.after,after);
  assert.equal(undo({state,dispatch}),true);
  assert.equal(state.doc.toString(),'before');
  assert.deepEqual(state.field(tableLayoutChange)?.after,before);
  assert.equal(redo({state,dispatch}),true);
  assert.equal(state.doc.toString(),'after');
  assert.deepEqual(state.field(tableLayoutChange)?.after,after);
  dispatch(state.update({selection:{anchor:0}}));
  assert.equal(state.field(tableLayoutChange),undefined);
});
