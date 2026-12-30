// Capture the page identity once. A reused port must not retarget an open editor.
const meta = (name:string) => typeof document==='undefined' ? undefined :
  document.querySelector?.('meta[name="'+name+'"]')?.getAttribute?.('content');
export const portableWorkspace = meta('echopaper-layout') === '2';
export const workspaceToken = meta('echopaper-workspace');
export const workspaceHeaders:Record<string,string> = workspaceToken ? {'X-EchoPaper-Workspace':workspaceToken} : {};

// Legacy tabs retain access to their previous, unprefixed drafts. New workspaces
// never read those keys, including immediately after a move or copy.
export function scopedStorage(open:()=>Storage, scope?:string):Pick<Storage,'getItem'|'setItem'|'removeItem'> {
  const prefix = scope ? 'echopaper:'+scope+':' : '';
  return {
    getItem: key=>open().getItem(prefix+key),
    setItem: (key,value)=>open().setItem(prefix+key,value),
    removeItem: key=>open().removeItem(prefix+key),
  };
}
const scope=portableWorkspace?workspaceToken??undefined:undefined;
export const workspaceLocal = scopedStorage(()=>globalThis.localStorage,scope);
export const workspaceSession = scopedStorage(()=>globalThis.sessionStorage,scope);
