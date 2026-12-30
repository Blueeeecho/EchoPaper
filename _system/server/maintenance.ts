import { HttpError } from './security.ts';

type State = { locked: boolean; active: number };
const states = new Map<string, State>();

// The workbench and the plugin must agree on when a backup can safely start.
export function workspaceMaintenance(root: string) {
  const state = states.get(root) ?? { locked: false, active: 0 };
  states.set(root, state);
  function assertAvailable() {
    if (state.locked) throw new HttpError(503, '工作区正在备份或恢复，请稍后重试。');
  }
  return {
    isLocked: () => state.locked,
    assertAvailable,
    async withOperation<T>(work: () => Promise<T>): Promise<T> {
      assertAvailable();
      state.active++;
      try { return await work(); } finally { state.active--; }
    },
    async withMaintenance<T>(work: () => Promise<T>): Promise<T> {
      if (state.locked || state.active) throw new HttpError(409, '工作区正在维护或写入，请稍后重试。');
      state.locked = true;
      try { return await work(); } finally { state.locked = false; }
    },
  };
}
