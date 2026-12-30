import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {degrees,PDFDocument} from 'pdf-lib';

// Run separately from node:test. The browser loads an in-memory PDF without a workbench or network.
test.use({viewport:{width:1440,height:900},deviceScaleFactor:2,channel:process.env.PLAYWRIGHT_CHANNEL});
for(const rotation of [0,90])test(`a ${rotation}° PDF selects the visible text with no second layer of ink`,async({page})=>{
 const sentence='A change in retrieval order does not imply causality.';
 const pdf=await PDFDocument.create();
 pdf.addPage([530,660]);
 const source=pdf.addPage([530,660]);
 source.setRotation(degrees(rotation));
 source.drawText(sentence,{x:32,y:518,size:12});
 const bundle=await build({
  bundle:true,write:false,format:'esm',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
  stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
   import {createRoot} from 'react-dom/client';
   import {getDocument} from 'pdfjs-dist';
   import 'pdfjs-dist/build/pdf.worker.mjs';
   import {PdfPage} from './src/academic/ContinuousPdf';
   const pdf=await getDocument({data:Uint8Array.from(atob('${await pdf.saveAsBase64()}'),c=>c.charCodeAt(0))}).promise;
   createRoot(document.querySelector('main')).render(<PdfPage pdf={pdf} number={2} zoom={940/530}
    estimate={{width:530,height:660}} container={{current:null}}/>);
  `},
 });
 await page.route('**/*',route=>route.abort());
 await page.setContent('<html lang="zh-CN"><body><main class="reader-source"></main></body></html>');
 for(const path of ['src/styles/tokens.css','src/styles/base.css','node_modules/pdfjs-dist/web/pdf_viewer.css','src/academic/resource-reader.css']){
  await page.addStyleTag({path});
 }
 await page.addScriptTag({type:'module',content:bundle.outputFiles[0].text});
 const line=page.locator('.textLayer span');
 await expect(line).toHaveText(sentence);
 // Follow the real canvas ink, independently of a potentially misaligned DOM selection layer.
 const {start,end,cross}=await page.locator('canvas[data-ready=true]').evaluate((canvas,rotation)=>{
  if(!(canvas instanceof HTMLCanvasElement))throw Error('PDF canvas missing');
  const rect=canvas.getBoundingClientRect(),{width,height}=canvas;
  const pixels=canvas.getContext('2d')!.getImageData(0,0,width,height).data;
  let left=width,right=0,top=height,bottom=0;
  for(let i=0;i<pixels.length;i+=4){
   if(!pixels[i+3]||pixels[i]>127)continue;
   const x=(i/4)%width,row=Math.floor(i/4/width);
   left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,row);bottom=Math.max(bottom,row);
  }
  return rotation===90
   ?{start:rect.top+top*rect.height/height,end:rect.top+bottom*rect.height/height+4,cross:rect.left+(left+right)/2*rect.width/width}
   :{start:rect.left+left*rect.width/width,end:rect.left+right*rect.width/width+4,cross:rect.top+(top+bottom)/2*rect.height/height};
 },rotation);
 expect(await page.locator('canvas[data-ready=true]').evaluate(canvas=>(canvas as HTMLCanvasElement).width/canvas.getBoundingClientRect().width)).toBeCloseTo(2,2);
 async function drag(from:number,to:number){
  await page.evaluate(()=>getSelection()?.removeAllRanges());
  const move=(along:number,steps?:number)=>rotation===90?page.mouse.move(cross,along,{steps}):page.mouse.move(along,cross,{steps});
  await move(from);await page.mouse.down();await move(to,15);await page.mouse.up();
  return page.evaluate(()=>getSelection()?.toString().trim());
 }
 expect(await drag(start,end)).toBe(sentence);
 expect(await line.evaluate(el=>getComputedStyle(el,'::selection').color)).toBe('rgba(0, 0, 0, 0)');
 expect(await drag(end,start)).toBe(sentence);
 const partial=await drag(start,(start+end)/2);
 expect(partial).toMatch(/^A change in retrieval/);
 expect(partial).not.toContain('causality');
});
