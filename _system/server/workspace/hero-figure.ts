import type { DocumentLayout, LayoutElement } from '../../shared/bilingual.ts';
import type { HeroFigureMeta } from '../../shared/literature-types.ts';

const HERO_CAPTION_STRONG = /\b(?:system\s+overview|system\s+architecture|overall\s+(?:architecture|framework|pipeline|workflow)|framework\s+overview|architecture\s+overview|method\s+overview|model\s+architecture|overview\s+of|pipeline\s+of|workflow\s+of)\b|总体架构|系统架构|整体框架|方法框架|框架总览|系统总览|流程图/i;
const HERO_CAPTION_MEDIUM = /\b(?:architecture|framework|overview|pipeline|workflow|diagram|schematic|illustration|paradigm|structure|mechanism|design)\b|架构|框架|总览|流程|示意|机制/i;
const HERO_CAPTION_PENALTY = /\b(?:ablation|sensitivity|hyperparameter|confusion\s+matrix|t-sne|umap|loss\s+curve|convergence|distribution|histogram|error\s+analysis|case\s+study|qualitative\s+examples?|top-?1\s+accuracy|accuracy\s+(?:of|on|vs)|performance\s+comparison|benchmark\s+results?|scaling\s+law|bar\s+chart|box\s+plot|scatter\s+plot|latency\s+vs|throughput\s+vs)\b|消融|敏感性|超参数|混淆矩阵|误差分析|准确率|性能对比|实验结果/i;

/** Clean arXiv/OCR caption artifacts such as duplicated inline math tokens and excessive spacing. */
export function cleanFigureCaption(raw: string): string {
  return raw
    .replace(/\r?\n/g, ' ')
    .replace(/\$\$\s*/g, '$')
    .replace(/\$\s*([^$]{1,40}?)\s*\$\s*\1\b/g, '$$$1$$')
    .replace(/([A-Za-z])_\{([A-Za-z0-9]+)\}\s*\1_\2/g, '$1_{$2}')
    .replace(/\s+/g, ' ')
    .trim();
}

function rectArea(rect?: number[]): number {
  if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isFinite)) return 0;
  return Math.max(0, rect[2]) * Math.max(0, rect[3]);
}

function nearestCaption(elements: readonly LayoutElement[], index: number): string {
  const target = elements[index];
  const rect = target.position;
  let best = '';
  let bestDist = Infinity;

  for (let i = Math.max(0, index - 3); i < Math.min(elements.length, index + 4); i++) {
    if (i === index) continue;
    const el = elements[i];
    const type = (el.type || '').trim();
    const text = (el.text || '').trim();
    if (!text) continue;
    const isCap = type === 'image_caption' || type === 'caption' || /^(?:fig(?:ure)?\.?\s*\d+|图\s*\d+)/i.test(text);
    if (!isCap) continue;
    if (rect && Array.isArray(el.position) && el.position.length === 4) {
      const dx = (rect[0] + rect[2] / 2) - (el.position[0] + el.position[2] / 2);
      const dy = Math.min(
        Math.abs((rect[1] + rect[3]) - el.position[1]),
        Math.abs(rect[1] - (el.position[1] + el.position[3])),
      );
      const dist = dy * 2 + Math.abs(dx) * 0.5;
      if (dist < bestDist) { bestDist = dist; best = text; }
    } else {
      const dist = Math.abs(i - index) * 100;
      if (dist < bestDist) { bestDist = dist; best = text; }
    }
  }
  return cleanFigureCaption(best);
}

export interface ExtractedHeroFigure {
  meta: HeroFigureMeta;
  /** Display only. Keep the historical excerpt for figure ranking and generated notes. */
  fullCaption?: string;
  dataUrl?: string;
}

/**
 * Paper-Bridge-inspired heuristic: extract candidate figures from pages 1-12 of an already-parsed
 * DocumentLayout, ranked so the core system/method framework diagram comes first.
 */
