import {openPdfDocument} from '../pdfDocument';

// Reuse only versioned PDFs. Keep at most two idle documents for quick tab switches.
type PdfLease={task:ReturnType<typeof openPdfDocument>;users:number;timer?:ReturnType<typeof setTimeout>};
const documents=new Map<string,PdfLease>();
export function acquirePdf(url:string,versioned:boolean){
 const entry:PdfLease=(versioned&&documents.get(url))||{task:openPdfDocument(url),users:0};
 clearTimeout(entry.timer);
 entry.users++;
 if(versioned)documents.set(url,entry);
 const dispose=(key:string,item:PdfLease)=>{
  clearTimeout(item.timer);
  if(documents.get(key)===item)documents.delete(key);
  void item.task.destroy().catch(()=>{});
 };
 void entry.task.promise.catch(()=>{if(documents.get(url)===entry){documents.delete(url);if(!entry.users)dispose(url,entry);}});
 return {promise:entry.task.promise,release(){
  if(--entry.users)return;
  if(documents.get(url)!==entry){dispose(url,entry);return;}
  documents.delete(url);documents.set(url,entry);
  entry.timer=setTimeout(()=>dispose(url,entry),60000);
  entry.timer.unref?.();
  const idle=[...documents].filter(([,item])=>!item.users);
  for(const [key,item] of idle.slice(0,-2))dispose(key,item);
 }};
}
