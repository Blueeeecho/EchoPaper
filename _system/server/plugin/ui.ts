import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { academicPath, type AcademicRoute } from '../../src/academic/navigation.ts';
import { findWorkspaceInstance, probeWorkspacePort, sameWorkspacePath } from '../../scripts/graceful-stop.mjs';
import { assertNoSymlinks, HttpError, registeredRoot } from '../security.ts';
import { readBytes, readPaperText } from './paths.ts';
import type { Binding } from './profile.ts';

type Options = { section?: string; file?: string; port?: number; start?: boolean };
const sections = ['home','topics','experiments','results','papers','library','progress','presentations'] as const;
const projectViews = ['writing','reviews','submissions','history','settings','backups'] as const;

// Reuse the actual application's route encoder. There is no second frontend,
// permission model, data store or HTTP listener inside the plugin.
async function destination(binding: Binding, { section, file }: Options) {
  const name = section ?? (binding.project ? 'writing' : 'home');
  const top = sections.find(item => item === name);
  if (file !== undefined && name !== 'writing') throw new HttpError(400, '--file requires a paper and its writing view.');
  if (top) return academicPath({section:top});
  const paperView = projectViews.find(item => item === name);
  if (!paperView) throw new HttpError(400, 'Unknown workbench section.');
  if (!binding.project) throw new HttpError(400, 'Use a paper binding or --workspace with --project ID for this view.');
  const route: AcademicRoute = {section:'papers',paperId:binding.project,paperView};
  if (file !== undefined) {
    const root = await registeredRoot(binding.workspace,binding.project);
    route.paperFile = (await readPaperText(root,file)).path;
  }
  return academicPath(route);
}

async function savedPort(workspace: string) {
  try {
    const marker = JSON.parse((await readBytes(workspace,'_system/runtime/instance.json',8192)).toString('utf8'));
    if (sameWorkspacePath(workspace,marker.root)) return marker.port;
  } catch { /* A stale or missing marker can be recovered through the normal launcher ports. */ }
}

// Starting a checkout executes local code. This path is CLI-only, requires
// --start, and is never reached from an MCP request or an ordinary URL lookup.
async function startOriginal(workspace: string) {
  const launcher = await assertNoSymlinks(workspace,'_system/scripts/control.mjs',true);
  if (!await fs.stat(launcher).then(s=>s.isFile(),()=>false)) {
    throw new HttpError(404,'The full workbench is not installed here. Start EchoPaper Desktop with this workspace first.');
  }
  await new Promise<void>((resolve,reject)=>{
    const child = spawn(process.execPath,[launcher,'start','--no-open'],{
      cwd:workspace,env:{...process.env,ECHOPAPER_EXTERNAL_HARNESS:'1'},stdio:['ignore',process.stderr,process.stderr],windowsHide:true,shell:false,
    });
    child.once('error',reject);
    child.once('exit',code=>code===0 ? resolve() : reject(new HttpError(503,'The workbench could not start. Check the original launcher output.')));
  });
}

export async function workbenchUrl(binding: Binding, options: Options = {}): Promise<string> {
  const {port,start} = options;
  if (port!==undefined && (!Number.isInteger(port)||port<1024||port>65535||start)) {
    throw new HttpError(400,'Choose an existing --port from 1024 to 65535 or use --start.');
  }
  const route = await destination(binding,options);
  const { workspace } = binding;
  const locate = async () => port !== undefined
    ? probeWorkspacePort(port,workspace)
    : findWorkspaceInstance(workspace,{preferredPort:await savedPort(workspace)});
  let instance = await locate();
  if (!instance && start) {
    await startOriginal(workspace);
    instance = await locate();
  }
  if (!instance || instance.health.capabilities?.academicWorkspace !== true) {
    throw new HttpError(409,port !== undefined
      ? 'This port does not identify the full EchoPaper workbench for the selected workspace.'
      : 'Start the full workbench for this workspace. On a trusted EchoPaper source checkout you can use ui --start.');
  }
  // A healthy API can run without a built frontend. Verify the page before
  // offering its URL, without following redirects off the loopback origin.
  const base = 'http://127.0.0.1:'+instance.port+'/';
  const shell = await fetch(base, {
    method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(3000),
  }).catch(() => null);
  if (!shell?.ok || !/^text\/html(?:;|$)/i.test(shell.headers.get('content-type') ?? '')) {
    throw new HttpError(503, 'The workbench API is running but its web page is unavailable. Check the installed app or build its frontend.');
  }
  return base+'?plugin=1#'+route;
}

export async function openWorkbench(binding: Binding, options: Options & {noOpen?:boolean}) {
  const url = await workbenchUrl(binding,options);
  if (!options.noOpen) {
    const windows = process.platform==='win32';
    const command = windows ? 'rundll32.exe' : process.platform==='darwin' ? '/usr/bin/open' : 'xdg-open';
    const args = windows ? ['url.dll,FileProtocolHandler',url] : [url];
    await new Promise<void>(resolve=>{
      const child = spawn(command,args,{stdio:'ignore',shell:false,windowsHide:true});
      const warn = () => { process.stderr.write('Open the verified URL in your browser.\n');resolve(); };
      child.once('error',warn);
      child.once('exit',code=>code===0?resolve():warn());
    });
  }
  process.stdout.write(url+'\n');
}
