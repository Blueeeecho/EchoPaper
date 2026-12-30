import {useEffect, useRef, useState} from 'react';
import type {RenderTask} from 'pdfjs-dist';
import {ChevronLeft, ChevronRight, ImageOff} from 'lucide-react';
import type {HeroFigureMeta} from '../../shared/literature-types';
import type {Resource} from '../../shared/workspace-types';
import {pdfRegionBounds} from './pdfRegion';
import type {acquirePdf} from './readingPdf';

type FigureProps = {
  figure: HeroFigureMeta;
  resource: Resource;
  src: string;
};

// Only the enlarged view requests the PDF. The versioned raw endpoint also rejects
// stale coordinates if the document changed since its layout was extracted.
function EnlargedFigure({resource,figure,src}: FigureProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ready,setReady] = useState(false);
  const [resize,setResize] = useState(0);
  const [failed,setFailed] = useState(false);
  const [cacheSize,setCacheSize] = useState('');
  const [broken,setBroken] = useState(false);
  const canRender = !resource.missing && /\.pdf$/i.test(resource.name) && !!figure.sourceHash &&
    (!resource.hash || resource.hash === figure.sourceHash) && !!figure.rect && !!figure.pageWidth && !!figure.pageHeight;

  // Re-render from the original page after resizing instead of stretching a phone-sized bitmap.
  useEffect(() => {
    if (!canRender) return;
    let timer: number | undefined;
    const onResize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setResize(n => n + 1), 150);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', onResize);
    };
  }, [canRender]);

  useEffect(() => {
    const node = canvas.current;
    if (!canRender || !node) return;
    let cancelled = false;
    let lease: ReturnType<typeof acquirePdf> | undefined;
    let render: RenderTask | undefined;
    async function draw(target: HTMLCanvasElement) {
      const {acquirePdf} = await import('./readingPdf');
      if (cancelled) return;
      lease = acquirePdf('/api/workspace/resources/' + encodeURIComponent(resource.id) +
        '/raw?sourceHash=' + encodeURIComponent(figure.sourceHash), true);
      const document = await lease.promise;
      if (cancelled) return;
      const page = await document.getPage(figure.page);
      if (cancelled) return;
      const bounds = pdfRegionBounds(figure,page.getViewport({scale:1}));
      if (!bounds) throw Error('Invalid figure region');
      const {width,height,x,y} = bounds;
      const dpr = window.devicePixelRatio || 1;
      const scale = Math.min(target.clientWidth * dpr / width, target.clientHeight * dpr / height,
        4096 / Math.max(width,height), Math.sqrt(6_000_000 / (width * height)));
      if (!Number.isFinite(scale) || scale <= 0) throw Error('Invalid display size');
      target.width = Math.ceil(width * scale);
      target.height = Math.ceil(height * scale);
      render = page.render({canvas:target, viewport:page.getViewport({scale}),
        transform:[1,0,0,1,-x*scale,-y*scale], background:'#fff'});
      await render.promise;
      if (!cancelled) { setFailed(false); setReady(true); }
    }
    void draw(node).catch(() => {
      if (!cancelled) { setReady(false); setFailed(true); }
    });
    return () => {
      cancelled = true;
      render?.cancel();
      lease?.release();
    };
  }, [resource.id, figure, canRender, resize]);

  const pending = canRender && !failed && !ready;
  return <div className="paper-figure-enlarged">
    <div className="paper-figure-media">
      {!ready && !broken && <img src={src} alt={figure.caption} onError={()=>setBroken(true)}
        onLoad={e=>setCacheSize(e.currentTarget.naturalWidth+' × '+e.currentTarget.naturalHeight)}/>}
      {!ready && broken && <span className="paper-figure-unavailable"><ImageOff size={18}/>{pending?'正在读取 PDF…':'插图加载失败'}</span>}
      {canRender && <canvas ref={canvas} role="img" aria-label={figure.caption} aria-hidden={!ready}/>}
    </div>
    <small role="status">{ready ? 'PDF 原页渲染' : pending ? '正在读取 PDF 原页…' :
      broken ? '可切换其他插图或定位到原文' : '缓存插图' + (cacheSize ? ' · '+cacheSize+' 像素' : '')}</small>
  </div>;
}

function Preview({src,figure,onOpen}: Pick<FigureProps,'src'|'figure'> & {onOpen:()=>void}) {
  const [broken,setBroken] = useState(false);
  return <button type="button" className="paper-card-hero-trigger" onClick={onOpen}
    aria-label="放大查看插图" title="点击放大查看插图">
    {broken ? <span className="paper-figure-unavailable"><ImageOff size={18}/>预览加载失败，点击查看大图</span>
      : <img src={src} alt={figure.caption} onError={()=>setBroken(true)}/>}
  </button>;
}

export default function CardFigure({onStep,onOpen,...props}: FigureProps & {
  onStep?: (delta:number)=>void;
  onOpen?: ()=>void;
}) {
  const label = onOpen ? '插图' : '';
  const key = props.src + ':' + props.figure.sourceHash;
  return <div className={'paper-figure-stage' + (onStep?' has-pages':'')}>
    {onStep && <button type="button" className="paper-figure-step" aria-label={'上一张'+label} title="上一张"
      onClick={()=>onStep(-1)}><ChevronLeft aria-hidden="true"/></button>}
    {onOpen ? <Preview key={key} src={props.src} figure={props.figure} onOpen={onOpen}/>
      : <EnlargedFigure key={key} {...props}/>}
    {onStep && <button type="button" className="paper-figure-step" aria-label={'下一张'+label} title="下一张"
      onClick={()=>onStep(1)}><ChevronRight aria-hidden="true"/></button>}
  </div>;
}
