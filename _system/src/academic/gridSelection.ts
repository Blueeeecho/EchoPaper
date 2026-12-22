import {beginPaneDrag} from '../paneResize';

export type Axis = 'rows' | 'columns';
type Mode = Axis | 'cells' | 'all';
export type Point = {r: number; c: number};
type Bounds = ReadonlyArray<{start: number; size: number}>;
export type VisibleGrid = {rows: number[]; columns: number[]; width: number};
export type GridSelection = {
  mode: Mode; anchor: Point; head: Point; cells: Set<number>; rows: number[]; columns: number[];
};

export function columnLabel(index: number) {
  let name = '';
  for (let i = index + 1; i > 0; i = Math.floor((i - 1) / 26)) name = String.fromCharCode(65 + (i - 1) % 26) + name;
  return name;
}

export function selectGrid(grid: VisibleGrid, mode: Mode, anchor: Point, head: Point, toggle?: GridSelection) {
  const between = (values: number[], a: number, b: number) =>
    values.filter(i => i >= Math.min(a, b) && i <= Math.max(a, b));
  const rows = mode === 'columns' || mode === 'all' ? grid.rows : between(grid.rows, anchor.r, head.r);
  const cols = mode === 'rows' || mode === 'all' ? grid.columns : between(grid.columns, anchor.c, head.c);
  const cells = new Set(toggle?.mode === mode ? toggle.cells : []);
  for (const r of rows) for (const c of cols) {
    const key = r * grid.width + c;
    if (!cells.delete(key)) cells.add(key);
  }
  if (!cells.size) return;
  const selectedRows = new Set<number>(), selectedCols = new Set<number>();
  for (const key of cells) {
    selectedRows.add(Math.floor(key / grid.width));
    selectedCols.add(key % grid.width);
  }
  return {mode, anchor, head, cells, rows: grid.rows.filter(i => selectedRows.has(i)),
    columns: grid.columns.filter(i => selectedCols.has(i))};
}

type PickerOptions = {
  table: HTMLTableElement;
  visible: () => VisibleGrid;
  cursor: () => Point;
  onChange: (selection?: GridSelection) => void;
};

/** Keep native text selection for gestures that stay inside a single cell. */
export class GridPicker {
  selected?: GridSelection;
  private layer?: HTMLDivElement;
  private buttons: Record<Axis, HTMLButtonElement[]> = {rows: [], columns: []};
  private bounds: Record<Axis, Bounds> = {rows: [], columns: []};
  private stop?: () => void;
  private scroller: HTMLElement;
  constructor(private options: PickerOptions) {
    this.scroller = options.table.parentElement!;
    this.scroller.addEventListener('scroll', this.scroll);
  }

  private scroll = () => this.layer?.style.setProperty('--grid-scroll', this.scroller.scrollLeft + 'px');

  layout = (layer: HTMLDivElement, columns: Bounds, rows: Bounds) => {
    this.bounds = {columns, rows};
    if (layer !== this.layer) {
      this.layer = layer;
      this.scroll();
      this.button('all', 0, '◩', '选择全部可见单元格');
      this.buttons.columns = columns.map((_, i) => this.button('columns', i, columnLabel(i), `选择第 ${i+1} 列`));
      this.buttons.rows = rows.map((_, i) => this.button('rows', i, i ? String(i) : '表', i ? `选择第 ${i} 行` : '选择表头'));
    }
    for (const axis of ['rows','columns'] as const) {
      const vertical = axis === 'columns';
      this.bounds[axis].forEach(({start, size}, index) => {
        const button = this.buttons[axis][index];
        button.hidden = !size;
        button.style[vertical ? 'left' : 'top'] = start + 'px';
        button.style[vertical ? 'width' : 'height'] = size + 'px';
      });
    }
  };

