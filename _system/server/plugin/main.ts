import path from 'node:path';
import { createReadStream } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { HttpError } from '../security.ts';
import { hash } from '../storage.ts';
import { readBytes } from './paths.ts';
import { PLUGIN_VERSION, serveMcp } from './mcp.ts';
import { invokeTool } from './operations.ts';
import { bind, inspectBinding, loadBinding, resolveBinding, scopedPaperIds } from './profile.ts';
import { listPapers } from './read.ts';
import { installedWritingGuide } from './writing.ts';
import { listTools } from './tools.ts';

const help = `echopaper • local research workspace
  bind --workspace /absolute/directory [--topic ID] [--project PAPER_ID]
       [--authoring] [--allow-create] [--allow-write] [--allow-build] [--expected-hash HASH]
  info                                    Show this plugin's version and included skills without a workspace
  profile                                 Inspect a saved binding and its hash
  doctor                                  Check local scope and permissions without printing private details
  config                                  Print a local stdio MCP server entry
  mcp                                     Start stdio transport
  ui [--section NAME] [--file PATH] [--no-open] [--port PORT | --start]
      Open the original workbench. --start uses the source CLI installation
      or the absolute installed script in ECHOPAPER_CONTROL_PATH.
      Workspace: home, topics, experiments, results, papers, library, progress, presentations
      Paper: writing, reviews, submissions, history, settings, backups
  tools                                   List available tools and input schemas
  resolve [ID_OR_TITLE]                   Resolve a single active manuscript (requires --authoring)
  projects | project ID                   Inspect papers and configured targets
  figure add /absolute/path/to/file.pdf --expected-manifest-hash HASH
                                          Add a new PNG, JPEG or PDF to the bound manuscript (up to 3 MiB)
  file read ID PATH | search ID TEXT      Read a text file or find source lines
  references audit ID [--offline]         Audit local citations and BibTeX
  evidence ID PATH                        Trace linked evidence
  compile ID TARGET [--expected-main PATH] [--expected-hash HASH] [--wait]
  build status ID BUILD_ID                Check diagnostics and staleness
  call TOOL [--input FILE|-]              Invoke with JSON arguments (default {})

Choose --profile NAME (default: default) or --workspace /absolute/directory.
Select a workspace, research project directory, or paper directory. On a
workspace use --topic ID for a research project or --project ID for a paper.
--authoring includes linked research records, exact lookup and layout checks.
With --allow-create, authoring can also create a new paper in a workspace or
research project via call paper_create. Single-paper bindings cannot create papers.
For authoring edits or builds, select one paper and use --allow-write or
--allow-build. Bindings are never selected by cwd.
`;

function usage(message:string):never { throw new HttpError(400,message+' See echopaper help.'); }

