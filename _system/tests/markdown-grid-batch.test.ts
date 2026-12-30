import assert from 'node:assert/strict';
import test from 'node:test';

import {deleteGridAxes,fillGrid,gridTSV,parseGrid,pasteGrid,pasteVisibleGrid} from '../src/academic/markdownTable';

const source=String.raw`| A | B | C | D |
| :--- | ---: | :---: | --- |
| **0.00100** | a\|b | _003_ | first |
| 1 | 2 | 3 | second |
| 4 | 5 | 6 | third |`;
const grid=parseGrid(source)!;

test('deletes noncontiguous axes, retains alignment, and reports original indexes',()=>{
 const rows=deleteGridAxes(grid,'rows',[3,0,-1,1,1,1.5,99]);
 assert.deepEqual(rows,{text:source.split('\n').filter((_,i)=>i!==2&&i!==4).join('\n'),order:[0,2]});
 const columns=deleteGridAxes(grid,'columns',[2,0,2,5]);
 assert.deepEqual(columns.order,[1,3]);
 assert.deepEqual(parseGrid(columns.text)?.rules,['---:','---']);
 assert.equal(parseGrid(columns.text)?.rows[1][0].raw,String.raw`a\|b`);
 assert.deepEqual(deleteGridAxes(grid,'columns',[0,1,2,3]),{text:source,order:[0,1,2,3]});
 assert.deepEqual(deleteGridAxes(grid,'rows',[0,99]),{text:source,order:[0,1,2,3]});
});

test('copies visible values in selection order without changing numeric precision',()=>{
 assert.equal(gridTSV(grid,[3,1],[2,0,1]),'6\t4\t5\n003\t0.00100\ta|b');
});

test('fills and clears selected cells while preserving formatting and other values',()=>{
 const filled=parseGrid(fillGrid(grid,[1,3],[0,2],String.raw`new|value`))!;
 assert.deepEqual(filled.rules,grid.rules);
 assert.deepEqual(filled.rows[1].map(cell=>cell.raw),[String.raw`**new\|value**`,String.raw`a\|b`,String.raw`_new\|value_`,'first']);
 assert.deepEqual(filled.rows[2].map(cell=>cell.raw),grid.rows[2].map(cell=>cell.raw));
 const cleared=parseGrid(fillGrid(filled,[1],[0,2],''))!;
 assert.equal(gridTSV(cleared,[1],[0,1,2]),'\ta|b\t');
 assert.equal(fillGrid(grid,[99],[0],'unused'),source);
});

test('pastes through visible axes, preserving hidden values and extending the grid',()=>{
 const pasted=parseGrid(pasteVisibleGrid(grid,1,0,'10\t20\t30\t40\r\n50\r\n60\r\n70',new Set([2]),new Set([1]))!)!;
 assert.equal(pasted.width,5);
 assert.equal(pasted.rows.length,6);
 assert.deepEqual(pasted.rows[1].map(cell=>cell.raw),['**10**',String.raw`a\|b`,'_20_','30','40']);
 assert.equal(gridTSV(pasted,[2,3,4,5],[0]),'1\n50\n60\n70');
 assert.deepEqual(pasted.rules,[...grid.rules,'---']);
 assert.equal(pasteVisibleGrid(grid,1,0,'10',new Set(),new Set()),pasteGrid(grid,1,0,'10'));
 assert.equal(pasteVisibleGrid(grid,0,12499,'10',new Set(),new Set([12499])),undefined);
});
