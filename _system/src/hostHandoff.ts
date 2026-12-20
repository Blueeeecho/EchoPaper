import type { HostTask } from '../shared/host-handoff';

export const hostRequestEvent = 'echopaper:host-task';

export function requestHostTask(task: HostTask) {
  window.dispatchEvent(new CustomEvent<HostTask>(hostRequestEvent, { detail: task }));
}
