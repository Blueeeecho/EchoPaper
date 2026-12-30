import assert from 'node:assert/strict';
import test from 'node:test';
import {openEditorDraft} from '../src/editorDraft';

const file = {path:'manuscript/main.tex', content:'base', hash:'one'};
function fixture() {
  const writes = new Map<string, string>();
  const storage = {
    getItem: (key:string) => writes.get(key) ?? null,
    setItem: (key:string, value:string) => writes.set(key, value),
    removeItem: (key:string) => writes.delete(key),
  };
  return {writes, open: () => openEditorDraft(storage, 'Example', file.path)};
}

test('undo removes a persisted draft', () => {
  const {open} = fixture();
  const tab = open();
  tab.sync(file, 'unfinished');
  assert.equal(open().initial?.content, 'unfinished');
  tab.sync(file, file.content);
  assert.equal(open().initial, null);
});

test('neither a save nor a delayed draft update overwrites a newer draft from another tab', () => {
  const {open} = fixture();
  const first = open();
  first.sync(file, 'first');
  const second = open();
  second.sync(file, 'second');
  assert.equal(first.sync(file, file.content), false);
  assert.equal(first.sync(file, 'later'), false);
  assert.equal(open().initial?.content, 'second');
  second.sync(file, file.content);
  assert.equal(open().initial, null);
});

test('an invalid recovery record cannot replace the editor content', () => {
  const {writes, open} = fixture();
  const key = 'motai:draft:Example:manuscript/main.tex';
  writes.set(key, '{"content":"missing version"}');
  assert.throws(open);
  assert.ok(writes.has(key));
});
