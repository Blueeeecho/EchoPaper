import {useMemo, useState} from 'react';
import {ArrowUpRight, Check, CircleHelp, Plus} from 'lucide-react';
import {projectDisplayTitle, STAGES, STAGE_LABELS, type Project} from '../../shared/types';
import HubDialog from '../academic/HubDialog';
import {paperDirectory, paperRows} from '../academic/paperDirectory';
import type {PaperTopic} from '../academic/researchContext';
import './PaperSwitcher.css';

interface Props {
  projects: Project[];
  topics?: PaperTopic[];
  current: string;
  loading: boolean;
  error: string;
  onRetry: () => void;
  onClose: () => void;
  onOpen: (id: string) => void;
  onDirectory: () => void;
  onCreate: () => void;
  onHelp: () => void;
}

export default function PaperSwitcher({projects, topics, current, loading, error, onRetry, onClose, onOpen, onDirectory, onCreate, onHelp}: Props) {
  const [query, setQuery] = useState('');
  const [stage, setStage] = useState('all');
  const {groups, byPaper} = useMemo(() => paperDirectory(projects, topics), [projects, topics]);
  const rows = paperRows(groups.current, byPaper, stage, query, 'recent');
  const ready = !loading && !error;
  return <HubDialog title="切换论文" onClose={onClose}>
    <div className="paper-switcher">
      <div className="paper-switcher-filters">
        <input type="search" aria-label="查找要打开的论文" placeholder="搜索标题、编号或课题" value={query}
          onChange={e => setQuery(e.target.value)} onKeyDown={e => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return;
            // On close, focus returns to the trigger. Its default Enter action would reopen the dialog.
            e.preventDefault();
            if (ready && rows.length === 1) onOpen(rows[0].id);
          }}/>
        <select aria-label="按阶段筛选论文" value={stage} onChange={e => setStage(e.target.value)}>
          <option value="all">所有阶段</option>
          {STAGES.map(s => <option value={s} key={s}>{STAGE_LABELS[s]}</option>)}
        </select>
      </div>
      {error ? <div role="alert" className="academic-inline-error">{error}<button onClick={onRetry}>重新读取</button></div>
        : loading ? <p role="status">正在读取论文列表…</p>
        : !rows.length ? <p role="status">{groups.current.length ? '没有符合条件的论文' : '还没有可打开的论文'}</p>
        : <nav className="paper-switcher-list" aria-label="当前论文">
          {rows.map(p => {
            const title = projectDisplayTitle(p);
            return <button key={p.id} onClick={() => onOpen(p.id)} aria-current={p.id === current ? 'page' : undefined}>
              <span><strong>{p.id}</strong>{title !== p.id && <span title={title}>{title}</span>}</span>
              <small>{STAGE_LABELS[p.stage]}</small>
              {p.id === current && <Check size={16} aria-hidden="true"/>}
            </button>;
          })}
        </nav>}
      <footer>
        <button onClick={onDirectory}>全部论文<ArrowUpRight size={15}/></button>
        <button onClick={onHelp} title="使用说明" aria-label="使用说明"><CircleHelp size={17}/></button>
        <button className="academic-primary" onClick={onCreate}><Plus size={15}/>新建或导入</button>
      </footer>
    </div>
  </HubDialog>;
}
