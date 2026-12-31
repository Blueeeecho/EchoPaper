/** New records mark manually edited paragraphs. Read old span labels without rewriting the saved file. */
export type WritingOrigin = 'edited' | 'human' | 'ai' | 'mixed';
export interface ProvenanceRange {
  from: number;
  to: number;
  origin: WritingOrigin;
}

export const MAX_PROVENANCE_RANGES = 10_000;

export function isWritingOrigin(value: unknown): value is WritingOrigin {
  return value === 'edited' || value === 'human' || value === 'ai' || value === 'mixed';
}

/** Validate untrusted metadata as one unit. Never salvage ambiguous offsets. */
export function validateProvenance(value: unknown, length: number): ProvenanceRange[] | null {
  if (!Number.isSafeInteger(length) || length < 0 || !Array.isArray(value) || value.length > MAX_PROVENANCE_RANGES) return null;
  const result: ProvenanceRange[] = [];
  let previousEnd = 0;
  for (const item of value) {
    if (!item || typeof item !== 'object') return null;
    const {from, to, origin} = item;
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < previousEnd || to <= from || to > length || !isWritingOrigin(origin)) return null;
    const previous = result.at(-1);
    if (previous && previous.to === from && previous.origin === origin) previous.to = to;
    else result.push({from, to, origin});
    previousEnd = to;
  }
  return result;
}
