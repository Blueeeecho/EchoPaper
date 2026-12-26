import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {PDFDocument} from 'pdf-lib';

// Run separately from node:test. No workbench, external assets or network are required.
test.use({viewport:{width:1440,height:900},channel:process.env.PLAYWRIGHT_CHANNEL});
test('dragging past a visible period selects the complete line without painting duplicate text',async({page})=>{
 const sentence='A change in retrieval order does not imply causality.';
 const pdf=await PDFDocument.create();
 pdf.addPage([530,660]);
 pdf.addPage([530,660]).drawText(sentence,{x:32,y:518,size:12});
 const bundle=await build({
  bundle:true,write:false,format:'esm',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
  stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
   import {createRoot} from 'react-dom/client';
   import {getDocument} from 'pdfjs-dist';
   import 'pdfjs-dist/build/pdf.worker.mjs';
   import {PdfPage} from './src/academic/ContinuousPdf';
   const pdf=await getDocument({data:Uint8Array.from(atob('${await pdf.saveAsBase64()}'),c=>c.charCodeAt(0))}).promise;
   createRoot(document.querySelector('main')).render(<PdfPage pdf={pdf} number={2} zoom={940/530} visible onLayout={()=>{}}/>);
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
 // Canvas painting and text extraction finish independently. Match the ink, not the DOM box.
 const bounds=await page.waitForFunction(()=>{
  const canvas=document.querySelector<HTMLCanvasElement>('.resource-reader-page canvas');
  if(!canvas)return;
  const rect=canvas.getBoundingClientRect(),{width,height}=canvas;
  const pixels=canvas.getContext('2d')!.getImageData(0,0,width,height).data;
  let left=width,right=0,top=height,bottom=0;
  for(let i=0;i<pixels.length;i+=4){
   if(!pixels[i+3]||pixels[i]>127)continue;
   const x=(i/4)%width,row=Math.floor(i/4/width);
   left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,row);bottom=Math.max(bottom,row);
  }
  if(right>left)return {start:rect.left+left*rect.width/width,end:rect.left+right*rect.width/width+4,y:rect.top+(top+bottom)/2*rect.height/height};
 });
 const {start,end,y}=(await bounds.jsonValue())!;
 async function drag(from:number,to:number){
  await page.evaluate(()=>getSelection()?.removeAllRanges());
  await page.mouse.move(from,y);await page.mouse.down();await page.mouse.move(to,y,{steps:15});await page.mouse.up();
  return page.evaluate(()=>getSelection()?.toString().trim());
 }
 expect(await drag(start,end)).toBe(sentence);
 expect(await line.evaluate(el=>getComputedStyle(el,'::selection').color)).toBe('rgba(0, 0, 0, 0)');
 expect(await drag(end,start)).toBe(sentence);
 const partial=await drag(start,(start+end)/2);
 expect(partial).toMatch(/^A change in retrieval/);
 expect(partial).not.toContain('causality');
});
