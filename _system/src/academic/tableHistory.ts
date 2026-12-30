import {invertedEffects} from '@codemirror/commands';
import {StateEffect, StateField} from '@codemirror/state';
import type {TableLayoutSnapshot} from './tableSizing';

type Change = {slot: number; before: TableLayoutSnapshot; after: TableLayoutSnapshot};
export const tableChange = StateEffect.define<Change>();
// Only the transaction which changes the shape of the table carries its layout.
// A subsequent keystroke, selection or save cannot reapply an old layout.
export const tableLayoutChange = StateField.define<Change | undefined>({
  create: () => undefined,
  update: (_, tr) => tr.effects.find(effect => effect.is(tableChange))?.value
});
export const tableHistory = [
  tableLayoutChange,
  invertedEffects.of(tr => tr.effects.flatMap(effect => {
    if (!effect.is(tableChange)) return [];
    const {slot, before, after} = effect.value;
    return [tableChange.of({slot, before: after, after: before})];
  }))
];

export function reorderedLayout(before: TableLayoutSnapshot, axis: 'rows' | 'columns', order: (number | null)[]) {
  const hiddenKey = axis === 'rows' ? 'hiddenRows' : 'hiddenColumns';
  const hidden = new Set(before[hiddenKey]);
  const keepHidden: number[] = [];
  const values = order.map((old, index) => {
    if (old === null) return 0;
    if (hidden.has(old)) keepHidden.push(index);
    return before[axis][old] ?? 0;
  });
  return {...before, [axis]: values, [hiddenKey]: keepHidden};
}
