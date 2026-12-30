import assert from 'node:assert/strict';
import test from 'node:test';
import {attachTableSizing} from '../src/academic/tableSizing';

function element() {
  return {
    hidden: false,
    style: {removeProperty() {}},
    classList: {add() {}, remove() {}, toggle() {}, contains: () => false},
    setAttribute() {},
    append() {},
    remove() {},
    getBoundingClientRect: () => ({width: 80, height: 32, left: 0, top: 0})
  };
}

test('table visibility and sizing survive reattachment and structural undo', t => {
  const storage = new Map<string, string>();
  const globals = {
    document: {createElement: element},
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key)
    },
    ResizeObserver: class { disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {}
  };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {value, configurable: true});
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }

  function attach(noteLayout: string, slot = 0, rowCount = 3, columnCount = 3) {
    const rows = Array.from({length: rowCount}, () => ({
      ...element(), cells: Array.from({length: columnCount}, element)
    }));
    const resetButtons: ReturnType<typeof element>[] = [];
    const toolbar = {prepend: (button: ReturnType<typeof element>) => resetButtons.push(button)};
    const scroller = {...element(), closest: () => ({querySelector: () => toolbar})};
    const table = {...element(), rows, parentElement: scroller};
    const view = {dom: {closest: () => ({dataset: {noteLayout}})}, requestMeasure() {}};
    let geometry: {columns: number[]; rows: number[]} | undefined;
    const layout = attachTableSizing(view as never, table as never, slot, (_, columns, rows) => {
      geometry = {columns: columns.map(edge => edge.size), rows: rows.map(edge => edge.size)};
    });
    assert.ok(layout);
    return {layout, rows, geometry: () => geometry, reset: resetButtons[0] as ReturnType<typeof element> & {onclick(): void}};
  }

  const key = 'note-a:table-size:v1:0';
  storage.set(key, JSON.stringify({columns: [80, 90, 100], rows: [0, 44, 56]}));
  const original = attach('note-a');
  const hidden = original.layout.hidden;
  original.layout.hide('rows', [0, 1, 1, 1.5, -1, 99]);
  original.layout.hide('columns', [1, 0, 2]);
  assert.deepEqual(original.rows.map(row => row.hidden), [false, true, false]);
  assert.deepEqual(original.geometry(), {columns: [0, 0, 80], rows: [32, 0, 32]});
  assert.deepEqual(original.rows.map(row => row.cells.map(cell => cell.hidden)), [
    [true, true, false], [true, true, false], [true, true, false]
  ]);
  assert.deepEqual(original.layout.snapshot(), {
    columns: [80, 90, 100], rows: [0, 44, 56], hiddenColumns: [1, 0], hiddenRows: [1]
  });
  const saved = original.layout.snapshot();
  original.layout.remap('columns', [1, null, 2]);
  original.layout.remap('rows', [0, 2]);
  const remapped = attach('note-a', 0, 2);
  assert.deepEqual(remapped.layout.snapshot(), {
    columns: [90, 0, 100], rows: [0, 56], hiddenColumns: [0], hiddenRows: []
  });
  original.layout.restoreLayout(saved);
  assert.equal(original.layout.hidden, hidden);
  saved.columns[0] = 200;
  saved.hiddenRows.length = 0;
  const reopened = attach('note-a');
  assert.deepEqual(reopened.layout.snapshot(), {
    columns: [80, 90, 100], rows: [0, 44, 56], hiddenColumns: [1, 0], hiddenRows: [1]
  });
  assert.equal(attach('note-a', 1).layout.hidden.columns.size, 0);
  assert.equal(attach('note-b').layout.hidden.rows.size, 0);

  reopened.reset.onclick();
  assert.deepEqual(reopened.layout.snapshot(), {
    columns: [0, 0, 0], rows: [0, 0, 0], hiddenColumns: [1, 0], hiddenRows: [1]
  });
  reopened.layout.show('columns', [1]);
  assert.deepEqual(reopened.rows[0].cells.map(cell => cell.hidden), [true, false, false]);
  reopened.layout.show('columns');
  reopened.layout.show('rows');
  assert.equal(storage.has(key), false);

  storage.set(key, JSON.stringify({hiddenColumns: [0, 1, 2, -1, 1.5], hiddenRows: [0, 2, 3]}));
  const repaired = attach('note-a');
  assert.deepEqual([...repaired.layout.hidden.columns], [1, 2]);
  assert.deepEqual([...repaired.layout.hidden.rows], [2]);
  repaired.layout.shift('columns', 0, -1);
  assert.deepEqual(attach('note-a', 0, 3, 2).rows[0].cells.map(cell => cell.hidden), [false, true]);
});
