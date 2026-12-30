/** Keep HiDPI detail without allocating an unbounded canvas for large or zoomed pages. */
export function pdfRasterScale(width: number, height: number, desired: number): number {
  return Math.min(desired, 4096 / Math.max(width, height), Math.sqrt(5_000_000 / (width * height)));
}

type VisibilityGroup = {observer: IntersectionObserver; targets: Map<Element, (visible: boolean) => void>};
const groups = new WeakMap<Element | Document, Map<number, VisibilityGroup>>();

/** Reuse the observer for pages which share a scrolling container and prefetch distance. */
export function observePdfVisibility(element: Element, root: Element | null, margin: number, callback: (visible: boolean) => void) {
  const key = root ?? element.ownerDocument;
  let byMargin = groups.get(key);
  if (!byMargin) groups.set(key, byMargin = new Map());
  let group = byMargin.get(margin);
  if (!group) {
    const targets = new Map<Element, (visible: boolean) => void>();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) targets.get(entry.target)?.(entry.isIntersecting);
    }, {root, rootMargin: `${margin}px 0px`});
    group = {observer, targets};
    byMargin.set(margin, group);
  }
  const {observer, targets} = group;
  targets.set(element, callback);
  observer.observe(element);
  return () => {
    observer.unobserve(element);
    targets.delete(element);
    if (!targets.size) {
      observer.disconnect();
      byMargin.delete(margin);
    }
  };
}
