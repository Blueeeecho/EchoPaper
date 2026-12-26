import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { academicPath, type AcademicRoute } from '../../src/academic/navigation.ts';
import { findWorkspaceInstance, probeWorkspacePort, sameWorkspacePath } from '../../scripts/graceful-stop.mjs';
import { internalRoot } from '../layout.ts';
import { HttpError } from '../security.ts';
import { contains } from '../workspace/paths.ts';
import { readBytes, readPaperText } from './paths.ts';
import { assertBindingWorkspace, scopedPaperRoot, type Binding } from './profile.ts';

type Options = { section?: string; file?: string; port?: number; start?: boolean };
const sections = ['home','topics','experiments','results','papers','library','progress','presentations'] as const;
const projectViews = ['writing','reviews','submissions','history','settings','backups'] as const;

// Reuse the actual application's route encoder. There is no second frontend,
// permission model, data store or HTTP listener inside the plugin.
async function destination(binding: Binding, { section, file }: Options) {
  const name = section ?? (binding.project ? 'writing' : binding.topic ? 'topics' : 'home');
  const top = sections.find(item => item === name);
  if (file !== undefined && name !== 'writing') throw new HttpError(400, '--file requires a paper and its writing view.');
  if (top) return academicPath({section:top,topicId:binding.topic});
  const paperView = projectViews.find(item => item === name);
  if (!paperView) throw new HttpError(400, 'Unknown workbench section.');
  if (!binding.project) throw new HttpError(400, 'Use a paper binding or --workspace with --project ID for this view.');
  const route: AcademicRoute = {section:'papers',paperId:binding.project,paperView};
  const root = await scopedPaperRoot(binding, binding.project);
  if (file !== undefined) {
    route.paperFile = (await readPaperText(root,file)).path;
  }
  return academicPath(route);
}

async function savedPort(workspace: string) {
  try {
    const marker = JSON.parse((await readBytes(internalRoot(workspace),'_system/runtime/instance.json',8192)).toString('utf8'));
    if (sameWorkspacePath(workspace,marker.root)) return marker.port;
  } catch { /* A stale or missing marker can be recovered through the normal launcher ports. */ }
}

async function installedInsideWorkspace(workspace: string, launcher: string) {
  const selected = await fs.stat(workspace);
  for (let parent = path.dirname(launcher); ; parent = path.dirname(parent)) {
    const dir = await fs.stat(parent);
    if (dir.dev === selected.dev && dir.ino === selected.ino) return true;
    if (path.dirname(parent) === parent) return false;
  }
}

async function startOriginal(workspace: string) {
  // A standalone bundle may only use an installation explicitly provided by the caller.
  const sourceLauncher = import.meta.url.endsWith('/server/plugin/ui.ts')
    ? fileURLToPath(new URL('../../scripts/control.mjs', import.meta.url)) : undefined;
  const configured = process.env.ECHOPAPER_CONTROL_PATH;
  if (configured && (!path.isAbsolute(configured) || path.basename(configured)!=='control.mjs'))
    throw new HttpError(400,'ECHOPAPER_CONTROL_PATH must be the absolute path to an installed control.mjs.');
  // Only the copy shipped inside a signed-layout app may auto-discover its companion.
  const bundledLauncher = import.meta.url.endsWith('.app/Contents/Resources/workbench/plugin/dist/cli.mjs')
    ? fileURLToPath(new URL('../../_system/scripts/control.mjs',import.meta.url)) : undefined;
  const candidate = configured || sourceLauncher || bundledLauncher;
  if (!candidate || !await fs.lstat(candidate).then(s=>s.isFile(),()=>false))
    throw new HttpError(404,'Open this workspace in EchoPaper Desktop or set ECHOPAPER_CONTROL_PATH to the installed control.mjs.');
  const launcher = await fs.realpath(candidate);
  const trustedSource = sourceLauncher && await fs.realpath(sourceLauncher).catch(()=>undefined);
  if (launcher!==trustedSource && (contains(workspace,candidate) || await installedInsideWorkspace(workspace,launcher)))
    throw new HttpError(403,'The selected data workspace cannot supply its own control.mjs.');
  await new Promise<void>((resolve,reject)=>{
    const child = spawn(process.execPath,[launcher,'start','--workspace',workspace,'--plugin','--no-open'],{
      cwd:path.dirname(path.dirname(launcher)),stdio:['ignore',process.stderr,process.stderr],windowsHide:true,shell:false,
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
  await assertBindingWorkspace(binding);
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
      : 'Open this workspace in EchoPaper Desktop or use ui --start with an installed launcher.');
  }
  if (binding.workspaceId && (!('workspaceId' in instance.health) || instance.health.workspaceId !== binding.workspaceId))
    throw new HttpError(409, 'The running workbench belongs to a different workspace identity. Reopen the selected workspace.');
  // A healthy API can run without a built frontend. Verify the page before
  // offering its URL, without following redirects off the loopback origin.
  const base = 'http://127.0.0.1:'+instance.port+'/';
  const shell = await fetch(base, {
    method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(3000),
  }).catch(() => null);
  if (!shell?.ok || !/^text\/html(?:;|$)/i.test(shell.headers.get('content-type') ?? '')) {
    throw new HttpError(503, 'The workbench API is running but its web page is unavailable. Check the installed app or build its frontend.');
  }
  await assertBindingWorkspace(binding);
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