async function input(file?:string) {
  if (file===undefined) return {};
  const stream=file==='-'?process.stdin:createReadStream(file);
  const chunks:Buffer[]=[];
  let size=0;
  for await (const chunk of stream) {
    size+=chunk.length;
    if (size>8*1024*1024) throw new HttpError(413,'JSON input exceeds 8 MiB.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { return usage('Expected a JSON object.'); }
}

let diagnostic: 'profile' | 'direct' | undefined;

// Never echo exception text: even parser and missing-profile errors may contain private input.
function doctorFailure(status: number, unbound: boolean) {
  const failure = (code: string, error: string, hint: string) => ({ ok: false, status, code, error, hint });
  if (unbound) return failure('profile_missing', 'No saved binding.',
    'Try echopaper doctor --workspace ABS or run echopaper bind --workspace ABS --profile NAME for the intended folder.');
  if (status === 400) return failure('invalid_options', 'Invalid options or binding.',
    'Use echopaper doctor --profile NAME or echopaper doctor --workspace ABS. Do not override a saved profile.');
  if (status === 403) return failure('access_denied', 'The binding or folder is not accessible.',
    'Check local permissions and select a folder inside the authorized scope.');
  if (diagnostic === 'profile' && (status === 404 || status === 409)) return failure('binding_changed',
    'The saved location is missing, moved or changed.',
    'Inspect echopaper profile --profile NAME privately. Run echopaper bind --profile NAME --workspace ABS --expected-hash HASH with the intended scope and grants, then reconnect MCP.');
  if (status === 404) return failure('workspace_missing', 'The selected folder or paper is missing.',
    'Run echopaper doctor --workspace ABS with an existing EchoPaper folder.');
  return failure('binding_invalid', 'The binding or workspace could not be read.',
    'Check the selected folder with echopaper doctor --workspace ABS and verify the profile locally.');
}

// Inspect this installation, never a directory relative to cwd or a bound paper.
// The standalone CLI lives in dist/. Source builds run server/plugin/main.ts.
async function pluginInfo(){
  const packaged=new URL(import.meta.url).pathname.endsWith('.mjs');
  const root=new URL(packaged?'../skills/':'../../plugin/skills/',import.meta.url);
  const skills:string[]=[];
  for(const dir of await readdir(root,{withFileTypes:true})){
    if(!dir.isDirectory()||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(dir.name))continue;
    const file=new URL(dir.name+'/SKILL.md',root);
    if(await lstat(file).then(stat=>stat.isFile(),()=>false))skills.push(dir.name);
  }
  const guide=await installedWritingGuide();
  if(guide&&!skills.includes(guide.skill))skills.push(guide.skill);
  return {name:'echopaper',version:PLUGIN_VERSION,distribution:packaged?'bundle':'source',skills:skills.sort()};
}

async function main() {
  const {positionals:[cmd,...args],values:v}=parseArgs({
    allowPositionals:true, options:{
      version:{type:'boolean',short:'v'},help:{type:'boolean',short:'h'},profile:{type:'string'},workspace:{type:'string'},topic:{type:'string'},project:{type:'string'},
      authoring:{type:'boolean'},'allow-create':{type:'boolean'},'allow-write':{type:'boolean'},'allow-build':{type:'boolean'},'expected-hash':{type:'string'},'expected-main':{type:'string'},
      'expected-manifest-hash':{type:'string'},section:{type:'string'},file:{type:'string'},'no-open':{type:'boolean'},start:{type:'boolean'},
      port:{type:'string'},offline:{type:'boolean'},wait:{type:'boolean'},input:{type:'string'},
    }
  });
  if (v.version) {process.stdout.write(PLUGIN_VERSION+'\n');return;}
  if (v.help || !cmd || cmd==='help') { process.stdout.write(help); return; }
  const count=(n:number)=>{if(args.length!==n) usage('Incorrect number of arguments for '+cmd+'.');};
  if (cmd==='info') {
    count(0);
    if(Object.keys(v).length)usage('info does not accept workspace or profile options.');
    return pluginInfo();
  }
  if (cmd==='doctor') {diagnostic=v.workspace===undefined?'profile':'direct';count(0);}
  const profile=v.profile??'default';
  if (cmd!=='ui' && [v.port,v.section,v.file,v['no-open'],v.start].some(x=>x!==undefined)) usage('Unexpected workbench option.');
  if (v.port!==undefined && !/^[0-9]{1,5}$/.test(v.port)) usage('Invalid workbench port.');
  if (v['expected-hash']!==undefined && !['bind','compile'].includes(cmd)) usage('Unexpected --expected-hash.');
  if (v['expected-main']!==undefined && cmd!=='compile') usage('--expected-main requires compile.');
  if (v['expected-manifest-hash']!==undefined && cmd!=='figure') usage('--expected-manifest-hash requires figure add.');
  if (v.input!==undefined && cmd!=='call') usage('--input requires call.');
  if (v.offline && cmd!=='references') usage('Only references audit accepts --offline. Compiles are always offline.');
  if (v.wait && cmd!=='compile') usage('--wait requires compile.');
  if (cmd==='bind' && v.workspace===undefined) usage('Specify --workspace to create a binding.');
  if (v.workspace!==undefined && (cmd==='profile'||(v.profile!==undefined && cmd!=='bind'))) usage('Choose a saved profile or an explicit workspace.');
  if (v.workspace===undefined && (v.topic!==undefined||v.project!==undefined||v.authoring||v['allow-create']||v['allow-write']||v['allow-build'])) usage('A saved profile cannot be overridden.');
  const direct={workspace:v.workspace!,topic:v.topic,project:v.project,authoring:v.authoring,allowCreate:v['allow-create'],allowWrite:!!v['allow-write'],allowBuild:!!v['allow-build']};
  if (cmd==='bind') {count(0);return bind(profile,direct,v['expected-hash']??null);}
  if (cmd==='profile') {count(0);return inspectBinding(profile);}
  const binding=v.workspace!==undefined?await resolveBinding(direct):(await loadBinding(profile)).binding;
  const invoke=(name:string,data:unknown)=>invokeTool(binding,name,data);
  const [first,second,third]=args;
  switch(cmd) {
    case 'doctor': {
      // List even a single bound paper without scanning its files or fingerprinting builds.
      const ids = binding.project ? [binding.project] : binding.topic ? scopedPaperIds(binding.workspace, binding.topic) : undefined;
      const { papers, truncated } = await listPapers(binding.workspace, ids, binding);
      if (binding.project && !papers.length) throw new HttpError(422, 'The selected paper is unavailable.');
      return {
        ok: true, runtime: { node: process.versions.node, platform: process.platform }, transport: 'stdio',
        binding: diagnostic, scope: binding.project ? 'paper' : binding.topic ? 'topic' : 'workspace',
        papers: { visible: papers.length, archived: papers.filter(p => p.archived).length, truncated },
        permissions: {
          ...(binding.authoring ? {authoring:true, allowCreate:binding.allowCreate===true} : {}),
          allowWrite: papers.some(p => p.permissions.allowWrite),
          allowBuild: papers.some(p => p.permissions.allowBuild),
        },
        tools: listTools(binding).map(tool => tool.name),
      };
    }
    case 'config': {
      count(0);
      const entry=path.resolve(process.argv[1]);
      const run=entry.endsWith('.ts')?['--import',import.meta.resolve('tsx'),entry]:
        path.basename(entry)==='echopaper.mjs'?[entry,'plugin']:[entry];
      const selection=v.workspace===undefined?['--profile',profile]:[
        '--workspace',binding.workspace,...(binding.topic?['--topic',binding.topic]:[]),...(binding.project?['--project',binding.project]:[]),
        ...(binding.authoring?['--authoring']:[]),...(binding.allowCreate?['--allow-create']:[]),...(binding.allowBuild?['--allow-build']:[]),...(binding.allowWrite?['--allow-write']:[])];
      const configDir=v.workspace===undefined ? process.env.ECHOPAPER_CONFIG_DIR : undefined;
      return {mcpServers:{echopaper:{command:process.execPath,args:[...run,'mcp',...selection],
        ...(configDir?{env:{ECHOPAPER_CONFIG_DIR:configDir}}:{})}}};
    }
    case 'ui': {
      count(0);
      const {openWorkbench}=await import('./ui.ts');
      return openWorkbench(binding,{port:v.port===undefined?undefined:Number(v.port),section:v.section,
        file:v.file,start:v.start,noOpen:v['no-open']});
    }
    case 'mcp': count(0);return serveMcp(listTools(binding),invoke);
    case 'tools': count(0);return listTools(binding);
    case 'resolve': count(args.length ? 1 : 0);return invoke('paper_resolve',first === undefined ? {} : {query:first});
    case 'projects': count(0);return invoke('paper_context',{});
    case 'project': count(1);return invoke('paper_context',{projectId:first});
    case 'figure': {
      count(2);
      if (first!=='add' || !path.isAbsolute(second) || !v['expected-manifest-hash'])
        usage('Use figure add with an absolute image filename and --expected-manifest-hash HASH.');
      if (!binding.project || !binding.authoring || !binding.allowWrite)
        throw new HttpError(403,'Figure import requires a single-paper authoring binding with write permission.');
      // The local CLI reads the file. No host filesystem path crosses the tool boundary.
      const filename=path.basename(second);
      const bytes=await readBytes(path.dirname(second),filename,3*1024*1024);
      return invoke('figure_add',{projectId:binding.project,filename,expectedHash:null,
        expectedManifestHash:v['expected-manifest-hash'],contentHash:hash(bytes),contentBase64:bytes.toString('base64')});
    }
    case 'file':
      count(3);if(first!=='read')usage('Expected file read.');
      return invoke('paper_read',{projectId:second,path:third});
    case 'search': count(2);return invoke('paper_search',{projectId:first,query:second});
    case 'references':
      count(2);if(first!=='audit')usage('Expected references audit.');
      return invoke('citation_audit',{projectId:second});
    case 'evidence':count(2);return invoke('evidence_trace',{projectId:first,path:second});
    case 'build':
      count(3);if(first!=='status')usage('Expected build status.');
      return invoke('build_status',{projectId:second,buildId:third});
    case 'compile': {
      count(2);
      let expectedSourceHash=v['expected-hash'];
      let expectedTargetMain=v['expected-main'];
      if (expectedSourceHash===undefined) {
        const info=await invoke('paper_context',{projectId:first}) as {targets:{id:string;main:string;sourceHash:string|null}[]};
        const target=info.targets.find(t=>t.id===second);
        const hash=target?.sourceHash;
        if (!hash) throw new HttpError(422,'The target or its local sources are unavailable.');
        expectedSourceHash=hash;
        expectedTargetMain??=target.main;
      }
      type Job={buildId:string;status:string};
      let job=await invoke('build_start',{projectId:first,targetId:second,expectedSourceHash,expectedTargetMain}) as Job;
      const deadline=Date.now()+16*60*1000;
      while(v.wait && ['running','queued'].includes(job.status)) {
        if (Date.now()>deadline) throw new HttpError(408,'Check build status for '+job.buildId);
        await wait(750);
        job=await invoke('build_status',{projectId:first,buildId:job.buildId}) as Job;
      }
      if (['failed','cancelled'].includes(job.status)) process.exitCode=1;
      return job;
    }
    case 'call': count(1);return invoke(first,await input(v.input));
    default: usage('Unknown command.');
  }
}

try {
  const result=await main();
  if (result!==undefined) process.stdout.write(JSON.stringify(result,null,2)+'\n');
} catch(e:any) {
  const status=e.statusCode??(e.code?.startsWith('ERR_PARSE_ARGS')?400:e.code==='ENOENT'?404:500);
  const error=status===404&&e.code==='ENOENT'?'Missing input or workspace directory.':
    status<500||e instanceof HttpError?e.message:'EchoPaper failed. Check the workspace, binding and local dependencies.';
  const checking = diagnostic || (e.code?.startsWith('ERR_PARSE_ARGS') && process.argv.slice(2).includes('doctor'));
  const report = checking ? doctorFailure(e instanceof SyntaxError ? 422 : ['EACCES','EPERM'].includes(e.code) ? 403 : status,
    e instanceof HttpError && e.message.startsWith('Unbound profile.')) : {status,error};
  process.stderr.write(JSON.stringify(report)+'\n');
  process.exitCode=status===400?2:1;
}
