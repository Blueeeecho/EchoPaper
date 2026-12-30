import type {Project, TitleMode} from '../../shared/types';
import {projectDisplayTitle} from '../../shared/types';
import HubDialog from '../academic/HubDialog';
import {useState} from 'react';

export type TitleDraft = {title:string; titleMode:TitleMode};
export function titleDraft(project: Project): TitleDraft {
  return {title:project.title, titleMode:project.titleMode ?? 'auto'};
}

export function ProjectTitleField({project, value, onChange, disabled}: {
  project:Project; value:TitleDraft; onChange:(next:TitleDraft)=>void; disabled?:boolean;
}) {
  const automatic = value.titleMode === 'auto';
  const visible = (automatic && project.manuscriptTitle) || value.title;
  return <div className="project-title-field full">
    <label><span>写作项目名称</span>
      <textarea rows={2} required maxLength={1000} disabled={disabled} value={visible}
        onKeyDown={event=>{
          if(event.key==='Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }}
        onChange={event=>onChange({title:event.target.value.replace(/[\r\n]+/g,' '), titleMode:'custom'})}/>
    </label>
    <label className="project-title-toggle">
      <input type="checkbox" checked={automatic} disabled={disabled}
        onChange={event=>onChange({title:value.title.trim()||project.title,titleMode:event.target.checked?'auto':'custom'})}/>
      跟随论文题目
    </label>
    <p>{project.manuscriptTitle
      ? (automatic ? '主稿保存后自动更新。直接输入可自定义名称。' : '主稿题目 · '+project.manuscriptTitle)
      : '暂未识别到主稿题目。启用跟随后，识别到题目时自动更新。'}</p>
  </div>;
}

export function RenameProject({initial, current, busy, onClose, onSave}: {
  initial:Project; current:Project; busy:boolean; onClose:()=>void;
  onSave:(baseline:Project, patch:Partial<Project>)=>Promise<boolean>;
}) {
  const [base,setBase]=useState(initial);
  const [draft,setDraft]=useState(()=>titleDraft(initial));
  const conflict = current.updatedAt !== base.updatedAt;
  async function save(event:React.FormEvent) {
    event.preventDefault();
    if(busy || conflict || !draft.title.trim()) return;
    if(await onSave(base,draft.titleMode==='auto'? {titleMode:'auto'} : {...draft,title:draft.title.trim()})) onClose();
  }
  return <HubDialog title="修改项目名称" onClose={onClose} closeDisabled={busy}>
    <form className="academic-form" onSubmit={save}>
      <ProjectTitleField project={current} value={draft} onChange={setDraft} disabled={busy}/>
      <p className="project-title-hint">只改工作台显示名称，论文正文和项目编号保持不变。</p>
      {conflict && <div className="deadline-external-change" role="alert">
        <p>其他窗口已修改设置。当前名称为「{projectDisplayTitle(current)}」，你的输入已保留。</p>
        <button type="button" className="button small" onClick={()=>setBase(current)}>已对比，继续编辑</button>
      </div>}
      <footer><button type="button" className="button" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" className="button primary" disabled={busy||conflict||!draft.title.trim()}>保存名称</button>
      </footer>
    </form>
  </HubDialog>;
}
