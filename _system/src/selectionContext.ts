export interface EditSelection { projectId: string; path: string; from: number; to: number; text: string; documentText: string }

export function replaceSelectedText(current: string, selection: EditSelection, replacement: string): string {
  if (!Number.isSafeInteger(selection.from) || !Number.isSafeInteger(selection.to) || selection.from < 0 || selection.to < selection.from || selection.to > current.length) throw new Error('选区范围无效，请重新选择。');
  if (current !== selection.documentText || current.slice(selection.from, selection.to) !== selection.text) throw new Error('源码已发生变化，已保留建议。请重新选择片段，避免覆盖后续修改。');
  return current.slice(0, selection.from) + replacement + current.slice(selection.to);
}

export type WritingQuote = { id: number; projectId: string } & (
  { source: 'source'; selection: EditSelection } |
  { source: 'file'; path: string; content?: string } |
  { source: 'pdf'; text: string; buildId?: string; page?: number }
);

export function menuPosition(x: number, y: number, width: number, height: number) {
  return { left: Math.max(8, Math.min(x, width - 268)), top: Math.max(8, Math.min(y, height - 104)) };
}

export function quoteReference(quote: WritingQuote): { path: string; content: string } {
  if (quote.source === 'source') return { path: quote.selection.path, content: quote.selection.text };
  if (quote.source === 'file') return { path: quote.path, content: quote.content ?? '项目文件：' + quote.path };
  const location = [quote.buildId && `构建 ${quote.buildId}`, quote.page && `第 ${quote.page} 页`].filter(Boolean).join(' · ');
  return { path: `PDF 只读参考${location ? ` · ${location}` : ''}`, content: quote.text };
}
