import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronRight, FileCode2, FileImage, FileText, FilePlus2, Folder, FolderOpen, FolderPlus, LoaderCircle, Pencil, PanelLeftClose, Search, Sparkles, Upload } from 'lucide-react';
import type { FileEntry } from '../../shared/types';
import {dropDirectory,hasDroppedFiles} from '../fileTreeTargets';
import {managedEntry} from '../../shared/project-entry';
import {menuPosition} from '../selectionContext';
import FilePanel from './FilePanel';
import '../file-tree-actions.css';
interface Props { hidden?:boolean;onCollapse?:()=>void;files:FileEntry[];selected:string;directory:string;uploading?:boolean;onSelect:(path:string)=>void;onFolderSelect:(path:string)=>void;onRename:(file:FileEntry)=>void;onNew:(kind:'file'|'directory',directory:string)=>void;onUpload:(directory:string)=>void;onDrop:(files:File[],directory:string)=>void;onSearch:()=>void;onOrganize?:()=>void;onAddToChat?:(path:string)=>void }
export default function FileTree({hidden=false,onCollapse,files,selected,directory,uploading=false,onSelect,onFolderSelect,onRename,onNew,onUpload,onDrop,onSearch,onOrganize,onAddToChat}:Props){
 const [closed,setClosed]=useState<Set<string>>(new Set(['literature','notes','reviews','submissions'])),[dragging,setDragging]=useState(false),[dropTarget,setDropTarget]=useState<string>();
 const [menu,setMenu]=useState<{file:FileEntry;left:number;top:number;before:HTMLElement}>(),menuRef=useRef<HTMLDivElement>(null);
 useEffect(()=>{if(menu)menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();},[menu]);
 useEffect(()=>{const dismiss=()=>setMenu(undefined),outside=(event:PointerEvent)=>{if(!menuRef.current?.contains(event.target as Node))dismiss();};document.addEventListener('pointerdown',outside);window.addEventListener('resize',dismiss);window.addEventListener('scroll',dismiss,true);window.addEventListener('echopaper:selection-menu-open',dismiss);return()=>{document.removeEventListener('pointerdown',outside);window.removeEventListener('resize',dismiss);window.removeEventListener('scroll',dismiss,true);window.removeEventListener('echopaper:selection-menu-open',dismiss);};},[]);
 useEffect(()=>{if(menu&&!files.some(file=>file.path===menu.file.path&&file.type===menu.file.type))setMenu(undefined);},[files,menu]);
 function openMenu(event:React.MouseEvent|React.KeyboardEvent,file:FileEntry){event.preventDefault();event.stopPropagation();window.dispatchEvent(new Event('echopaper:selection-menu-open'));const rect=event.currentTarget.getBoundingClientRect();setMenu({file,...menuPosition('clientX'in event?event.clientX:rect.left,'clientY'in event?event.clientY:rect.bottom,window.innerWidth,window.innerHeight),before:event.currentTarget as HTMLElement});}
 const selectedRow=useRef<HTMLButtonElement>(null);
 useEffect(()=>{
  if(hidden||!selected)return;
  setClosed(old=>{
   const next=new Set([...old].filter(folder=>!selected.startsWith(folder+'/')));
   return next.size===old.size?old:next;
  });
  const frame=requestAnimationFrame(()=>selectedRow.current?.scrollIntoView({block:'nearest',inline:'nearest'}));
  return ()=>cancelAnimationFrame(frame);
 },[hidden,selected]);
 const ordered=useMemo(()=>[...files].sort((a,b)=>{const pa=a.path.split('/'),pb=b.path.split('/');for(let i=0;i<Math.min(pa.length,pb.length);i++){if(pa[i]===pb[i])continue;const aFolder=i<pa.length-1||a.type==='directory',bFolder=i<pb.length-1||b.type==='directory';if(aFolder!==bFolder)return aFolder?-1:1;return pa[i].localeCompare(pb[i],'zh-CN',{numeric:true});}return pa.length-pb.length;}),[files]);
 function acceptDrag(event:React.DragEvent,target:string){if(!hasDroppedFiles(event.dataTransfer))return;event.preventDefault();event.stopPropagation();event.dataTransfer.dropEffect='copy';setDragging(true);setDropTarget(target);}
 function dropped(event:React.DragEvent,target:string){if(!hasDroppedFiles(event.dataTransfer))return;event.preventDefault();event.stopPropagation();setDragging(false);setDropTarget(undefined);onFolderSelect(target);setClosed(old=>{const next=new Set(old);target.split('/').forEach((_,index)=>next.delete(target.split('/').slice(0,index+1).join('/')));return next;});const items=Array.from(event.dataTransfer.items||[]).filter(item=>item.kind==='file'),files=items.filter(item=>!(item.webkitGetAsEntry?.()?.isDirectory)).map(item=>item.getAsFile()).filter((file):file is File=>!!file);onDrop(items.length?files:Array.from(event.dataTransfer.files),target);}
 return <FilePanel hidden={hidden}><div className="panel-title">{onCollapse ? <button id="writing-files-collapse" type="button" className="file-panel-collapse" title="收起项目文件" aria-label="收起项目文件" aria-expanded={true} aria-controls="writing-project-files" onClick={onCollapse}><PanelLeftClose size={14}/><span>项目文件</span></button> : <span>项目文件</span>}<div className="file-tree-tools"><button className="icon-button" title="项目内搜索" aria-label="项目内搜索" onClick={onSearch}><Search size={14}/></button><button className="icon-button" title="新建文件" aria-label="新建文件" onClick={()=>onNew('file',directory)}><FilePlus2 size={14}/></button><button className="icon-button" title="新建目录" aria-label="新建目录" onClick={()=>onNew('directory',directory)}><FolderPlus size={14}/></button><button className="icon-button" title={`上传文件至 ${directory||'项目根目录'}`} aria-label="上传文件" disabled={uploading} onClick={()=>onUpload(directory)}><Upload size={14}/></button></div></div>
 <div className="file-tree-location"><Folder size={11}/><span title={directory||'项目根目录'}>{directory||'项目根目录'}</span>{directory&&<button type="button" aria-label="选择项目根目录" onClick={()=>onFolderSelect('')}>根目录</button>}</div>
 <div className={`file-tree ${dragging?'drop-active':''}`} onDragOver={event=>acceptDrag(event,directory)} onDrop={event=>dropped(event,directory)} onDragLeave={event=>{if(!(event.relatedTarget instanceof Node)||!event.currentTarget.contains(event.relatedTarget)){setDragging(false);setDropTarget(undefined);}}}>{ordered.map(file=>{
 const pieces=file.path.split('/');if(pieces.slice(0,-1).some((_,i)=>closed.has(pieces.slice(0,i+1).join('/'))))return null;
 const isDirectory=file.type==='directory',isClosed=closed.has(file.path),target=dropDirectory(file),Icon=isDirectory?isClosed?Folder:FolderOpen:/\.(png|jpg|jpeg|svg|webp)$/i.test(file.path)?FileImage:/\.(tex|bib|sty|cls|bst)$/i.test(file.path)?FileCode2:FileText;
 const managed=managedEntry(file.path);
 return <div className="tree-row" key={file.path}>
  <button type="button" className={`tree-item ${selected===file.path?'selected':''} ${isDirectory?'directory':''} ${isDirectory&&directory===file.path?'directory-target':''} ${dropTarget===target&&dragging?'drop-target':''}`} data-file-path={file.path} ref={selected===file.path?selectedRow:undefined}
   aria-current={selected===file.path?'true':undefined} aria-expanded={isDirectory?!isClosed:undefined}
   style={{paddingLeft:8+(pieces.length-1)*11}} title={file.path} aria-haspopup="menu" aria-keyshortcuts={managed?undefined:'F2'} onContextMenu={event=>openMenu(event,file)} onKeyDown={event=>{
     if(event.key==='F2'&&!managed){event.preventDefault();onRename(file);return;}
     if(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10')openMenu(event,file);}} onDragOver={event=>acceptDrag(event,target)} onDrop={event=>dropped(event,target)} onClick={()=>{onFolderSelect(target);if(isDirectory)setClosed(old=>{const next=new Set(old);next.has(file.path)?next.delete(file.path):next.add(file.path);return next;});else onSelect(file.path);}}>{isDirectory?isClosed?<ChevronRight size={12}/>:<ChevronDown size={12}/>:<span className="tree-spacer"/>}<Icon size={14}/><span>{file.name}</span></button>
  {!managed&&<button type="button" className="tree-rename" aria-label={'重命名 '+file.name} title="重命名 (F2)"
    onClick={()=>onRename(file)}><Pencil size={13}/></button>}
 </div>;
 })}{!files.length&&<p className="muted-pad">没有可显示的文件</p>}</div>
 <div className="file-tree-drop-hint">{uploading?<span className="file-tree-uploading"><LoaderCircle size={11} className="spin"/>正在上传文件…</span>:'拖入图片或文件到目录，即可上传'}</div>
 {onOrganize&&<button className="file-assistant-action" onClick={onOrganize}><Sparkles size={12}/>交给助手整理项目文件</button>}{menu&&createPortal(<div ref={menuRef} className="writing-selection-menu tree-actions" role="menu"
   aria-label="项目文件操作" style={{left:menu.left,top:menu.top}}
   onKeyDown={event=>{
     if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setMenu(undefined);menu.before.focus();}
     if(event.key==='Tab')setMenu(undefined);
     if(event.key==='ArrowUp'||event.key==='ArrowDown'){
       event.preventDefault();
       const items=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
       if(items.length)items[(items.indexOf(document.activeElement as HTMLButtonElement)+(event.key==='ArrowDown'?1:-1)+items.length)%items.length].focus();
     }
   }}>
    {managedEntry(menu.file.path)
      ? <button role="menuitem" aria-disabled="true">工作台管理的名称，无法修改</button>
      : <button role="menuitem" aria-label="重命名" onClick={()=>{setMenu(undefined);menu.before.focus({preventScroll:true});onRename(menu.file);}}>
          <Pencil size={14}/>重命名<kbd>F2</kbd>
        </button>}
    {menu.file.type==='file'&&onAddToChat&&<button role="menuitem" onClick={()=>{setMenu(undefined);onAddToChat(menu.file.path);}}>
      <Sparkles size={14}/>添加到 AI 对话
    </button>}
  </div>,document.body)}</FilePanel>;
}
