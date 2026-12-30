import {useDialogFocus} from './useDialogFocus';
import {X} from 'lucide-react';
export default function HubDialog({title,onClose,children,wide=false,closeDisabled=false,suspended=false,initialFocus}:{title:string;onClose:()=>void;children:React.ReactNode;wide?:boolean;closeDisabled?:boolean;suspended?:boolean;initialFocus?:string}) {
 const panel=useDialogFocus<HTMLElement>(closeDisabled?()=>{}:onClose,!suspended,initialFocus);
 return <div className="academic-dialog-backdrop" style={suspended?{display:'none'}:undefined} onMouseDown={e=>{if(!closeDisabled&&e.target===e.currentTarget)onClose();}}><section ref={panel} tabIndex={-1} className={`academic-dialog ${wide?'wide':''}`} role="dialog" aria-modal="true" aria-label={title}><header><h2>{title}</h2><button disabled={closeDisabled} onClick={onClose} aria-label="关闭"><X size={19}/></button></header>{children}</section></div>;
}
