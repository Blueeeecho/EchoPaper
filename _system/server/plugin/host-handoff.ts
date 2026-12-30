import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { hostTaskLabels, type HostReceipt, type HostTarget, type HostTask } from '../../shared/host-handoff.ts';
import { HttpError } from '../security.ts';
import { installedHostBridge } from './host-commands.ts';

export interface HostBridge {
  targets(): Promise<HostTarget[]>;
  send(id: string, text: string): Promise<HostReceipt>;
}

async function checkOrigin(request: FastifyRequest) {
  const { host, origin } = request.headers;
  if (!host || !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host) ||
      origin !== 'http://' + host || request.headers['x-echopaper-handoff'] !== '1' ||
      (request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'same-origin') ||
      !/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
    throw new HttpError(403, '只能从本机工作台确认任务。');
  }
}

function fingerprint(task: HostTask, sending: boolean) {
  const allowed = sending ? ['kind','text','ticket','target'] : ['kind','text'];
  if (!task || typeof task.kind !== 'string' || !Object.hasOwn(hostTaskLabels, task.kind)
      || typeof task.text !== 'string' || !task.text.trim() || task.text.includes('\0')
      || Buffer.byteLength(task.text) > 24 * 1024 || Object.keys(task).some(key => !allowed.includes(key))) {
    throw new HttpError(400, '任务内容无效或过长，请缩小所选材料范围。');
  }
  return createHash('sha256').update(task.kind).update('\0').update(task.text).digest('hex');
}

// One short-lived confirmation per dialog. No conversation, model state or
// task text is persisted. Only the host can accept and execute the request.
export function registerHostHandoff(app: FastifyInstance, workspace: string, bridge: HostBridge = installedHostBridge(workspace)) {
  const tickets = new Map<string, { expires: number; hash: string; targets: string[] }>();
  const options = { onRequest: checkOrigin, bodyLimit: 64 * 1024 };
  let lookingUp: Promise<HostTarget[]> | undefined;
  app.post<{Body:HostTask}>('/api/host/targets', options, async request => {
    const hash = fingerprint(request.body, false);
    const targets = await (lookingUp ??= bridge.targets().finally(() => { lookingUp = undefined; }));
    for (const [id, grant] of tickets) if (grant.expires <= Date.now()) tickets.delete(id);
    if (tickets.size >= 64) throw new HttpError(429, '待确认请求过多，稍后重试。');
    const ticket = randomUUID();
    const ids = targets.map(t => t.id);
    const source = 'codex:' + process.env.CODEX_THREAD_ID;
    if (ids.length) tickets.set(ticket, { expires: Date.now() + 300_000, hash, targets: ids });
    return { ticket, targets, preferred: ids.includes(source) ? source : undefined };
  });
  app.post<{Body:HostTask & { ticket:string; target:string }}>('/api/host/send', options, async request => {
    const hash = fingerprint(request.body, true);
    const { ticket, target, text } = request.body;
    const grant = tickets.get(ticket);
    if (!grant || grant.expires <= Date.now() || grant.hash !== hash || !grant.targets.includes(target)) {
      throw new HttpError(409, '任务、目标或确认状态已变化，请关闭后重新打开。');
    }
    // Consume synchronously before the first await. Never retry a host action.
    tickets.delete(ticket);
    try { return { status: await bridge.send(target, text) }; }
    catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(409, '未确认宿主是否接收，请先在对应会话中核对。');
    }
  });
}
