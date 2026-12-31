import {useState, type RefObject} from 'react';
import {ChevronDown, ChevronUp, X} from 'lucide-react';
import type {EditorView} from '@codemirror/view';
import type {ProvenanceRange} from '../../shared/writing-provenance';
import {focusProvenance} from '../writingProvenance';

interface Props {
  editor: RefObject<EditorView | null>;
  ranges: readonly ProvenanceRange[];
  onClose: () => void;
}

export default function WritingSources({editor, ranges, onClose}: Props) {
  const [active,setActive] = useState<ProvenanceRange>();
  const index = active ? ranges.indexOf(active) : -1;
  function visit(step: -1 | 1) {
    const view = editor.current;
    if (!view || !ranges.length) return;
    let pos = index + step;
    if (index < 0) {
      const caret = view.state.selection.main.head;
      const boundary = ranges.findIndex(r => step === 1 ? r.to > caret : r.from >= caret);
      pos = (boundary < 0 ? ranges.length : boundary) - (step === -1 ? 1 : 0);
    }
    const target = ranges[(pos+ranges.length)%ranges.length];
    if (focusProvenance(view,target)) setActive(target);
  }

  return <div className="writing-edits" role="group" aria-label="段落修改标记"
    title="手动输入、粘贴或删除后，整段显示浅绿色。标记不会写入正文或 PDF。">
    <span className="edits-summary" aria-live="polite">
      {ranges.length ? '我改过的段落 · '+(index < 0 ? ranges.length : (index+1)+' / '+ranges.length) : '手动改过的段落会标绿'}
    </span>
    {ranges.length > 0 && <>
      <button type="button" title="上一处修改" aria-label="上一处修改" onClick={()=>visit(-1)}><ChevronUp size={15}/></button>
      <button type="button" title="下一处修改" aria-label="下一处修改" onClick={()=>visit(1)}><ChevronDown size={15}/></button>
    </>}
    <button type="button" aria-label="隐藏段落标记" title="隐藏标记，保留记录" onClick={onClose}><X size={14}/></button>
  </div>;
}
