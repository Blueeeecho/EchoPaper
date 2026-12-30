import { workspaceLocal as localStorage } from '../workspaceScope';
import type {EditorView} from '@codemirror/view';
import {beginPaneDrag} from '../paneResize';

type Axis = 'columns' | 'rows';
type Sizes = Record<Axis, number[]>;
type Hidden = Record<Axis, Set<number>>;
export interface TableLayoutSnapshot extends Sizes {
  hiddenColumns: number[];
  hiddenRows: number[];
}

function readHidden(indexes: unknown, axis: Axis, length: number) {
  const hidden = new Set<number>();
  if (!Array.isArray(indexes)) return hidden;
  for (const index of indexes) {
    if (!Number.isInteger(index) || index < (axis === 'rows' ? 1 : 0) || index >= length) continue;
    hidden.add(index);
  }
  if (axis === 'columns' && hidden.size === length) hidden.delete(0);
  return hidden;
}

const minimum = {columns: 48, rows: 28};
const maximum = 2048;
const clamp = (axis: Axis, value: number) => Math.max(minimum[axis], Math.min(maximum, Math.round(value)));

// A zero means automatic. Never put the cell text or presentation metadata in the document.
export function readTableSizes(raw: string | null, columns: number, rows: number): Sizes {
  let stored: Partial<Sizes> | undefined;
  try { stored = raw ? JSON.parse(raw) : undefined; } catch { /* Leave the table on auto. */ }
  const read = (axis: Axis, length: number) => {
    const sizes = stored?.[axis];
    return Array.from({length}, (_, i) => {
      const value = Array.isArray(sizes) ? sizes[i] : 0;
      return Number.isFinite(value) && value > 0 ? clamp(axis, value) : 0;
    });
  };
  return {columns: read('columns', columns), rows: read('rows', rows)};
}

export function resizeTableAxis(values: number[], index: number, delta: number) {
  const next = values.slice();
  if (delta > 0) next.splice(index, 0, ...Array(delta).fill(0));
  if (delta < 0) next.splice(index, -delta);
  return next;
}

interface EdgeBounds {
  start: number;
  size: number;
}

interface Edge extends EdgeBounds {
  axis: Axis;
  index: number;
  handle: HTMLDivElement;
}