export function extractPaperFigures(layout: DocumentLayout | null | undefined, maxFigures = 12): ExtractedHeroFigure[] {
  if (!layout?.pages?.length) return [];
  const pages = [...layout.pages].sort((a, b) => (a.page_num ?? 0) - (b.page_num ?? 0));
  const oneBased = pages.some(p => p.page_num === 1) && !pages.some(p => p.page_num === 0);

  const imageMap = new Map<string, string>();
  for (const page of pages) {
    for (const img of page.images || []) {
      if (img.layout_id && img.data_url) imageMap.set(img.layout_id, img.data_url);
    }
  }

  const scored: Array<{ score: number; pageNo: number; idx: number; result: ExtractedHeroFigure }> = [];

  for (const [pageIdx, page] of pages.slice(0, 12).entries()) {
    const pageNo = (page.page_num === undefined ? pageIdx : Number(page.page_num) - (oneBased ? 1 : 0)) + 1;
    const elements = page.layouts || [];
    const pageArea = (page.meta?.page_width || 1000) * (page.meta?.page_height || 1400);

    for (let i = 0; i < elements.length; i++) {
      const el = elements[i];
      const kind = (el.type || '').trim();
      if (kind !== 'image' && kind !== 'chart') continue;
      const layoutId = el.layout_id || `p${pageNo}-fig-${i}`;
      const dataUrl = imageMap.get(layoutId);
      const fullCaption = nearestCaption(elements, i);
      const caption = fullCaption.slice(0, 600);
      const areaRatio = pageArea > 0 ? rectArea(el.position) / pageArea : 0;
      // Skip tiny logos / icons
      if (areaRatio > 0 && areaRatio < 0.025 && !caption) continue;

      let score = 0;
      const strongCaption = HERO_CAPTION_STRONG.test(caption);
      const mediumCaption = !strongCaption && HERO_CAPTION_MEDIUM.test(caption);
      if (strongCaption) score += 65;
      else if (mediumCaption) score += 38;
      if (kind === 'image') score += 18;
      else if (!strongCaption && !mediumCaption) score -= 14;
      if (/^(?:fig(?:ure)?\.?\s*[12]\b|图\s*[12]\b)/i.test(caption)) score += 14;
      else if (/^(?:fig(?:ure)?\.?\s*[34]\b|图\s*[34]\b)/i.test(caption)) score += 9;
      else if (caption) score += 5;
      if (HERO_CAPTION_PENALTY.test(caption)) score -= 30;
      if (pageNo <= 2) score += 12;
      else if (pageNo <= 4) score += 9;
      else if (pageNo <= 6) score += 4;
      if (dataUrl) score += 12;
      score += Math.min(20, Math.round(areaRatio * 100));

      const rect = Array.isArray(el.position) && el.position.length === 4 && el.position.every(Number.isFinite)
        ? el.position as [number, number, number, number]
        : undefined;
      scored.push({
        score,
        pageNo,
        idx: i,
        result: {
          meta: {
            layoutId,
            page: pageNo,
            caption: caption || `Figure on page ${pageNo}`,
            ...(rect ? { rect } : {}),
            ...(page.meta?.page_width && page.meta?.page_height
              ? { pageWidth: page.meta.page_width, pageHeight: page.meta.page_height }
              : {}),
            sourceHash: layout.sourceHash,
            hasImage: !!dataUrl,
          },
          ...(fullCaption.length > caption.length ? {fullCaption} : {}),
          dataUrl,
        },
      });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.pageNo - b.pageNo || a.idx - b.idx);
  return scored.slice(0, maxFigures).map(item => item.result);
}

/** Pick the single best framework / system overview figure from an already-parsed DocumentLayout. */
export function extractHeroFigure(layout: DocumentLayout | null | undefined): ExtractedHeroFigure | undefined {
  return extractPaperFigures(layout, 1)[0];
}

export function decodeImageDataUrl(dataUrl: string): { mimeType: string; bytes: Buffer } | undefined {
  const match = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
  if (!match) return undefined;
  const mimeType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  return { mimeType, bytes: Buffer.from(match[2], 'base64') };
}
