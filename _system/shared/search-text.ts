export const CJK_CHAR=/[\u3400-\u9fff\uf900-\ufaff]/;
const CJK_PAIR=/([\u3400-\u9fff\uf900-\ufaff])\s+(?=[\u3400-\u9fff\uf900-\ufaff])/g;

/** Normalize text for CJK-space-tolerant search across server indexes and client components. */
export function normalizeSearchText(text:string):string{
 return text.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').replace(CJK_PAIR,'$1').trim();
}

export function parseSearchTerms(query:string):string[]{
 return [...new Set(query.normalize('NFKC').split(/\s+/).map(normalizeSearchText).filter(Boolean))];
}

/** Expand adjacent CJK glyphs into whitespace-tolerant regex tokens for highlighting & excerpting. */
export function cjkTolerantPattern(term:string):string{
 const chars=[...term];
 let out='';
 for(let i=0;i<chars.length;i++){
  out+=chars[i].replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  if(i+1<chars.length&&CJK_CHAR.test(chars[i])&&CJK_CHAR.test(chars[i+1]))out+='\\s*';
 }
 return out;
}

export function buildTermHighlightRegex(terms:readonly string[]):RegExp|undefined{
 const unique=[...new Set(terms.map(t=>t.trim()).filter(Boolean))].sort((a,b)=>b.length-a.length);
 if(!unique.length)return undefined;
 try{
  return new RegExp(`(${unique.map(cjkTolerantPattern).join('|')})`,'giu');
 }catch{
  return undefined;
 }
}
