import type {BilingualBlock} from '../../shared/bilingual';
import {buildTermHighlightRegex,normalizeSearchText,parseSearchTerms} from '../../shared/search-text';

export {buildTermHighlightRegex,normalizeSearchText,parseSearchTerms};

export interface BilingualSearchMatch {
 blockId:string;
 page:number;
 source:'ocr'|'translation';
}

const hasAllTerms=(text:string,terms:readonly string[])=>terms.every(term=>text.includes(term));

/** Match keyword terms across both OCR original blocks and translated Chinese blocks. */
export function findBilingualMatches(
 blocks:readonly BilingualBlock[],
 getTranslation:(block:BilingualBlock)=>string|undefined,
 query:string,
):BilingualSearchMatch[]{
 const terms=parseSearchTerms(query);
 if(!terms.length)return [];
 const matches:BilingualSearchMatch[]=[];
 for(const block of blocks){
  const origNorm=normalizeSearchText(block.text);
  const origOk=hasAllTerms(origNorm,terms);
  const zh=block.translate?getTranslation(block):undefined;
  const zhNorm=zh?normalizeSearchText(zh):'';
  const zhOk=!!zhNorm&&hasAllTerms(zhNorm,terms);
  if(origOk||zhOk||(terms.length>1&&zhNorm&&hasAllTerms(`${origNorm} ${zhNorm}`,terms))){
   matches.push({
    blockId:block.id,
    page:block.page+1,
    source:zhOk&&!origOk?'translation':'ocr',
   });
  }
 }
 return matches;
}
