import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import type { PresentationBlock, PresentationCheck, PresentationDocument, PresentationSlide } from '../../shared/presentation-types';

const require = createRequire(import.meta.url);
let canvasMod: typeof import('@napi-rs/canvas') | undefined;
let measureCtx: ReturnType<ReturnType<typeof import('@napi-rs/canvas')['createCanvas']>['getContext']> | undefined;
function getCanvas() { return (canvasMod ??= require('@napi-rs/canvas')); }
function getMeasureCtx() { return (measureCtx ??= getCanvas().createCanvas(1, 1).getContext('2d')); }

export const C={green:'006D39',dark:'16342B',muted:'597068',line:'DCE7E0',soft:'F2F7F3',white:'FFFFFF'};
export const W=1280,H=720;
export type LayoutItem={kind:'text';x:number;y:number;w:number;h:number;text:string;fontSize:number;color:string;bold?:boolean;align?:'left'|'center'|'right'}|{kind:'rect'|'arrow';x:number;y:number;w:number;h:number;fill:string}|{kind:'table';x:number;y:number;w:number;h:number;rows:string[][];rowHeights:number[];fontSize:number}|{kind:'image';x:number;y:number;w:number;h:number;assetId:string;caption?:string}|{kind:'chart';x:number;y:number;w:number;h:number;labels:string[];series:{name:string;values:number[]}[]};
export interface SlideLayout {slideId:string;kind:'cover'|'contents'|'body'|'thanks';section:string;items:LayoutItem[];checks:PresentationCheck[]}
export class LayoutOverflowError extends Error { readonly statusCode=422;checks:PresentationCheck[];constructor(message:string,slide:number){super(message);this.checks=[{code:'overflow',status:'failed',message,slide}];} }
const requiredFonts=['隶书','Times New Roman'] as const;
export class MissingPresentationFontsError extends Error {
 readonly statusCode=422;
 get extra(){return {code:'presentation_fonts_missing',missingFonts:this.missingFonts};}
 constructor(public readonly missingFonts: readonly string[]) {
  super(`生成环境缺少字体：${missingFonts.join('、')}。请安装所列字体后重启 EchoPaper，再使用模板预览或导出；不会静默替换。`);
 }
}
let fontsInitialized=false;
export function ensureFonts(){const {GlobalFonts}=getCanvas();if(!fontsInitialized){const candidates=[path.join(os.homedir(),'Library/Fonts/隶书.ttf'),'/Library/Fonts/隶书.ttf'];for(const file of candidates)if(fs.existsSync(file)){GlobalFonts.registerFromPath(file,'隶书');break;}for(const suffix of['',' Bold',' Italic',' Bold Italic']){const file=`/System/Library/Fonts/Supplemental/Times New Roman${suffix}.ttf`;if(fs.existsSync(file))GlobalFonts.registerFromPath(file,'Times New Roman');}fontsInitialized=true;}const missing=requiredFonts.filter(font=>!GlobalFonts.has(font));if(missing.length)throw new MissingPresentationFontsError(missing);}
export function fontFor(text:string){return /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(text)?'隶书':'Times New Roman';}
export function measure(text:string,size:number,bold=false){const ctx=getMeasureCtx();let width=0;for(const part of text.match(/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]+|[^\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]+/gu)??[]){ctx.font=`${bold?'bold ':''}${size}px "${fontFor(part)}"`;width+=ctx.measureText(part).width;}return width;}
export function wrapText(text:string,width:number,size:number,bold=false){const lines:string[]=[];for(const paragraph of text.split('\n')){let line='';const tokens=paragraph.match(/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]|[^\s\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]+|\s+/gu)??[''];for(const token of tokens){if(measure(token,size,bold)>width){for(const char of token){if(line&&measure(line+char,size,bold)>width){lines.push(line.trimEnd());line='';}line+=char;}}else if(line&&measure(line+token,size,bold)>width){lines.push(line.trimEnd());line=token.trimStart();}else line+=token;}lines.push(line.trimEnd());}return lines;}
function addText(items:LayoutItem[],text:string,x:number,y:number,w:number,h:number,size:number,slide:number,options:{bold?:boolean;color?:string;align?:'left'|'center'|'right';min?:number}={}){if(!text)return;let fontSize=size,lines=wrapText(text,w,fontSize,options.bold);while(lines.length*fontSize*1.23>h&&fontSize>(options.min??size)){fontSize-=.5;lines=wrapText(text,w,fontSize,options.bold);}if(lines.length*fontSize*1.23>h+.2)throw new LayoutOverflowError(`第 ${slide} 页文字超出可用区域，需缩短或拆成续页：${text.slice(0,65)}`,slide);for(const [i,line]of lines.entries())items.push({kind:'text',text:line,x,y:y+i*fontSize*1.23,w,h:fontSize*1.23,fontSize,color:options.color??C.dark,...(options.bold?{bold:true}:{}),...(options.align?{align:options.align}:{})});}
const languageTexts=(doc:PresentationDocument,zh?:string,en?:string,verbatim=false)=>verbatim?[zh||en||'']:doc.language==='en'?[en||zh||'']:doc.language==='zh'?[zh||en||'']:[zh||'',en||''].filter(Boolean);
function blockText(doc:PresentationDocument,b:PresentationBlock){return languageTexts(doc,b.text,b.textEn,b.type==='case'&&doc.preserveExamples||b.verbatim).join('\n');}
const tableHeights=(rows:string[][],width:number)=>rows.map((row,r)=>Math.max(1,...row.map(cell=>wrapText(cell,width/Math.max(row.length,1)-24,25,r===0).length))*32+20);
const captionHeight=(caption:string|undefined,width:number)=>caption?wrapText(caption,width,18).length*18*1.23+6:0;
function naturalHeight(doc:PresentationDocument,b:PresentationBlock,width:number){const heading=languageTexts(doc,b.title,b.titleEn).filter(Boolean).reduce((sum,t)=>sum+wrapText(t,width,32,true).length*39.36+5,0)+captionHeight(b.caption,width);if(b.type==='table'){const rows=[...(b.headers?[b.headers]:[]),...(b.rows??[])];return heading+tableHeights(rows,width).reduce((a,b)=>a+b,0);}if(b.type==='image'||b.type==='chart')return heading+180;if(b.type==='steps')return heading+Math.max(100,...(b.steps??[]).map(s=>wrapText(s.title+'\n'+(s.text??''),Math.max(120,width/(b.steps?.length||1)-32),26).length*32+30));return heading+Math.max(36,wrapText(blockText(doc,b),width-28,27).length*34)+18;}
function drawBlock(items:LayoutItem[],doc:PresentationDocument,b:PresentationBlock,x:number,y:number,w:number,h:number,slide:number){
 const titles=languageTexts(doc,b.title,b.titleEn).filter(Boolean);for(const title of titles){const titleH=wrapText(title,w,32,true).length*39.36;addText(items,title,x,y,w,titleH,32,slide,{bold:true,color:C.green});y+=titleH+5;h-=titleH+5;}
 if(b.caption){const height=captionHeight(b.caption,w);if(height>=h)throw new LayoutOverflowError(`第 ${slide} 页图注超出可用区域，请缩短或拆页。`,slide);h-=height;addText(items,b.caption,x,y+h+6,w,height-6,18,slide,{color:C.muted});}
 if(b.type==='table'){const rows=[...(b.headers?[b.headers]:[]),...(b.rows??[])];if(!rows.length||rows.some(row=>!row.length))throw new LayoutOverflowError(`第 ${slide} 页表格没有数据，请补充或删除该内容块。`,slide);const rowHeights=tableHeights(rows,w);if(rowHeights.reduce((a,b)=>a+b,0)>h+1)throw new LayoutOverflowError(`第 ${slide} 页表格超出页面，请拆成续页。`,slide);items.push({kind:'table',x,y,w,h:rowHeights.reduce((a,b)=>a+b,0),rows,rowHeights,fontSize:25});return;}
 if(b.type==='chart'){items.push({kind:'chart',x,y,w,h,labels:b.labels??[],series:b.series??[]});return;}
 if(b.type==='image'){if(!b.assetId)throw new LayoutOverflowError(`第 ${slide} 页图片尚未关联已选择的图片材料。`,slide);items.push({kind:'image',x,y,w,h,assetId:b.assetId,caption:b.caption});return;}
 if(b.type==='steps'){const steps=b.steps??[];if(!steps.length)return;const gap=32,boxW=(w-gap*(steps.length-1))/steps.length;if(boxW<130)throw new LayoutOverflowError(`第 ${slide} 页流程节点过多，请拆分。`,slide);for(const [i,step]of steps.entries()){const xx=x+i*(boxW+gap);items.push({kind:'rect',x:xx,y,w:boxW,h,fill:C.soft});const titleH=wrapText(step.title,boxW-28,28,true).length*34.44;addText(items,step.title,xx+14,y+14,boxW-28,titleH,28,slide,{bold:true,color:C.green});if(step.text)addText(items,step.text,xx+14,y+24+titleH,boxW-28,h-titleH-38,24,slide);if(i<steps.length-1)items.push({kind:'arrow',x:xx+boxW+5,y:y+h/2-8,w:22,h:16,fill:C.green});}return;}
 items.push({kind:'rect',x,y,w,h,fill:C.soft});addText(items,blockText(doc,b),x+14,y+9,w-28,h-18,27,slide,{min:26});
}
export function layoutSlide(doc:PresentationDocument,s:PresentationSlide,index:number):SlideLayout {
 ensureFonts();const slide=index+1,items:LayoutItem[]=[],checks:PresentationCheck[]=[];const kind=s.layout==='cover'?'cover':s.layout==='contents'?'contents':s.layout==='thanks'?'thanks':'body';
 if(kind==='cover'){const titles=languageTexts(doc,s.title,s.titleEn);let y=405;for(const title of titles){const size=doc.language==='zh-en'?45:58.67;addText(items,title,48,y,1184,doc.language==='zh-en'?72:135,size,slide,{bold:true,color:C.green,align:'center',min:42});y+=76;}const info=[doc.presenter&&(doc.language==='en'?'Presenter: ':'汇报人：')+doc.presenter,doc.advisor&&(doc.language==='en'?'Advisor: ':'导师：')+doc.advisor].filter(Boolean).join('  |  ');addText(items,info,52,615,1168,35,24,slide,{align:'right'});}
 else if(kind==='contents'){const parts=['研究背景','研究内容','研究结果','未来计划'];for(const [i,section]of parts.entries())addText(items,`${['第一部分','第二部分','第三部分','第四部分'][i]}    ${section}`,570,153+i*90,620,76,42.67,slide,{min:40});}
 else {const titles=languageTexts(doc,s.title,s.titleEn);let yy=100;for(const [i,title]of titles.entries()){const size=i===0?42.67:28;addText(items,title,40,yy,1200,i===0?60:36,size,slide,{bold:i===0,color:i===0?C.green:C.muted,min:i===0?38:26});yy+=i===0?56:38;}
  let y=Math.max(190,yy+12);if(s.keyMessage){const lines=wrapText(s.keyMessage,1172,27),h=lines.length*33.21+18;if(h>102)throw new LayoutOverflowError(`第 ${slide} 页核心结论过长，请精简或拆页。`,slide);items.push({kind:'rect',x:40,y,w:1200,h,fill:C.soft});addText(items,s.keyMessage,54,y+8,1172,h-16,27,slide,{bold:true,color:C.green});y+=h+18;}
  const available=676-y,blocks=s.blocks;if(blocks.length){if(s.layout==='comparison'&&blocks.length===2){for(const[i,b]of blocks.entries())drawBlock(items,doc,b,40+i*617,y,583,available,slide);}else {const heights=blocks.map(b=>naturalHeight(doc,b,1200)),minimum=heights.reduce((a,b)=>a+b,0)+14*(blocks.length-1);if(minimum>available+1)throw new LayoutOverflowError(`第 ${slide} 页内容需要 ${Math.ceil(minimum)} px，但仅剩 ${Math.floor(available)} px；请拆页。`,slide);const extra=(available-minimum)/blocks.length;for(const[bIndex,b]of blocks.entries()){const h=heights[bIndex]+extra;drawBlock(items,doc,b,40,y,1200,h,slide);y+=h+14;}}}
 }
 if(kind==='body'||kind==='thanks'){addText(items,doc.title,40,696,1080,23,15,slide,{color:C.muted});addText(items,`${String(slide).padStart(2,'0')} / ${doc.slides.length}`,1150,698,90,20,16,slide,{color:C.muted,align:'right'});}
 checks.push({code:'layout',status:'passed',message:'按指定字体测量，文字、表格与内容块均在页面范围内。',slide});return{slideId:s.id,kind,section:s.section,items,checks};
}
const xml=(v:string)=>v.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;');
const scriptText=(value:string)=>(value.match(/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]+|[^\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]+/gu)??[]).map(t=>`<tspan font-family="${fontFor(t)}">${xml(t)}</tspan>`).join('');
export function layoutSvg(layout:SlideLayout,assets:Record<string,string>={},frame:{logo?:string;cover?:string}={}):string {
 const out=[`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="white"/>`];
 if(layout.kind==='cover'){if(frame.cover)out.push(`<image href="${xml(frame.cover)}" x="0" y="0" width="${W}" height="351.7" preserveAspectRatio="xMidYMid slice"/>`);out.push(`<rect y="350" width="${W}" height="13" fill="#006D39"/>`);}
 else if(layout.kind==='contents'){out.push(`<rect x="0" y="0" width="442" height="${H}" fill="#006D39"/><text x="220" y="342" text-anchor="middle" font-family="隶书" font-size="80" fill="white">目录</text><text x="220" y="396" text-anchor="middle" font-family="Times New Roman" font-size="28" fill="white">CONTENTS</text>`);}
 else {out.push(`<rect width="${W}" height="83.5" fill="#00552E"/><path d="M0 87H${W}" stroke="#006D39" stroke-width="2"/>`);for(const[i,name]of ['研究背景','研究内容','研究结果','未来计划'].entries()){if(layout.section===name)out.push(`<rect x="${i*295.5+1}" y="1" width="295" height="80" fill="none" stroke="white" stroke-width="2"/>`);out.push(`<text x="${i*295.5+150}" y="59" text-anchor="middle" font-family="隶书" font-weight="bold" font-size="61.33" fill="white">${name}</text>`);}if(frame.logo)out.push(`<image href="${xml(frame.logo)}" x="1192" y="3" width="82" height="78"/>`);}
 for(const q of layout.items){if(q.kind==='text'){const anchor=q.align==='center'?'middle':q.align==='right'?'end':'start',xx=q.align==='center'?q.x+q.w/2:q.align==='right'?q.x+q.w:q.x;out.push(`<text x="${xx}" y="${q.y+q.fontSize*.89}" text-anchor="${anchor}" font-family="Times New Roman, 隶书" font-size="${q.fontSize}" font-weight="${q.bold?'bold':'normal'}" fill="#${q.color}" xml:space="preserve">${scriptText(q.text)}</text>`);}
  else if(q.kind==='rect')out.push(`<rect x="${q.x}" y="${q.y}" width="${q.w}" height="${q.h}" fill="#${q.fill}"/>`);
  else if(q.kind==='arrow')out.push(`<path d="M${q.x} ${q.y+q.h*.3}h${q.w*.6}v${-q.h*.3}l${q.w*.4} ${q.h*.5}l${-q.w*.4} ${q.h*.5}v${-q.h*.3}h${-q.w*.6}z" fill="#${q.fill}"/>`);
  else if(q.kind==='image'){if(assets[q.assetId])out.push(`<image href="${xml(assets[q.assetId])}" x="${q.x}" y="${q.y}" width="${q.w}" height="${q.h}" preserveAspectRatio="xMidYMid meet"/>`);}
  else if(q.kind==='table'){let yy=q.y;for(const[r,row]of q.rows.entries()){for(const[c,cell]of row.entries()){const ww=q.w/row.length,xx=q.x+c*ww;out.push(`<rect x="${xx}" y="${yy}" width="${ww}" height="${q.rowHeights[r]}" fill="#${r===0?C.green:r%2?C.soft:C.white}" stroke="white"/>`);for(const[l,line]of wrapText(cell,ww-24,q.fontSize,r===0).entries())out.push(`<text x="${xx+9}" y="${yy+q.fontSize+7+l*32}" font-family="Times New Roman, 隶书" font-size="${q.fontSize}" font-weight="${r===0?'bold':'normal'}" fill="#${r===0?C.white:C.dark}">${scriptText(line)}</text>`);}yy+=q.rowHeights[r];}}
  else if(q.kind==='chart'){
   const colors=['#006D39','#2C6587','#8B642E'],legend:{series:number;x:number;y:number;lines:string[]}[]=[];let legendHeight=0;
   if(q.series.length>1){
    ensureFonts();const columns=q.w>=600?2:1,columnWidth=q.w/columns;
    for(let row=0;row<Math.ceil(q.series.length/columns);row++){
     const entries=q.series.slice(row*columns,(row+1)*columns).map((series,column)=>({series:row*columns+column,x:q.x+column*columnWidth,y:legendHeight,lines:wrapText(series.name,columnWidth-32,18)}));
     const height=Math.max(...entries.map(entry=>entry.lines.length))*22+8;legend.push(...entries);legendHeight+=height;
    }
    if(q.h-legendHeight-90<64)throw new LayoutOverflowError('图表图例名称需要更多空间，请缩短名称或拆页；全部名称已保留，未截断。',layout.checks.find(c=>c.slide)?.slide??1);
   }
   // Normalize first: max - min can overflow for finite +/-Number.MAX_VALUE.
   const values=q.series.flatMap(s=>s.values),magnitude=Math.max(0,...values.map(v=>Math.abs(v)))||1,normalized=values.map(v=>v/magnitude),minimum=Math.min(0,...normalized),rawMaximum=Math.max(0,...normalized),maximum=rawMaximum===minimum?1:rawMaximum,span=maximum-minimum;
   const top=q.y+28,bottom=q.y+q.h-legendHeight-62,plotHeight=Math.max(0,bottom-top),project=(v:number)=>top+(maximum-v/magnitude)/span*plotHeight,zero=project(0),slot=q.w/Math.max(q.labels.length,1),group=slot*.7,bar=group/Math.max(q.series.length,1);
   out.push(`<line data-chart-zero-axis="true" x1="${q.x}" y1="${zero}" x2="${q.x+q.w}" y2="${zero}" stroke="#597068" stroke-width="1"/>`);
   for(const[si,s]of q.series.entries())for(const[i,value]of s.values.entries()){const x=q.x+i*slot+(slot-group)/2+si*bar,end=project(value),y=Math.min(zero,end),height=Math.abs(zero-end),labelY=value<0?end+19:end-7;out.push(`<rect data-chart-value="${value}" x="${x}" y="${y}" width="${bar}" height="${height}" fill="${colors[si%colors.length]}"/><text data-chart-value-label="true" x="${x+bar/2}" y="${labelY}" text-anchor="middle" font-family="Times New Roman" font-size="16" fill="#16342B">${scriptText(String(value))}</text>`);}
   for(const[i,label]of q.labels.entries())out.push(`<text x="${q.x+i*slot+slot/2}" y="${q.y+q.h-legendHeight-12}" text-anchor="middle" font-family="Times New Roman, 隶书" font-size="18">${scriptText(label)}</text>`);
   for(const entry of legend){const y=q.y+q.h-legendHeight+entry.y;out.push(`<g data-chart-legend-series="${entry.series}"><rect x="${entry.x}" y="${y+3}" width="14" height="14" fill="${colors[entry.series%colors.length]}"/>`);for(const[line,text]of entry.lines.entries())out.push(`<text x="${entry.x+24}" y="${y+17+line*22}" font-family="Times New Roman, 隶书" font-size="18" fill="#16342B">${scriptText(text)}</text>`);out.push('</g>');}
  }
 }out.push('</svg>');return out.join('');
}
