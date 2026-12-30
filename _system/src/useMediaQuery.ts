import {useEffect,useState} from 'react';

/** Only re-render when a breakpoint is crossed, including during window tiling. */
export function useMediaQuery(query:string){
 const [matches,setMatches]=useState(()=>globalThis.matchMedia?.(query).matches??false);
 useEffect(()=>{
  const media=globalThis.matchMedia?.(query);
  if(!media)return;
  const update=()=>setMatches(media.matches);
  update();
  media.addEventListener('change',update);
  return()=>media.removeEventListener('change',update);
 },[query]);
 return matches;
}
