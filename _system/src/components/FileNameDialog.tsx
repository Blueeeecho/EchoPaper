import {useEffect, useRef, useState} from 'react';
import {FilePlus2, FolderPlus, LoaderCircle, Pencil, X} from 'lucide-react';
import {invalidEntryName} from '../../shared/project-entry';
import type {FileEntry} from '../../shared/types';
import {useDialogFocus} from '../academic/useDialogFocus';

export type FileAction = {
  kind: FileEntry['type'];
  directory: string;
  original?: {name: string; path: string; hash: string; updatedAt: string};
};

interface Props {
  action: FileAction;
  onSubmit: (path: string) => Promise<void>;
  onClose: () => void;
}

export default function FileNameDialog({action:{kind,directory,original}, onSubmit, onClose}: Props) {
  const file = kind === 'file';
  const item = file ? '文件' : '目录';
  const title = (original ? '重命名' : '新建') + item;
  const Icon = original ? Pencil : file ? FilePlus2 : FolderPlus;
  const [name,setName] = useState(original?.name ?? (file ? 'untitled.tex' : '新建文件夹'));
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const panel = useDialogFocus<HTMLElement>(()=>{if (!busy) onClose();});
  const trimmed = name.trim();
  const destination = directory ? directory + '/' + trimmed : trimmed;
  const invalid = original && name ? invalidEntryName(name) : '';
  const disabled = busy || !trimmed || !!invalid || destination === original?.path;

  useEffect(() => {
    const end = original && file ? original.name.lastIndexOf('.') : -1;
    if (end > 0) input.current?.setSelectionRange(0, end);
    else input.current?.select();
  }, [original, file]);

  useEffect(() => {
    if (error && !busy) input.current?.focus();
  }, [error,busy]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (disabled) return;
    setBusy(true);
    setError('');
    try { await onSubmit(destination); onClose(); }
    catch (error) { setError(error instanceof Error ? error.message : title + '失败，请重试。'); }
    finally { setBusy(false); }
  }
  return <div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget&&!busy)onClose();}}>
    <section ref={panel} tabIndex={-1} className="modal file-name-dialog" role="dialog" aria-modal="true" aria-label={title}>
      <div className="modal-heading">
        <h2>{title}</h2>
        <button className="icon-button" aria-label={original?'关闭重命名窗口':'关闭新建窗口'} disabled={busy} onClick={onClose}><X size={18}/></button>
      </div>
      <form className="modal-form" onSubmit={submit}>
        <label>
          <span>{item}名</span>
          <input ref={input} aria-label={'新'+item+'名称'} required readOnly={busy} maxLength={original ? 255 : 200}
            value={name} spellCheck={false} autoComplete="off" aria-invalid={!!(invalid||error)}
            aria-describedby="entry-location" onChange={e=>{setName(e.target.value);setError('');}}/>
          <small id="entry-location">{original?'所在目录：'+(directory||'项目根目录'):'创建位置：'+(destination||directory||'项目根目录')}</small>
        </label>
        {original && <small>编译入口会同步更新。正文中的引用路径需手动调整。</small>}
        {(invalid||error) && <p role="alert" className="project-file-error">{invalid||error}</p>}
        <div className="modal-actions">
          <button type="button" className="button" disabled={busy} onClick={onClose}>取消</button>
          <button type="submit" className="button primary" disabled={disabled}>
            {busy ? <LoaderCircle size={14} className="spin"/> : <Icon size={14}/>}{original?'重命名':'创建'}
          </button>
        </div>
      </form>
    </section>
  </div>;
}
