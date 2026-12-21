import type {EditorView} from '@codemirror/view';
import {beginPaneDrag} from '../paneResize';

type Axis = 'columns' | 'rows';
type Sizes = Record<Axis, number[]>;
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

interface Edge {
  axis: Axis;
  index: number;
  handle: HTMLDivElement;
  start: number;
  size: number;
}

/** One divider per row or column. The overlay leaves cell text, links and selections alone. */
export function attachTableSizing(view: EditorView, table: HTMLTableElement, slot: number) {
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
  const sizes = readTableSizes(saved, headers.length, rows.length);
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
      if (custom()) localStorage.setItem(key, JSON.stringify(sizes));
      else localStorage.removeItem(key);
    } catch { /* Keep the current layout even when browser storage is unavailable. */ }
  }

  // Freeze the other columns at their measured widths so dragging one edge doesn't move its neighbours.
  function applyColumns() {
    const fixed = sizes.columns.some(Boolean);
    table.classList.toggle('note-sized-columns', fixed);
    const widths = sizes.columns.map((size, i) => size || automatic[i]);
    headers.forEach((cell, i) => { cell.style.width = fixed ? widths[i] + 'px' : ''; });
    table.style.width = fixed ? widths.reduce((sum, width) => sum + width, 0) + 'px' : '';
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
    const column = columns.find(item => Math.abs(item.start + item.size - x) <= 5);
    return column ? [edge, column] : [edge];
  }
  for (const line of lines) {
    line.handle.onpointermove = event => {
      if (!stop) line.handle.classList.toggle('at-corner', targets(event, line).length > 1);
    };
  }

  function start(event: PointerEvent, edge: Edge) {
    if (event.button !== 0 || !event.isPrimary || !automatic.length) return;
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
      if (sizes.columns.some(Boolean)) { applyColumns(); rect = table.getBoundingClientRect(); }
    }
    const bounds = [...headers, ...rows].map(element => element.getBoundingClientRect());
    layer.style.left = table.offsetLeft + 'px';
    layer.style.top = table.offsetTop + 'px';
    layer.style.width = rect.width + 'px';
    layer.style.height = rect.height + 'px';
    all.forEach((edge, i) => {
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
  }
  rows.forEach((_, i) => applyRow(i));
  const observer = new ResizeObserver(measure);
  const frame = requestAnimationFrame(() => {
    measure();
    for (const element of [table, ...headers, ...rows]) observer.observe(element);
  });
  return {
    shift(axis: Axis, index: number, delta: number) {
      if (!sizes[axis].some(Boolean)) return;
      sizes[axis] = resizeTableAxis(sizes[axis], index, delta);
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
        row.style.removeProperty('height');
        row.classList.remove('note-sized-row');
      }
    }
  };
}
