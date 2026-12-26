import {useCallback, useEffect, useRef, useState} from 'react';
import {Check, LoaderCircle, RefreshCw, Send} from 'lucide-react';
import {hostTaskLabels, type HostChoices, type HostReceipt, type HostTask} from '../../shared/host-handoff';
import {api, ApiError} from '../api';
import {hostRequestEvent, reviewFocus, reviewRequest, type HostRequest, type ReviewFocus} from '../hostHandoff';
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
const hosts = [
  {id:'codex', label:'Codex', mode:'加入已有会话', action:'发送到 Codex', receipt:'queued'},
  {id:'t3', label:'T3 Code', mode:'原项目新会话', action:'发送到 T3 Code', receipt:'started'},
  {id:'orca', label:'Orca', mode:'本机启动 Codex', action:'发送到 Orca', receipt:'started'},
  {id:'antigravity', label:'Antigravity', mode:'打开待发送草稿', action:'打开草稿', receipt:'draft'},
] as const;
type Host = typeof hosts[number]['id'];
type Dialog = { original:HostRequest; focus:ReviewFocus; task: HostTask; choices?: HostChoices; error?: string; receipt?: HostReceipt; attempted?:boolean };

export async function sendHostTask(task: HostTask, target: string, ticket: string) {
  const expected = hosts.find(h => h.id === 'codex' ? /^codex:.+/.test(target) : h.id === target)?.receipt;
  if (!expected) return {error: '无法识别目标宿主，未发送。'};
  try {
    const result = await post<{status?: unknown} | null>('send', {...task, target, ticket});
    if (result?.status === expected) return {receipt: expected};
  } catch (cause) {
    if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500 && cause.status !== 408 &&
        !cause.data?.uncertain && cause.message) return {error: cause.message};
  }
  // A missing or mismatched receipt can follow a successful dispatch.
  return {error: '暂时无法确认是否送达，请先在宿主中核对，避免重复发送。'};
}

