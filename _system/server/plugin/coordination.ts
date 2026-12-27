import { randomBytes, createHmac } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { internalRoot } from '../layout.ts';
import { assertNoSymlinks, HttpError } from '../security.ts';
import type { Operation } from './tools.ts';

const runtime = '_system/runtime';
const ownerFile = runtime + '/plugin-owner.json';
type Owner = {pid:number;port:number;secret:string};
const busy = () => new HttpError(409,'Workspace busy or running an older workbench. Retry when idle or restart with the updated workbench. No changes were submitted.');
const alive = (pid:number) => {
  if (!Number.isSafeInteger(pid) || pid<1) return false;
  try { process.kill(pid,0); return true; } catch (e:any) { return e.code!=='ESRCH'; }
};

async function readRecord(workspace:string, name:string) {
  const filename=await assertNoSymlinks(workspace,name,true);
  try {
    const stat=await fs.lstat(filename);
    if (!stat.isFile() || stat.size>2048) throw busy();
    return JSON.parse(await fs.readFile(filename,'utf8'));
  } catch(e:any) { if (e.code!=='ENOENT') throw busy(); }
}

// SQLite owns the OS lock. A process crash releases it without a stale PID file
// takeover race. There are no tables, credentials or papers in this database.
async function tryLease(workspace:string) {
  const dir=await assertNoSymlinks(workspace,runtime,true);
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  const file=await assertNoSymlinks(workspace,runtime+'/plugin-lease.sqlite',true);
  const {DatabaseSync}=await import('node:sqlite');
  const db=new DatabaseSync(file);
  try {
    db.exec('BEGIN EXCLUSIVE');
    return ()=>db.close();
  } catch(e:any) {
    db.close();
    if (e.errcode===5 || e.errcode===6) return null;
    throw e;
  }
}

export function proof(secret:string, challenge:string) {
  return createHmac('sha256',secret).update(challenge).digest('hex');
}

export async function claimWorkbench(workspace:string) {
  workspace=internalRoot(workspace);
  let release=await tryLease(workspace);
  for (let i=0; !release && i<50; i++) {
    await delay(100);
    release=await tryLease(workspace);
  }
  if (!release) throw busy();
  const secret=randomBytes(32).toString('hex');
  let closed=false;
  return {
    secret,
    async publish(port:number) {
      const file=await assertNoSymlinks(workspace,ownerFile,true);
      const tmp=file+'.'+secret.slice(0,16)+'.tmp';
      await fs.writeFile(tmp, JSON.stringify({pid:process.pid,port,secret}), {flag:'wx',mode:0o600});
      await fs.rename(tmp,file);
    },
    async close() {
      if (closed) return;
      closed=true;
      try {
        if ((await readRecord(workspace,ownerFile))?.secret===secret) {
          await fs.unlink(await assertNoSymlinks(workspace,ownerFile));
        }
      } finally { release(); }
    },
  };
}

async function forward(owner:Owner, op:Operation, validate:()=>Promise<void>) {
  const {port,secret}=owner;
  if (!Number.isInteger(port) || port<1024 || port>65535 || !/^[0-9a-f]{64}$/.test(secret)) throw busy();
  const url='http://127.0.0.1:'+port+'/api/plugin';
  const challenge=randomBytes(24).toString('hex');
  try {
    const response=await fetch(url+'/challenge/'+challenge,{redirect:'error',signal:AbortSignal.timeout(2500)});
    if (!response.ok || (await response.json()).proof!==proof(secret,challenge)) throw busy();
  } catch { throw busy(); }
  await validate();
  // Do not retry a dispatched mutation, including after a timeout.
  try {
    const response=await fetch(url+'/command',{method:'POST',redirect:'error',signal:AbortSignal.timeout(60000),
      headers:{'content-type':'application/json','x-echopaper-session':secret},body:JSON.stringify(op)});
    const data=await response.json();
    if (!response.ok) throw new HttpError(response.status,data.error||'Workbench refused the operation.');
    return data;
  } catch(e) {
    if (e instanceof HttpError) throw e;
    if (op.name==='figure_add') throw new HttpError(503,'Upload response missing. Check the same asset in the workbench before retrying.');
    if (op.name==='paper_create')
      throw new HttpError(503,'Creation response missing. Check the same paper ID and topic before retrying. Do not create a second draft.');
    throw new HttpError(503,'Response missing. Check the proposal or build status before retrying.');
  }
}

export async function coordinate(workspace:string,op:Operation,run:()=>Promise<unknown>,validate:()=>Promise<void>) {
  workspace=internalRoot(workspace);
  for(let attempt=0;attempt<150;attempt++) {
    const release=await tryLease(workspace);
    if (release) {
      try {
        const existing=await readRecord(workspace,runtime+'/instance.json');
        if (existing && (existing.pid===undefined || alive(existing.pid))) throw busy();
        await validate();
        return await run();
      } finally { release(); }
    }
    const owner=await readRecord(workspace,ownerFile);
    if (owner && alive(owner.pid)) return forward(owner,op,validate);
    await delay(40);
  }
  throw busy();
}
