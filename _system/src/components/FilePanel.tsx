import { workspaceLocal as localStorage } from '../workspaceScope';
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { beginPaneDrag } from '../paneResize';

const widthKey = 'echopaper:writing:file-panel-width:v1';

function readWidth() {
  try {
    const width = Number(localStorage.getItem(widthKey));
    if (Number.isFinite(width) && width >= 1) return Math.round(width);
  } catch { /* Storage can be disabled in an embedded browser. */ }
}

function remember(width?: number) {
  try {
    if (width === undefined) localStorage.removeItem(widthKey);
    else localStorage.setItem(widthKey, String(width));
  } catch { /* Keep resizing available for this session. */ }
}

export function filePanelLimits(available: number, overlay: boolean) {
  // Leave room for the two-pane desk (680px breakpoint) on large screens.
  // The floating panel only needs to leave an edge of the document visible.
  const maximum = Math.floor(overlay ? available * .9 : Math.max(available - 690, Math.min(320, available * .4)));
  return { minimum: Math.min(144, maximum), maximum };
}

export default function FilePanel({ hidden, children }: { hidden: boolean; children: ReactNode }) {
  const panel = useRef<HTMLElement>(null);
  const stopDrag = useRef<(() => void) | undefined>(undefined);
  const [preferred, setPreferred] = useState(readWidth);
  const [bounds, setBounds] = useState({ minimum: 144, maximum: 320, current: 200 });

  useLayoutEffect(() => {
    const files = panel.current;
    const host = files?.parentElement;
    const desk = files?.nextElementSibling;
    if (hidden || !files || !host || !desk) return;
    const measure = () => {
      const current = files.offsetWidth;
      if (!current) return;
      const overlay = getComputedStyle(files).position === 'absolute';
      const available = overlay ? host.clientWidth : desk.getBoundingClientRect().right - files.getBoundingClientRect().left;
      const { minimum, maximum } = filePanelLimits(available, overlay);
      setBounds(last => last.minimum === minimum && last.maximum === maximum && last.current === current
        ? last : { minimum, maximum, current });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    observer.observe(files);
    observer.observe(desk);
    return () => { observer.disconnect(); stopDrag.current?.(); };
  }, [hidden]);

  const { minimum, maximum, current } = bounds;
  const constrain = (value: number) => Math.max(minimum, Math.min(maximum, Math.round(value)));
  // Clamp only the displayed width. Resizing the window must not replace the user's preference.
  const width = preferred === undefined ? undefined : constrain(preferred);
  function commit(value?: number) {
    setPreferred(value);
    remember(value);
  }
  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    stopDrag.current?.();
    const origin = event.clientX;
    const initial = panel.current!.offsetWidth;
    let changed: number | undefined;
    stopDrag.current = beginPaneDrag(window, event.currentTarget, event.pointerId, pointer => {
      changed = constrain(initial + pointer.clientX - origin);
      setPreferred(changed);
    }, () => { if (changed !== undefined) remember(changed); });
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const step = event.shiftKey ? 1 : 10;
    const from = width ?? current;
    let next: number | undefined;
    switch (event.key) {
      case 'ArrowLeft': next = constrain(from - step); break;
      case 'ArrowRight': next = constrain(from + step); break;
      case 'Home': next = minimum; break;
      case 'End': next = maximum; break;
      case 'Enter': next = undefined; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    commit(next);
  }

  return <aside ref={panel} id="writing-project-files" className="file-panel" hidden={hidden} style={{ width }}>
    {children}
    {!hidden && <div className="file-panel-divider" role="separator" tabIndex={0}
      aria-label="调整项目文件宽度" aria-controls="writing-project-files" aria-orientation="vertical"
      aria-valuemin={minimum} aria-valuemax={maximum} aria-valuenow={width ?? current}
      aria-valuetext={`${width ?? current} 像素`} title="拖动调整项目文件宽度，左右方向键微调，双击恢复默认宽度"
      onPointerDown={start} onKeyDown={keyboard} onDoubleClick={() => commit()} />}
  </aside>;
}
