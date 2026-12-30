export const highlightColors={yellow:'黄',green:'绿',blue:'蓝',pink:'粉',purple:'紫'} as const;
export type HighlightColor=keyof typeof highlightColors;
export const colorNames=Object.keys(highlightColors) as HighlightColor[];
export const highlightEnd=(color:HighlightColor)=>color==='yellow'?'==':'=={.'+color+'}';

/** Keep the original yellow syntax. Only named color attributes belong to the closing mark. */
export function highlightSpans(text:string){
 const result:{from:number;end:number;to:number;color:HighlightColor}[]=[];
 for(const m of text.matchAll(/(?<![\\=])==(?![=\s])(?:(?!==)[^\n\r])+?(?<![\s=\\])==(?!=)/g)){
  const end=m.index+m[0].length-2;
  const color=colorNames.find(c=>c!=='yellow'&&text.startsWith(highlightEnd(c),end))??'yellow';
  result.push({from:m.index,end,to:end+highlightEnd(color).length,color});
 }
 return result;
}