/** One divider per row or column. The overlay leaves cell text, links and selections alone. */
export function attachTableSizing(
  view: EditorView,
  table: HTMLTableElement,
  slot: number,
  onLayout?: (layer: HTMLDivElement, columns: ReadonlyArray<EdgeBounds>, rows: ReadonlyArray<EdgeBounds>) => void,
  initial?: TableLayoutSnapshot
) {
  const scroller = table.parentElement!;
  const block = scroller.closest('.note-table-block');
  const toolbar = block?.querySelector('.note-table-paragraphs');
  const headers = Array.from(table.rows[0]?.cells ?? []);
  const rows = Array.from(table.rows);
  if (!headers.length || !toolbar) return;
  const note = view.dom.closest<HTMLElement>('[data-note-layout]')?.dataset.noteLayout;
  const key = note && `${note}:table-size:v1:${slot}`;
  let saved: string | null = null;
  try { if (key) saved = localStorage.getItem(key); } catch { /* Preferences are optional. */ }
  const matches = initial && initial.columns.length === headers.length && initial.rows.length === rows.length;
  if (matches) saved = JSON.stringify(initial);
  const sizes = readTableSizes(saved, headers.length, rows.length);
  let preferences: Partial<TableLayoutSnapshot> | null = null;
  try { preferences = saved ? JSON.parse(saved) : null; } catch { /* Leave all axes visible. */ }
  const hidden: Hidden = {
    rows: readHidden(preferences?.hiddenRows, 'rows', rows.length),
    columns: readHidden(preferences?.hiddenColumns, 'columns', headers.length)
  };
  const snapshot = (): TableLayoutSnapshot => ({
    columns: sizes.columns.slice(),
    rows: sizes.rows.slice(),
    hiddenColumns: [...hidden.columns],
    hiddenRows: [...hidden.rows]
  });
  function replaceHidden(axis: Axis, indexes: unknown) {
    const next = readHidden(indexes, axis, sizes[axis].length);
    hidden[axis].clear();
    for (const index of next) hidden[axis].add(index);
  }
  const custom = () => sizes.columns.some(Boolean) || sizes.rows.some(Boolean);
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.textContent = '自动尺寸';
  reset.title = '拖动单元格边线调整尺寸，点击恢复整张表的自动列宽和行高';
  reset.setAttribute('aria-label', '恢复表格自动尺寸');
  reset.onmousedown = event => event.preventDefault();
  reset.disabled = !custom();
  toolbar.prepend(reset);

  const layer = document.createElement('div');
  layer.className = 'note-size-layer';
  scroller.classList.add('note-size-scroll');
  scroller.append(layer);
  let stop: (() => void) | undefined;
  let automatic: number[] = [];
  function save() {
    reset.disabled = !custom();
    if (!key) return;
    try {
      if (custom() || hidden.rows.size || hidden.columns.size) localStorage.setItem(key, JSON.stringify(snapshot()));
      else localStorage.removeItem(key);
    } catch { /* Keep the current layout even when browser storage is unavailable. */ }
  }

  // Freeze the other columns at their measured widths so dragging one edge doesn't move its neighbours.
  function applyColumns() {
    const fixed = sizes.columns.some((size, i) => size && !hidden.columns.has(i));
    table.classList.toggle('note-sized-columns', fixed);
    const widths = sizes.columns.map((size, i) => size || automatic[i]);
    headers.forEach((cell, i) => { cell.style.width = fixed ? widths[i] + 'px' : ''; });
    table.style.width = fixed ? widths.reduce((sum, width, i) => sum + (hidden.columns.has(i) ? 0 : width), 0) + 'px' : '';
  }
  function applyRow(i: number) {
    const size = sizes.rows[i];
    rows[i].style.height = size ? size + 'px' : '';
    rows[i].classList.toggle('note-sized-row', !!size);
  }
  function apply(edges: Edge[]) {
    if (edges.some(edge => edge.axis === 'columns')) applyColumns();
    for (const edge of edges) if (edge.axis === 'rows') applyRow(edge.index);
  }
  function restore(edges: Edge[]) {
    for (const edge of edges) sizes[edge.axis][edge.index] = 0;
    apply(edges);
    save();
    view.requestMeasure();
  }

  function makeEdge(axis: Axis, index: number): Edge {
    const vertical = axis === 'columns';
    const handle = document.createElement('div');
    const label = vertical ? `调整第 ${index+1} 列宽度` : index ? `调整第 ${index} 行高度` : '调整表头高度';
    handle.className = 'note-size-edge';
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', vertical ? 'vertical' : 'horizontal');
    handle.setAttribute('aria-label', label);
    handle.setAttribute('aria-valuemin', String(minimum[axis]));
    handle.tabIndex = 0;
    handle.title = `拖动${label}，双击恢复自动尺寸${vertical ? '' : '，行高随内容自动撑开'}`;
    const edge = {axis, index, handle, start: 0, size: 0};
    handle.onpointerdown = event => start(event, edge);
    handle.onmousedown = event => { event.stopPropagation(); event.preventDefault(); };
    handle.ondblclick = event => { event.preventDefault(); event.stopPropagation(); restore(targets(event, edge)); };
    handle.onkeydown = event => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const dec = vertical ? 'ArrowLeft' : 'ArrowUp';
      const inc = vertical ? 'ArrowRight' : 'ArrowDown';
      if (![dec, inc, 'Enter', 'Home'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Enter') { restore([edge]); return; }
      const delta = (event.shiftKey ? 1 : 8) * (event.key === dec ? -1 : 1);
      sizes[axis][index] = event.key === 'Home' ? minimum[axis] : clamp(axis, edge.size + delta);
      apply([edge]);
      save();
      view.requestMeasure();
    };
    layer.append(handle);
    return edge;
  }
  const columns = headers.map((_, i) => makeEdge('columns', i));
  const lines = rows.map((_, i) => makeEdge('rows', i));
  const all = [...columns, ...lines];
  reset.onclick = () => restore(all);
  // Horizontal dividers paint above vertical ones. Their intersections resize both axes.
  function targets(event: MouseEvent, edge: Edge) {
    if (edge.axis === 'columns') return [edge];
    const x = event.clientX - layer.getBoundingClientRect().left;
    const column = columns.find(item => !hidden.columns.has(item.index) && Math.abs(item.start + item.size - x) <= 5);
    return column ? [edge, column] : [edge];
  }
  for (const line of lines) {
    line.handle.onpointermove = event => {
      if (!stop) line.handle.classList.toggle('at-corner', targets(event, line).length > 1);
    };
  }

  function start(event: PointerEvent, edge: Edge) {
    if (event.button !== 0 || !event.isPrimary || !automatic.length || hidden[edge.axis].has(edge.index)) return;
    event.preventDefault();
    event.stopPropagation();
    stop?.();
    const selected = targets(event, edge);
    const origin = selected.map(item => item.size);
    // At the right edge the browser itself reduces scrollLeft as the table shrinks.
    // Counting that offset again would make the last column collapse under the pointer.
    const x = event.clientX, y = event.clientY;
    let moved = false;
    for (const item of selected) item.handle.classList.add('dragging');
    stop = beginPaneDrag(window, edge.handle, event.pointerId, pointer => {
      const dx = pointer.clientX - x;
      const dy = pointer.clientY - y;
      if (!moved && !selected.some(item => item.axis === 'columns' ? dx : dy)) return;
      moved = true;
      selected.forEach(({axis, index}, i) => {
        sizes[axis][index] = clamp(axis, origin[i] + (axis === 'columns' ? dx : dy));
      });
      apply(selected);
    }, () => {
      stop = undefined;
      for (const item of selected) item.handle.classList.remove('dragging');
      if (moved) { save(); view.requestMeasure(); }
    });
  }

  function measure() {
    let rect = table.getBoundingClientRect();
    if (!rect.width) return;
    const natural = !table.classList.contains('note-sized-columns');
    if (natural) {
      automatic = headers.map(cell => cell.getBoundingClientRect().width);
      if (sizes.columns.some((size, i) => size && !hidden.columns.has(i))) {
        applyColumns();
        rect = table.getBoundingClientRect();
      }
    }
    const bounds = [...headers, ...rows].map(element => element.getBoundingClientRect());
    layer.style.left = table.offsetLeft + 'px';
    layer.style.top = table.offsetTop + 'px';
    layer.style.width = rect.width + 'px';
    layer.style.height = rect.height + 'px';
    all.forEach((edge, i) => {
      if (hidden[edge.axis].has(edge.index)) {
        edge.start = 0;
        edge.size = 0;
        return;
      }
      const vertical = edge.axis === 'columns';
      const box = bounds[i];
      const start = vertical ? box.left - rect.left : box.top - rect.top;
      const size = vertical ? box.width : box.height;
      if (edge.size === size && edge.start === start) return;
      edge.start = start;
      edge.size = size;
      edge.handle.style[vertical ? 'left' : 'top'] = start + size + 'px';
      edge.handle.setAttribute('aria-valuenow', String(Math.round(size)));
      edge.handle.setAttribute('aria-valuemax', String(Math.max(maximum, Math.round(size))));
      edge.handle.setAttribute('aria-valuetext', Math.round(size) + ' 像素');
    });
    onLayout?.(layer, columns, lines);
  }
  function applyVisibility() {
    rows.forEach((row, i) => {
      row.hidden = hidden.rows.has(i);
      Array.from(row.cells).forEach((cell, column) => { cell.hidden = hidden.columns.has(column); });
    });
    for (const edge of all) {
      edge.handle.hidden = hidden[edge.axis].has(edge.index);
      edge.handle.classList.remove('at-corner');
    }
  }

  function updateVisibility(axis: Axis) {
    stop?.();
    applyVisibility();
    if (axis === 'columns') {
      // Re-measure natural widths, including any newly visible columns.
      table.classList.remove('note-sized-columns');
      table.style.removeProperty('width');
      for (const cell of headers) cell.style.removeProperty('width');
    }
    measure();
    save();
    view.requestMeasure();
  }

  function remap(axis: Axis, order: (number | null)[]) {
    stop?.();
    const oldSizes = sizes[axis];
    const nextHidden: number[] = [];
    sizes[axis] = order.map((oldIndex, index) => {
      if (oldIndex === null) return 0;
      if (hidden[axis].has(oldIndex)) nextHidden.push(index);
      return oldSizes[oldIndex] ?? 0;
    });
    replaceHidden(axis, nextHidden);
    save();
  }

  if (matches) save();
  applyVisibility();
  rows.forEach((_, i) => applyRow(i));
  const observer = new ResizeObserver(measure);
  const frame = requestAnimationFrame(() => {
    measure();
    for (const element of [table, ...headers, ...rows]) observer.observe(element);
  });
  return {
    hidden,
    hide(axis: Axis, indexes: number[]) {
      const previousSize = hidden[axis].size;
      const length = sizes[axis].length;
      for (const index of indexes) {
        if (!Number.isInteger(index) || index < (axis === 'rows' ? 1 : 0) || index >= length) continue;
        if (axis === 'columns' && hidden.columns.size >= length - 1) break;
        hidden[axis].add(index);
      }
      if (hidden[axis].size === previousSize) return;
      updateVisibility(axis);
    },
    show(axis: Axis, indexes?: number[]) {
      const previousSize = hidden[axis].size;
      if (indexes) {
        for (const index of indexes) hidden[axis].delete(index);
      } else {
        hidden[axis].clear();
      }
      if (hidden[axis].size !== previousSize) updateVisibility(axis);
    },
    remap,
    shift(axis: Axis, index: number, delta: number) {
      const order: (number | null)[] = sizes[axis].map((_, i) => i);
      if (delta > 0) order.splice(index, 0, ...Array<null>(delta).fill(null));
      if (delta < 0) order.splice(index, -delta);
      remap(axis, order);
    },
    snapshot,
    restoreLayout(layout: TableLayoutSnapshot) {
      stop?.();
      sizes.columns = layout.columns.slice();
      sizes.rows = layout.rows.slice();
      replaceHidden('columns', layout.hiddenColumns);
      replaceHidden('rows', layout.hiddenRows);
      save();
    },
    destroy() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      stop?.();
      layer.remove();
      scroller.classList.remove('note-size-scroll');
      reset.remove();
      // CodeMirror can rebuild every cell while retaining the original table element.
      table.classList.remove('note-sized-columns');
      table.style.removeProperty('width');
      for (const cell of headers) cell.style.removeProperty('width');
      for (const row of rows) {
        row.hidden = false;
        Array.from(row.cells).forEach(cell => { cell.hidden = false; });
        row.style.removeProperty('height');
        row.classList.remove('note-sized-row');
      }
    }
  };
}
