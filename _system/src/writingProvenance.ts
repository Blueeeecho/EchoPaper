import {invertedEffects} from '@codemirror/commands';
import {Annotation, ChangeDesc, StateEffect, StateField, Transaction} from '@codemirror/state';
import {Decoration, EditorView} from '@codemirror/view';
import {MAX_PROVENANCE_RANGES, type ProvenanceRange, type WritingOrigin} from '../shared/writing-provenance';

type InputOrigin = 'human' | 'ai' | 'unknown';
export const provenanceInput = Annotation.define<InputOrigin>();

function append(out: ProvenanceRange[], from: number, to: number, origin: WritingOrigin) {
  if (from >= to) return;
  const previous = out.at(-1);
  if (previous && previous.to === from && previous.origin === origin) previous.to = to;
  else out.push({from, to, origin});
}

/**
 * Carry labels forward only through unchanged pieces of the document. The
 * inserted text gets its origin from the transaction, not from a text diff.
 * The two sorted streams are traversed together, including multicursor edits.
 */
export function mapProvenance(ranges: readonly ProvenanceRange[], changes: ChangeDesc, origin: InputOrigin): readonly ProvenanceRange[] {
  if (changes.empty) return ranges;
  let index = 0, cursor = 0, offset = 0;
  const result: ProvenanceRange[] = [];
  function copyUntil(end: number) {
    while (index < ranges.length && ranges[index].from < end) {
      const range = ranges[index];
      append(result, Math.max(range.from, cursor) + offset, Math.min(range.to, end) + offset, range.origin);
      if (range.to > end) break;
      index++;
    }
  }
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    copyUntil(fromA);
    // A pure insertion inside a known range is an edit to that text. An
    // insertion immediately before/after a range is a new contribution.
    let mixed = false;
    if (origin !== 'unknown' && toB > fromB) {
      for (let i = index; i < ranges.length && ranges[i].from < toA; i++) {
        const range = ranges[i];
        if (range.to > fromA && (range.origin === 'mixed' || range.origin !== origin)) {
          mixed = true;
          break;
        }
      }
      if (fromA === toA) {
        const range = ranges[index];
        mixed = !!range && range.from < fromA && fromA < range.to && (range.origin === 'mixed' || range.origin !== origin);
      }
      append(result, fromB, toB, mixed ? 'mixed' : origin);
    }
    while (index < ranges.length && ranges[index].to <= toA) index++;
    cursor = toA;
    offset = toB - toA;
  }, true);
  copyUntil(changes.length);
  // Bound both durable metadata and history. Unknown is safer than a partial
  // or wrongly aligned map if the document becomes extremely fragmented.
  return result.length <= MAX_PROVENANCE_RANGES ? result : [];
}

/** Only the old labels actually deleted/replaced by a transaction need saving in history. */
function removedRanges(ranges: readonly ProvenanceRange[], changes: ChangeDesc) {
  const removed: ProvenanceRange[] = [];
  let index = 0;
  changes.iterChangedRanges((from, to) => {
    while (index < ranges.length && ranges[index].to <= from) index++;
    for (let i = index; i < ranges.length && ranges[i].from < to; i++) {
      const range = ranges[i];
      append(removed, Math.max(from, range.from), Math.min(to, range.to), range.origin);
    }
  }, true);
  return removed.length <= MAX_PROVENANCE_RANGES ? removed : [];
}

/** Merge labels with restoration ranges taking precedence. Both inputs are sorted and disjoint. */
function restoreRanges(base: readonly ProvenanceRange[], restored: readonly ProvenanceRange[]): readonly ProvenanceRange[] {
  const result: ProvenanceRange[] = [];
  let i = 0;
  let cursor = 0;
  for (const overlay of restored) {
    while (i < base.length && base[i].from < overlay.from) {
      const range = base[i];
      append(result, Math.max(range.from, cursor), Math.min(range.to, overlay.from), range.origin);
      if (range.to > overlay.from) break;
      i++;
    }
    append(result, overlay.from, overlay.to, overlay.origin);
    while (i < base.length && base[i].to <= overlay.to) i++;
    cursor = overlay.to;
  }
  while (i < base.length) {
    const range = base[i++];
    append(result, Math.max(range.from, cursor), range.to, range.origin);
  }
  return result.length <= MAX_PROVENANCE_RANGES ? result : [];
}

// Non-history document replacements (e.g. a controlled-value refresh) have
// independent provenance. Do not allow historical labels to reappear across
// them even if CodeMirror remaps prior undo entries to the new document.
const historyEpoch = StateField.define<number>({
  create: () => 0,
  update: (epoch, tr) => tr.docChanged && tr.annotation(Transaction.addToHistory) === false ? epoch + 1 : epoch,
});

type Restore = {epoch: number; ranges: readonly ProvenanceRange[]};
const restoreProvenance = StateEffect.define<Restore>({
  map(value, changes) {
    if (value.ranges.some(r => r.to > changes.length)) return undefined;
    const ranges = mapProvenance(value.ranges, changes, 'unknown');
    return ranges.length ? {...value, ranges} : undefined;
  },
});

export const writingProvenance = StateField.define<readonly ProvenanceRange[]>({
  create: () => [],
  update(ranges, tr) {
    if (!tr.docChanged) return ranges;
    const historical = tr.isUserEvent('undo') || tr.isUserEvent('redo');
    const origin = historical ? 'unknown' : tr.annotation(provenanceInput) ?? (tr.isUserEvent('input.type') ? 'human' : 'unknown');
    let result = mapProvenance(ranges, tr.changes, origin);
    const epoch = tr.startState.field(historyEpoch, false);
    for (const effect of tr.effects) {
      if (historical && effect.is(restoreProvenance) && effect.value.epoch === epoch && effect.value.ranges.every(r => r.to <= tr.newDoc.length)) {
        result = restoreRanges(result, effect.value.ranges);
      }
    }
    return result;
  },
});

export const provenanceHistory = [
  historyEpoch,
  invertedEffects.of(tr => {
    if (!tr.docChanged) return [];
    const ranges = removedRanges(tr.startState.field(writingProvenance), tr.changes);
    return ranges.length ? [restoreProvenance.of({epoch: tr.startState.field(historyEpoch), ranges})] : [];
  }),
];

const labels: Record<WritingOrigin, string> = {human: '手动输入', ai: 'AI 生成', mixed: '人机共同编辑'};
const marks = Object.fromEntries(Object.entries(labels).map(([origin, title]) => [
  origin, Decoration.mark({class: 'cm-provenance-' + origin, attributes: {title}}),
])) as Record<WritingOrigin, ReturnType<typeof Decoration.mark>>;

export const provenanceDecorations = EditorView.decorations.compute([writingProvenance], state =>
  Decoration.set(state.field(writingProvenance).map(r => marks[r.origin].range(r.from, r.to))));
