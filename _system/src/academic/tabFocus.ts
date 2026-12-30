import type {KeyboardEvent} from 'react';

// Move focus without abandoning a draft. Enter or Space activates a tab.
export function moveTabFocus(event:KeyboardEvent<HTMLElement>){
 if(event.defaultPrevented||event.altKey||event.metaKey||event.ctrlKey||event.nativeEvent.isComposing)return;
 const keys=['ArrowLeft','ArrowRight','Home','End'];
 if(!keys.includes(event.key))return;
 const items=Array.from(event.currentTarget.querySelectorAll<HTMLElement>(':is([role="tab"],[data-switch-tab]):not(:disabled)'));
 const i=items.findIndex(node=>node===document.activeElement);
 if(i<0)return;
 const next=event.key==='Home'?0:event.key==='End'?items.length-1:
  (i+(event.key==='ArrowRight'?1:-1)+items.length)%items.length;
 event.preventDefault();
 items[next].focus();
}
