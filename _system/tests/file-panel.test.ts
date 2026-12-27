import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import FilePanel, { filePanelLimits } from '../src/components/FilePanel';

function renderPanel(hidden = false) {
  return renderToStaticMarkup(createElement(FilePanel, { hidden, children: 'sample.tex' }));
}

test('the project file divider is keyboard accessible only while the tree is open', () => {
  const shown = renderPanel();
  assert.match(shown, /role="separator" tabindex="0"/);
  assert.match(shown, /aria-label="调整项目文件宽度" aria-controls="writing-project-files" aria-orientation="vertical"/);
  const collapsed = renderPanel(true);
  assert.match(collapsed, /hidden=""/);
  assert.match(collapsed, /sample\.tex/);
  assert.doesNotMatch(collapsed, /role="separator"/);
});

test('file width keeps the split desk usable and leaves room beside a floating tree', () => {
  const wide = filePanelLimits(1540, false);
  assert.ok(wide.maximum >= 500 && 1540 - wide.maximum > 680);
  const small = filePanelLimits(760, false);
  assert.ok(small.minimum < 175 && small.maximum > 200 && small.maximum < 380);
  const overlay = filePanelLimits(360, true);
  assert.ok(overlay.maximum > 255 && overlay.maximum < 360);
  const tiny = filePanelLimits(120, true);
  assert.ok(tiny.minimum <= tiny.maximum && tiny.maximum < 120);
});

test('file width restores pixels and falls back to responsive CSS for missing or invalid storage', () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let saved: string | null = '289';
  try {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => saved } });
    assert.match(renderPanel(), /style="width:289px"/);
    for (const value of [null, '', '-1', 'n/a', '0', 'Infinity']) {
      saved = value;
      assert.doesNotMatch(renderPanel(), /style="width:/);
    }
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw Error('blocked'); } });
    assert.doesNotMatch(renderPanel(), /style="width:/);
  } finally {
    if (before) Object.defineProperty(globalThis, 'localStorage', before);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