export default function HostTaskDialog() {
  const [dialog, setDialog] = useState<Dialog>();
  const [host,setHost] = useState<Host>();
  const [target, setTarget] = useState('');
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const submitted = useRef<string | undefined>(undefined);
  const generation = useRef(0);

  const lookup=useCallback((original:HostRequest,focus:ReviewFocus='general',preserve?:string)=>{
    if (busy.current) return;
    const version = ++generation.current;
    const task=reviewRequest(original,focus);
    const pending={original,focus,task};
    setTarget('');
    setHost(undefined);
    setDialog(pending);
    void post<HostChoices>('targets', task).then(choices => {
      if (generation.current !== version) return;
      if(!choices?.ticket||!Array.isArray(choices.targets))throw Error('未能读到宿主列表，请重新检测。');
      const preferred=choices.targets.find(t=>preserve!==undefined?t.id===preserve:
        t.id===choices.preferred&&t.id.startsWith('codex:'));
      if(preferred) {
        setTarget(preferred.id);
        setHost(preferred.id.startsWith('codex:')?'codex':hosts.find(h=>h.id===preferred.id)?.id);
      }
      setDialog({...pending, choices});
    }).catch(error => {
      if (generation.current !== version) return;
      setDialog({...pending, error: error instanceof ApiError && error.status === 404
        ? '当前服务未启用宿主交接。保存工作后，请用插件模式启动工作台。'
        : error.message || '无法读取宿主会话。'});
    });
  },[]);
  useEffect(() => {
    const requested=(event: Event)=>lookup((event as CustomEvent<HostRequest>).detail);
    window.addEventListener(hostRequestEvent, requested);
    return () => { generation.current++; window.removeEventListener(hostRequestEvent, requested); };
  }, [lookup]);

  if (!dialog) return null;
  const {original,focus,task, choices, receipt, error} = dialog;
  const targets = choices?.targets ?? [];
  const selected = targets.find(item => item.id === target);
  const sessions = targets.filter(t=>t.id.startsWith('codex:'));
  const available = hosts.filter(h=>h.id==='codex'?sessions.length:targets.some(t=>t.id===h.id));
  const current = available.find(h=>h.id===host);
  const choose=(id:Host)=>{
    setHost(id);
    setTarget(id==='codex'?(sessions.length===1?sessions[0].id:''):id);
  };
  const loading = !choices && !error;
  const done = !!(error || dialog.attempted);
  function close() {
    if (!busy.current) { generation.current++; setDialog(undefined); }
  }

  async function send() {
    if (!choices || !selected || busy.current || done || submitted.current === choices.ticket) return;
    submitted.current = choices.ticket;
    busy.current = true;
    setSending(true);
    try {
      const result = await sendHostTask(task, target, choices.ticket);
      setDialog({original,focus,task, choices, attempted: true, ...result});
    } finally {
      busy.current = false;
      setSending(false);
    }
  }

  return <HubDialog title={hostTaskLabels[task.kind]} onClose={close} closeDisabled={sending}>
    <div className="ep-host-task">
      <div className="academic-form">
        {task.kind==='review'&&!dialog.attempted&&<label className="ep-review-mode">审阅重点
          <select aria-label="审阅重点" value={focus} disabled={sending||loading}
            onChange={e=>lookup(original,e.target.value as ReviewFocus,target)}>
            {Object.entries(reviewFocus).map(([value,mode])=><option key={value} value={value}>{mode.label}</option>)}
          </select>
        </label>}
        {loading && <p role="status"><LoaderCircle className="spin" size={15}/> 正在查找本工作区的宿主会话…</p>}
        {!loading&&!receipt&&!dialog.attempted&&<>
          <div className="ep-host-choice-head"><strong>本机宿主</strong>
            <button type="button" disabled={sending} onClick={()=>lookup(original,focus,target)}><RefreshCw size={13}/>重新检测</button>
          </div>
          {choices&&!available.length&&<p role="status">暂未找到可用目标。可在 Codex 中打开当前工作区并开始会话，或检查本机 T3 Code、Orca 命令和 Antigravity 应用。</p>}
          {available.length>0&&<fieldset className="ep-host-options" aria-label="选择宿主" disabled={sending}>
            {available.map(h=><label key={h.id} className={host===h.id?'is-selected':''}>
              <input type="radio" name="ep-host" checked={host===h.id} onChange={()=>choose(h.id)}/>
              <span><strong>{h.label}</strong><small>{h.mode}</small></span>
            </label>)}
          </fieldset>}
          {host==='codex'&&<label>Codex 会话
            <select aria-label="目标会话" value={target} disabled={sending} onChange={e=>setTarget(e.target.value)}>
              <option value="" disabled>选择当前工作区的会话</option>
              {sessions.map(item=><option key={item.id} value={item.id}>{item.label.replace(/^Codex · /,'')}</option>)}
            </select>
          </label>}
        </>}
        {(dialog.attempted||receipt)&&selected&&<p className="ep-host-receiver">{selected.label}</p>}
        <p className="ep-host-task-label">任务内容</p>
        <pre tabIndex={0}>{task.text}</pre>
      </div>
      <div className="ep-host-note">
        {receipt ? <p role="status"><Check size={16}/> {receipts[receipt]}</p> :
         error ? <p role="alert">{error}</p> :
         target === 'antigravity' ? <p>仅打开预填草稿，需在 Antigravity 中核对工作区并发送。</p> :
         !available.length ? null :
         <p>只发送上方文字。宿主按已有权限读取资料并回复。</p>}
      </div>
      <footer>
        <button type="button" className="academic-secondary" disabled={sending} onClick={close}>{done ? '关闭' : '取消'}</button>
        {!done && !!available.length && <button type="button" className="academic-primary" disabled={sending || !selected} onClick={() => void send()}>
          {sending ? <LoaderCircle className="spin" size={14}/> : <Send size={14}/>}
          {sending ? '正在交接…' : current?.action??'选择宿主'}
        </button>}
      </footer>
    </div>
  </HubDialog>;
}
