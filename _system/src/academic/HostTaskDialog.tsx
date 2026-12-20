import {useEffect, useRef, useState} from 'react';
import {Check, LoaderCircle, Send} from 'lucide-react';
import {hostTaskLabels, type HostChoices, type HostReceipt, type HostTask} from '../../shared/host-handoff';
import {api, ApiError} from '../api';
import {hostRequestEvent} from '../hostHandoff';
import HubDialog from './HubDialog';
import './host-task.css';

function post<T>(action: 'targets'|'send', body: unknown) {
  return api<T>('/api/host/' + action, {
    method: 'POST', headers: {'X-EchoPaper-Handoff':'1'}, body: JSON.stringify(body), timeoutMs: 35_000,
  });
}

const receipts: Record<HostReceipt, string> = {
  queued: '已加入 Codex 会话队列。请在该会话中查看执行和回复。',
  started: '宿主已接受启动请求。请在宿主中查看进度和回复。',
  draft: '已请求打开 Antigravity 草稿。请在应用中核对工作区并发送。',
};
type Dialog = { task: HostTask; choices?: HostChoices; error?: string; receipt?: HostReceipt };

export default function HostTaskDialog() {
  const [dialog, setDialog] = useState<Dialog>();
  const [target, setTarget] = useState('');
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const generation = useRef(0);

  useEffect(() => {
    function requested(event: Event) {
      if (busy.current) return;
      const task = (event as CustomEvent<HostTask>).detail;
      const version = ++generation.current;
      setTarget('');
      setDialog({task});
      void post<HostChoices>('targets', task).then(choices => {
        if (generation.current !== version) return;
        setTarget(choices.preferred ?? '');
        setDialog({task, choices});
      }).catch(error => {
        if (generation.current !== version) return;
        setDialog({task, error: error instanceof ApiError && error.status === 404
          ? '当前服务尚未启用宿主交接。保存工作后，请用插件模式启动工作台。'
          : error.message || '无法读取宿主会话。'});
      });
    }
    window.addEventListener(hostRequestEvent, requested);
    return () => { generation.current++; window.removeEventListener(hostRequestEvent, requested); };
  }, []);

  if (!dialog) return null;
  const {task, choices, receipt, error} = dialog;
  const targets = choices?.targets ?? [];
  const selected = targets.find(item => item.id === target);
  const isCodex = target.startsWith('codex:');
  const loading = !choices && !error;
  const done = !!(error || receipt);
  function close() {
    if (!busy.current) { generation.current++; setDialog(undefined); }
  }

  async function send() {
    if (!choices || !selected || busy.current || done) return;
    busy.current = true;
    setSending(true);
    try {
      const result = await post<{status: HostReceipt}>('send', {...task, target, ticket: choices.ticket});
      setDialog({task, choices, receipt: result.status});
    } catch (cause) {
      setDialog({task, choices, error: cause instanceof ApiError && !cause.data?.uncertain
        ? cause.message : '暂时无法确认是否送达，请先在宿主中核对，避免重复发送。'});
    } finally {
      busy.current = false;
      setSending(false);
    }
  }

  return <HubDialog title={hostTaskLabels[task.kind]} onClose={close} closeDisabled={sending}>
    <div className="academic-form ep-host-task">
      {loading && <p role="status"><LoaderCircle className="spin" size={15}/> 正在查找本工作区的宿主会话…</p>}
      {choices && targets.length > 0 && <label>交给哪个会话
        <select aria-label="目标会话" value={target} disabled={sending || done} onChange={e => setTarget(e.target.value)}>
          <option value="" disabled>选择会话或宿主</option>
          {targets.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>}
      {choices && !targets.some(t => t.id.startsWith('codex:')) &&
        <p role="status">未找到可接收任务的 Codex 会话。请在 Codex 中打开这个工作区并开始会话，再重新打开这里。</p>}
      <p className="ep-host-task-label">任务内容</p>
      <pre tabIndex={0}>{task.text}</pre>
      {receipt ? <p role="status"><Check size={16}/> {receipts[receipt]}</p> :
       error ? <p role="alert">{error}</p> :
       target === 'antigravity' ? <p>仅打开预填草稿，需在 Antigravity 中发送。</p> :
       <p>仅发送上方文字。所选宿主按自身权限访问材料、执行任务并回复。</p>}
      <footer>
        <button type="button" className="academic-secondary" disabled={sending} onClick={close}>{done ? '关闭' : '取消'}</button>
        {!done && <button type="button" className="academic-primary" disabled={sending || !selected} onClick={() => void send()}>
          {sending ? <LoaderCircle className="spin" size={14}/> : <Send size={14}/>}
          {sending ? '正在交接…' : isCodex ? '发送到 Codex' : target === 'antigravity' ? '打开草稿' :
            target === 't3' ? '发送到 T3 Code' : target === 'orca' ? '发送到 Orca' : '发送任务'}
        </button>}
      </footer>
    </div>
  </HubDialog>;
}
