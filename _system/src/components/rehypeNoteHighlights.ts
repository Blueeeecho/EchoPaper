import type {Root,Element,ElementContent} from 'hast';
import {highlightSpans} from '../../shared/note-highlights';

/** Add only semantic marks to parsed prose. Never interpret embedded HTML as markup. */
export function rehypeNoteHighlights(){
 function visit(node:Root|Element){
  if(node.type==='element'&&['pre','code','a','math','mark'].includes(node.tagName))return;
  for(const child of node.children)if(child.type==='element')visit(child);
  if(node.type!=='element'||!node.children.some(c=>c.type==='text'&&c.value.includes('==')))return;
  // Count formatted children as one token, so a mark can include emphasis.
  const spans=highlightSpans(node.children.map(c=>c.type==='text'?c.value:c.type==='element'&&['strong','em','del'].includes(c.tagName)?'\ufffc':'\n').join(''));
  if(!spans.length)return;
  const result:ElementContent[]=[];
  let offset=0,index=0,mark:Element|undefined;
  for(const child of node.children){
   if(child.type!=='text'){(mark?.children??result).push(child);offset++;continue;}
   const end=offset+child.value.length;
   let pos=offset;
   while(pos<end){
    const span=spans[index];
    const edge=span?(mark?span.end:span.from):end;
    if(pos<edge)(mark?.children??result).push({type:'text',value:child.value.slice(pos-offset,Math.min(end,edge)-offset)});
    if(edge>=end)break;
    if(mark){mark=undefined;index++;pos=span.to;}
    else{mark={type:'element',tagName:'mark',properties:span.color==='yellow'?{}:{className:['note-ink-'+span.color]},children:[]};result.push(mark);pos=edge+2;}
   }
   offset=end;
  }
  node.children=result;
 }
 return (tree:Root)=>visit(tree);
}