  private button(mode: Mode, index: number, label: string, name: string) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'note-grid-picker pick-' + mode;
    button.textContent = label;
    button.setAttribute('aria-label', name);
    button.title = name + ' · 拖动或 Shift 连选，⌘ / Ctrl 点选多项';
    const point = () => ({r: mode === 'rows' ? index : 0, c: mode === 'columns' ? index : this.options.visible().columns[0]});
    button.onpointerdown = event => this.start(event, mode, point());
    button.onmousedown = event => event.preventDefault();
    button.onclick = event => {
      event.stopPropagation();
      if (event.detail === 0) this.set(selectGrid(this.options.visible(), mode, point(), point()));
    };
    this.layer!.append(button);
    return button;
  }

  private set(selection?: GridSelection) {
    const {table} = this.options;
    const width = table.rows[0].cells.length;
    const paint = (key: number, active: boolean) => {
      const cell = table.rows[Math.floor(key / width)]?.cells[key % width];
      if (!cell) return;
      cell.classList.toggle('grid-picked', active);
      if (active) cell.setAttribute('aria-selected','true');
      else cell.removeAttribute('aria-selected');
    };
    for (const key of this.selected?.cells ?? []) if (!selection?.cells.has(key)) paint(key, false);
    for (const key of selection?.cells ?? []) if (!this.selected?.cells.has(key)) paint(key, true);
    for (const axis of ['rows','columns'] as const) {
      const picked = new Set(selection?.[axis]);
      this.buttons[axis].forEach((button,i) => button.setAttribute('aria-pressed', String(picked.has(i))));
    }
    this.selected = selection;
    this.options.onChange(selection);
  }

  start(event: PointerEvent, mode: Mode, point: Point) {
    if (!event.isPrimary || event.button !== 0) return;
    this.stop?.();
    const grid = this.options.visible();
    const extend = event.shiftKey;
    const additive = event.metaKey || event.ctrlKey;
    const previous = this.selected;
    const cursor = this.options.cursor();
    const editing = this.options.table.contains(document.activeElement);
    const anchor = extend ? (previous?.mode === mode ? previous.anchor : editing ? cursor : point) : point;
    const toggle = additive ? previous ?? (editing && mode === 'cells' ? selectGrid(grid, mode, cursor, cursor) : undefined) : undefined;
    const modified = mode !== 'cells' || extend || additive;
    if (modified) {
      event.preventDefault();
      this.set(selectGrid(grid, mode, anchor, point, toggle));
    } else {
      this.clear();
    }
    if (mode === 'all' || !this.layer || (mode === 'cells' && event.pointerType === 'touch')) return;
    const layer = this.layer;
    const locate = (axis: Axis, position: number) => {
      const visible = grid[axis];
      const bounds = this.bounds[axis];
      return visible.find(i => position < bounds[i].start + bounds[i].size) ?? visible[visible.length-1];
    };
    let head = point, dragged = false;
    const update = (pointer: PointerEvent) => {
      const rect = layer.getBoundingClientRect();
      const next = {
        r: mode === 'columns' ? 0 : locate('rows', pointer.clientY - rect.top),
        c: mode === 'rows' ? point.c : locate('columns', pointer.clientX - rect.left)
      };
      if (next.r === head.r && next.c === head.c) return;
      head = next;
      dragged = true;
      this.set(selectGrid(grid, mode, anchor, next, toggle));
    };
    let frame = 0;
    const move = (pointer: PointerEvent) => {
      cancelAnimationFrame(frame);
      update(pointer);
      if (mode === 'rows') return;
      const bounds = this.scroller.getBoundingClientRect();
      const delta = pointer.clientX > bounds.right - 10 ? 14 : pointer.clientX < bounds.left + 12 ? -14 : 0;
      if (!delta) return;
      const before = this.scroller.scrollLeft;
      this.scroller.scrollLeft += delta;
      if (this.scroller.scrollLeft !== before) frame = requestAnimationFrame(() => move(pointer));
    };
    this.stop = beginPaneDrag(window, event.currentTarget as HTMLElement, event.pointerId, move, () => {
      cancelAnimationFrame(frame);
      this.stop = undefined;
      if (dragged && document.activeElement instanceof HTMLTextAreaElement && this.options.table.contains(document.activeElement)) {
        document.activeElement.setSelectionRange(0, 0);
      }
    });
  }

  extend(key: string) {
    const current = this.selected;
    if (!current) return false;
    const grid = this.options.visible();
    const direction = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1;
    const vertical = key === 'ArrowDown' || key === 'ArrowUp';
    const values = vertical ? grid.rows : grid.columns;
    const head = {...current.head};
    const field = vertical ? 'r' : 'c';
    head[field] = values[values.indexOf(head[field]) + direction] ?? head[field];
    this.set(selectGrid(grid, current.mode, current.anchor, head));
    this.options.table.rows[head.r]?.cells[head.c]?.scrollIntoView({block:'nearest',inline:'nearest'});
    return true;
  }

  clear() { if (this.selected) this.set(); }
  destroy() {
    this.stop?.();
    this.scroller.removeEventListener('scroll', this.scroll);
  }
}
