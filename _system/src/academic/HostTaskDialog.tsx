import {useCallback, useEffect, useRef, useState} from 'react';
import {ArrowRight, Check, FileText, LoaderCircle, RefreshCw, Send} from 'lucide-react';
import {antigravityDraftUrl, hostTaskLabels, type HostChoices, type HostReceipt, type HostTask} from '../../shared/host-handoff';
import {api, ApiError} from '../api';
import {hostRequestEvent, reviewFocus, reviewRequest, writingScopeLabels, writingTask,
  type HostRequest, type ReviewFocus, type WritingRequest, type WritingScope} from '../hostHandoff';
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
type WritingDraft = { request: WritingRequest; scope: WritingScope; instructions: string; compile: boolean };
const staleWriting = '当前论文、目标或保存版本已变化或无法核实。请返回稿件核对后重新发起交接。';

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
  const [writing, setWriting] = useState<WritingDraft>();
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
    const requested = (event: Event) => {
      if (busy.current) return;
      const request = (event as CustomEvent<HostRequest | WritingRequest>).detail;
      if ('writing' in request) {
        generation.current++;
        setDialog(undefined);
        setWriting({request, scope:request.writing.selection.length ? 'selection' : 'file', instructions:'', compile:false});
      } else {
        setWriting(undefined);
        lookup(request);
      }
    };
    window.addEventListener(hostRequestEvent, requested);
    return () => { generation.current++; window.removeEventListener(hostRequestEvent, requested); };
  }, [lookup]);

  function close() {
    if (!busy.current) {
      generation.current++;
      setDialog(undefined);
      setWriting(undefined);
    }
  }

  if (!dialog && writing) {
    const {request, scope, instructions, compile} = writing;
    const {projectId, targetLabel, path, selection} = request.writing;
    return <HubDialog title={hostTaskLabels.write} onClose={close} initialFocus="#ep-host-writing-instructions">
      <form className="ep-host-task ep-host-writing" onSubmit={event => {
        event.preventDefault();
        if (instructions.trim()) lookup(writingTask(request, scope, instructions, compile));
      }}>
        <div className="academic-form">
          <div className="ep-host-writing-context">
            <FileText size={17} aria-hidden="true"/>
            <div><strong>{projectId} · {targetLabel}</strong><small>{path}</small></div>
          </div>
          <label>本次写作要求
            <textarea id="ep-host-writing-instructions" value={instructions} rows={4} required maxLength={3000}
              placeholder="例如：改写本节开头，明确比较条件，保留已有实验数值和引用。"
              onChange={event => setWriting({...writing, instructions:event.target.value})}/>
          </label>
          <label>修改范围
            <select value={scope} onChange={event => setWriting({...writing, scope:event.target.value as WritingScope})}>
              {Object.entries(writingScopeLabels).filter(([value]) => value !== 'selection' || selection.length > 0)
                .map(([value,label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          {scope === 'selection' && <p>{selection.join('、')}（结束位置不含）</p>}
          <label className="ep-host-writing-compile">
            <input type="checkbox" checked={compile} onChange={event => setWriting({...writing, compile:event.target.checked})}/>
            写回并核对后编译当前目标
          </label>
          <p>发送即授权宿主按上述范围写回这篇论文。任务只附带定位信息和填写的要求。</p>
        </div>
        <footer>
          <button type="button" className="academic-secondary" onClick={close}>取消</button>
          <button type="submit" className="academic-primary" disabled={!instructions.trim()}>预览并选择宿主<ArrowRight size={14}/></button>
        </footer>
      </form>
    </HubDialog>;
  }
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
  const draftTooLong = target === 'antigravity' && !antigravityDraftUrl(task.text);
  async function send() {
    if (!choices || !selected || busy.current || done || draftTooLong || submitted.current === choices.ticket) return;
    submitted.current = choices.ticket;
    busy.current = true;
    setSending(true);
    try {
      const result = task.kind === 'write' && (!writing || !await writing.request.writing.verify())
        ? {error:staleWriting}
        : await sendHostTask(task, target, choices.ticket);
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
         draftTooLong ? <p role="alert">任务超出 Antigravity 草稿链接限制。可以缩短任务或选择其他宿主。</p> :
         target === 'antigravity' ? <p>仅打开预填草稿，需在 Antigravity 中核对工作区并发送。</p> :
         !available.length ? null :
         <p>{task.kind === 'write' ? '发送上方任务，授权本次写回。宿主按本项目已有权限执行。' : '只发送上方文字。宿主按已有权限读取资料并回复。'}</p>}
      </div>
      <footer>
        <button type="button" className="academic-secondary" disabled={sending} onClick={close}>{done ? '关闭' : '取消'}</button>
        {writing && !dialog.attempted && <button type="button" className="academic-secondary" disabled={sending}
          onClick={() => { generation.current++; setDialog(undefined); }}>修改任务</button>}
        {!done && !!available.length && <button type="button" className="academic-primary" disabled={sending || !selected || draftTooLong} onClick={() => void send()}>
          {sending ? <LoaderCircle className="spin" size={14}/> : <Send size={14}/>}
          {sending ? '正在交接…' : current?.action??'选择宿主'}
        </button>}
      </footer>
    </div>
  </HubDialog>;
}
