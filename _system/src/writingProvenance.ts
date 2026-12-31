import {invertedEffects} from '@codemirror/commands';
import {EditorSelection, StateEffect, StateField, Transaction, type ChangeDesc, type Text} from '@codemirror/state';
import {Decoration, EditorView} from '@codemirror/view';
import {MAX_PROVENANCE_RANGES, type ProvenanceRange} from '../shared/writing-provenance';

type Span = Pick<ProvenanceRange,'from'|'to'>;
const standalone = /^(?:%|#{1,6}(?:\s|$)|\\(?:begin|end|part|chapter|(?:sub){0,2}section|paragraph|subparagraph|title|author|documentclass|usepackage|input|include|bibliography|maketitle|label|caption|includegraphics)\b)/;
const listItem = /^(?:\\item\b|(?:[-*+]|\d+\.)\s)/;

// Blank lines and explicit paragraph breaks delimit prose. Hard wrapping a
// sentence in a TeX source file must not split a paragraph into multiple marks.
export function editedParagraphs(text: string, touches: readonly Span[]): ProvenanceRange[] {
  if (!touches.length) return [];
  const result: ProvenanceRange[] = [];
  let start = -1, end = 0, index = 0;
  function finish() {
    if (start < 0) return;
    while (index < touches.length && touches[index].to <= start) index++;
    if (index < touches.length && touches[index].from < end) result.push({from:start, to:end, origin:'edited'});
    start = -1;
  }
  function include(from: number, to: number) {
    if (from >= to) return;
    if (start < 0) start = from;
    end = to;
  }
  let offset = 0;
  for (const line of text.split('\n')) {
    const trimmed = line.trimStart();
    const separate = standalone.test(trimmed);
    if (!trimmed || separate || listItem.test(trimmed)) finish();
    if (trimmed) {
      let left = 0;
      for (const match of line.matchAll(/\\par\b/g)) {
        const at = match.index!;
        if (line.slice(left,at).trim()) include(offset+left,offset+at);
        finish();
        left = at+match[0].length;
      }
      if (left === 0 || line.slice(left).trim()) include(offset+left,offset+line.length);
      if (separate) finish();
    }
    if (index === touches.length || result.length > MAX_PROVENANCE_RANGES) break;
    offset += line.length + 1;
  }
  finish();
  return result.length <= MAX_PROVENANCE_RANGES ? result : [];
}

// CodeMirror counts a line break as one UTF-16 unit. Normalize only the view,
// never the on-disk version or its hash when simply opening an older draft.
export function editorRanges(text: string, ranges: readonly ProvenanceRange[]) {
  if (!ranges.length) return ranges;
  let lineBreak = text.indexOf('\r\n');
  let removed = 0;
  function position(offset: number) {
    while (lineBreak >= 0 && lineBreak < offset) {
      removed++;
      lineBreak = text.indexOf('\r\n',lineBreak + 2);
    }
    return offset - removed;
  }
  const mapped = lineBreak < 0 ? ranges : ranges.map(r => ({from:position(r.from),to:position(r.to),origin:r.origin}));
  if (mapped.every(r => r.origin === 'edited')) return mapped;
  return editedParagraphs(text.replaceAll('\r\n','\n'),mapped.filter(r => r.origin !== 'ai'));
}

// Carry edits through unchanged text. AI suggestions and external refreshes
// can move existing marks but never create new ones on their own.
export function mapProvenance(ranges: readonly ProvenanceRange[], changes: ChangeDesc, doc: Text, beforeManualEdit?: Text) {
  if (changes.empty || (!beforeManualEdit && !ranges.length)) return ranges;
  const touches: Span[] = [];
  let index = 0;
  changes.iterGaps((oldStart, newStart, length) => {
    const end = oldStart + length;
    while (index < ranges.length && ranges[index].from < end) {
      const r = ranges[index];
      if (r.to > oldStart && r.origin !== 'ai') {
        touches.push({from:newStart+Math.max(r.from-oldStart,0), to:newStart+Math.min(r.to-oldStart,length)});
      }
      if (r.to > end) break;
      index++;
    }
  });
  if (beforeManualEdit) {
    changes.iterChangedRanges((fromA,toA,from,to) => {
      if (from < to) {
        touches.push({from,to});
      } else if (fromA < toA) {
        // Anchor a deletion to surviving prose, never to a blank separator.
        const line = doc.lineAt(from);
        if (from > line.from) touches.push({from:from-1,to:from});
        else if (from < line.to) {
          // Removing a complete paragraph with its blank line must not mark
          // the untouched paragraph that slides into its place.
          const right = beforeManualEdit.lineAt(toA);
          if (toA === right.from && right.number > 1) {
            const prev = beforeManualEdit.line(right.number-1).text.trim();
            if (!prev || standalone.test(prev) || standalone.test(right.text.trimStart()) || listItem.test(right.text.trimStart())) return;
          }
          touches.push({from,to:from+1});
        }
      }
    });
    touches.sort((a,b) => a.from-b.from);
  }
  return touches.length ? editedParagraphs(doc.toString(),touches) : [];
}

// CodeMirror keeps the oldest inverse effect in a grouped edit. Retain just
// the immutable mark array, and discard it if history is externally rebased.
const restore = StateEffect.define<readonly ProvenanceRange[]>({map: () => undefined});
export const writingProvenance = StateField.define<readonly ProvenanceRange[]>({
  create: () => [],
  update(ranges,tr) {
    if (tr.isUserEvent('undo') || tr.isUserEvent('redo')) {
      for (const effect of tr.effects) if (effect.is(restore)) return effect.value;
    }
    if (!tr.docChanged) return ranges;
    const manual = tr.annotation(Transaction.addToHistory) !== false &&
      (tr.isUserEvent('input') || tr.isUserEvent('delete') || tr.isUserEvent('move'));
    return mapProvenance(ranges,tr.changes,tr.newDoc,manual ? tr.startState.doc : undefined);
  },
});
export const provenanceHistory = invertedEffects.of(tr =>
  tr.docChanged ? [restore.of(tr.startState.field(writingProvenance))] : []
);

const locate = StateEffect.define<Span>();
const location = StateField.define<Span | null>({
  create: () => null,
  update(value,tr) {
    for (const effect of tr.effects) if (effect.is(locate)) return effect.value;
    return tr.docChanged ? null : value;
  },
});

export function focusProvenance(view: EditorView, target: Span) {
  if (view.state.field(location,false) === undefined || target.to > view.state.doc.length) return false;
  view.dispatch({
    effects:[locate.of(target),EditorView.scrollIntoView(EditorSelection.range(target.from,target.to),{y:'center'})],
    annotations:Transaction.addToHistory.of(false),
  });
  return true;
}

const edited = Decoration.mark({class:'cm-edited-paragraph'});
const located = Decoration.mark({class:'cm-edited-paragraph cm-origin-located'});
export const provenanceDecorations = [
  location,
  EditorView.decorations.compute([writingProvenance,location], state => {
    const target = state.field(location);
    return Decoration.set(state.field(writingProvenance).map(({from,to}) =>
      (target?.from === from && target.to === to ? located : edited).range(from,to)));
  }),
];
