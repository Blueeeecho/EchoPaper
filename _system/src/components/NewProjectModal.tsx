import {useState} from 'react';
import {useDialogFocus} from '../academic/useDialogFocus';
import {FolderPlus, LoaderCircle, X} from 'lucide-react';
import type {Project} from '../../shared/types';
import {api, json} from '../api';
import PaperOwnerSelect from './PaperOwnerSelect';
import type {CreateMode} from './ProjectLibrary';

export function Modal({ title, children, onClose, wide = false }: { title: string; children: React.ReactNode; onClose: () => void; wide?: boolean }) {
  const panel = useDialogFocus<HTMLElement>(onClose);
  return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}><section ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} className={`modal ${wide ? 'wide' : ''}`}><div className="modal-heading"><h2>{title}</h2><button className="icon-button" onClick={onClose} aria-label="关闭弹窗"><X size={18}/></button></div>{children}</section></div>;
}

export default function NewProjectModal({ onClose, onCreated, notify, initialMode='new', currentTopic }: { currentTopic?:string; initialMode?:CreateMode;onClose: () => void; onCreated: (p: Project) => void; notify: (m: string, e?: boolean) => void }) {
  const [topicId,setTopicId]=useState(currentTopic||'');
  const [mode, setMode] = useState<'new' | 'import'>(initialMode==='import'?'import':'new'); const [id, setId] = useState(''); const [title, setTitle] = useState(''); const [template, setTemplate] = useState(initialMode==='empty'?'empty':'english'); const [importPath, setImportPath] = useState(''); const [busy, setBusy] = useState(false);
  async function create(e: React.FormEvent) { e.preventDefault(); if (busy) return; setBusy(true); try { const p = await api<Project>('/api/projects', json('POST', { id: id.trim(), title: title.trim(), template, topicId:topicId||undefined, ...(mode === 'import' ? { importPath: importPath.trim() } : {}) })); onCreated(p); onClose(); notify('论文工作空间已建立'); } catch (error: any) { notify(error.message, true); } finally { setBusy(false); } }
  return <Modal title="建立论文工作空间" onClose={()=>{if(!busy)onClose();}}><div className="segmented"><button className={mode === 'new' ? 'active' : ''} onClick={() => setMode('new')}>从模板新建</button><button className={mode === 'import' ? 'active' : ''} onClick={() => setMode('import')}>导入已有工程</button></div><form onSubmit={create} className="modal-form"><PaperOwnerSelect value={topicId} onChange={setTopicId}/><label><span>项目标识</span><input autoFocus required pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,79}" placeholder="例如 WWW、ICLR-2027" value={id} onChange={e => setId(e.target.value)}/><small>用于文件夹名称，最多 80 字符，支持英文字母、数字、点、短横线与下划线。</small></label><label><span>论文标题</span><input required value={title} placeholder="填写当前论文标题" onChange={e => setTitle(e.target.value)}/></label>{mode === 'new' ? <label><span>初始模板</span><select value={template} onChange={e => setTemplate(e.target.value)}><option value="empty">空项目 · 最小 LaTeX 文档</option><option value="english">英文论文 · article</option><option value="chinese">中文文章 · ctexart</option></select></label> : <label><span>已有工程文件夹</span><input required value={importPath} onChange={e => setImportPath(e.target.value)} placeholder="输入本机 LaTeX 工程的完整路径"/><small>将工程放在工作空间根目录后填入其完整路径。导入会复制文件并保留原目录。</small></label>}<div className="modal-actions"><button type="button" className="button" disabled={busy} onClick={onClose}>取消</button><button className="button primary" disabled={busy}>{busy ? <LoaderCircle size={14} className="spin"/> : <FolderPlus size={14}/>}建立工作空间</button></div></form></Modal>;
}
