/** Rename only the entry or descendants, never a sibling with a matching prefix. */
export function renamedPath(value: string, from: string, to: string) {
  return value === from || value.startsWith(from + '/') ? to + value.slice(from.length) : value;
}

export function managedEntry(value: string) {
  const name = value.toLowerCase();
  return /^(?:manuscript|literature|notes|reviews)$/.test(name)
    || /^(?:project\.json|build|submissions|notes\/(?:agent-runs|ai-conversations\.json|pdf-annotations\.json|research-basis\.md))(?:\/|$)/.test(name)
    || /^reviews\/[^/]+(?:\/(?:round\.json|response(?:\/responses\.tex)?))?$/.test(name)
    || name.split('/').some(segment => segment.startsWith('.') || segment === 'build' || segment === 'submissions');
}

export function invalidEntryName(name: string) {
  if (!name.trim() || name.startsWith('.') || name !== name.trim() || name.endsWith('.')
    || /[\\/:*?"<>|\u0000-\u001F]/.test(name)) return '请输入单个名称，不能包含路径、隐藏前缀或无效字符。';
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) return '此名称为系统保留名称。';
  if (new TextEncoder().encode(name).length > 255) return '名称过长，请缩短后重试。';
  return '';
}
