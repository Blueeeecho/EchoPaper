import path from 'node:path';
import { createReadStream } from 'node:fs';
import { parseArgs } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { HttpError } from '../security.ts';
import { serveMcp } from './mcp.ts';
import { invokeTool } from './operations.ts';
import { bind, inspectBinding, loadBinding, resolveBinding } from './profile.ts';
import { listTools } from './tools.ts';

const help = `echopaper • local research workspace
  bind --workspace /absolute/directory [--topic ID] [--project PAPER_ID]
       [--allow-write] [--allow-build] [--expected-hash HASH]
  profile                                 Inspect a saved binding and its hash
  config                                  Print a local stdio MCP server entry
  mcp                                     Start stdio transport
  ui [--section NAME] [--file PATH] [--no-open] [--port PORT | --start]
      Open the original workbench. --start uses the source CLI installation
      or the absolute installed script in ECHOPAPER_CONTROL_PATH.
      Workspace: home, topics, experiments, results, papers, library, progress, presentations
      Paper: writing, reviews, submissions, history, settings, backups
  tools                                   List available tools and input schemas
  projects | project ID                   Inspect papers and configured targets
  file read ID PATH | search ID TEXT      Read a text file or find source lines
  references audit ID [--offline]         Audit local citations and BibTeX
  evidence ID PATH                        Trace linked evidence
  compile ID TARGET [--expected-hash HASH] [--wait]
  build status ID BUILD_ID                Check diagnostics and staleness
  call TOOL [--input FILE|-]              Invoke with JSON arguments (default {})

Choose --profile NAME (default: default) or --workspace /absolute/directory.
Select a workspace, research project directory, or paper directory. On a
workspace use --topic ID for a research project or --project ID for a paper.
Write and build access require their own flags. Bindings are never selected by cwd.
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

async function main() {
  const {positionals:[cmd,...args],values:v}=parseArgs({
    allowPositionals:true, options:{
      help:{type:'boolean',short:'h'},profile:{type:'string'},workspace:{type:'string'},topic:{type:'string'},project:{type:'string'},
      'allow-write':{type:'boolean'},'allow-build':{type:'boolean'},'expected-hash':{type:'string'},
      section:{type:'string'},file:{type:'string'},'no-open':{type:'boolean'},start:{type:'boolean'},
      port:{type:'string'},offline:{type:'boolean'},wait:{type:'boolean'},input:{type:'string'},
    }
  });
  if (v.help || !cmd || cmd==='help') { process.stdout.write(help); return; }
  const count=(n:number)=>{if(args.length!==n) usage('Incorrect number of arguments for '+cmd+'.');};
  const profile=v.profile??'default';
  if (cmd!=='ui' && [v.port,v.section,v.file,v['no-open'],v.start].some(x=>x!==undefined)) usage('Unexpected workbench option.');
  if (v.port!==undefined && !/^[0-9]{1,5}$/.test(v.port)) usage('Invalid workbench port.');
  if (v['expected-hash']!==undefined && !['bind','compile'].includes(cmd)) usage('Unexpected --expected-hash.');
  if (v.input!==undefined && cmd!=='call') usage('--input requires call.');
  if (v.offline && cmd!=='references') usage('Only references audit accepts --offline. Compiles are always offline.');
  if (v.wait && cmd!=='compile') usage('--wait requires compile.');
  if (cmd==='bind' && v.workspace===undefined) usage('Specify --workspace to create a binding.');
  if (v.workspace!==undefined && (cmd==='profile'||(v.profile!==undefined && cmd!=='bind'))) usage('Choose a saved profile or an explicit workspace.');
  if (v.workspace===undefined && (v.topic!==undefined||v.project!==undefined||v['allow-write']||v['allow-build'])) usage('A saved profile cannot be overridden.');
  const direct={workspace:v.workspace!,topic:v.topic,project:v.project,allowWrite:!!v['allow-write'],allowBuild:!!v['allow-build']};
  if (cmd==='bind') {count(0);return bind(profile,direct,v['expected-hash']??null);}
  if (cmd==='profile') {count(0);return inspectBinding(profile);}
  const binding=v.workspace!==undefined?await resolveBinding(direct):(await loadBinding(profile)).binding;
  const invoke=(name:string,data:unknown)=>invokeTool(binding,name,data);
  const [first,second,third]=args;
  switch(cmd) {
    case 'config': {
      count(0);
      const entry=path.resolve(process.argv[1]);
      const run=entry.endsWith('.ts')?['--import',import.meta.resolve('tsx'),entry]:
        path.basename(entry)==='echopaper.mjs'?[entry,'plugin']:[entry];
      const selection=v.workspace===undefined?['--profile',profile]:[
        '--workspace',binding.workspace,...(binding.topic?['--topic',binding.topic]:[]),...(binding.project?['--project',binding.project]:[]),
        ...(binding.allowBuild?['--allow-build']:[]),...(binding.allowWrite?['--allow-write']:[])];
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
    case 'projects': count(0);return invoke('paper_context',{});
    case 'project': count(1);return invoke('paper_context',{projectId:first});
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
      if (expectedSourceHash===undefined) {
        const info=await invoke('paper_context',{projectId:first}) as {targets:{id:string;sourceHash:string|null}[]};
        const hash=info.targets.find(t=>t.id===second)?.sourceHash;
        if (!hash) throw new HttpError(422,'The target or its local sources are unavailable.');
        expectedSourceHash=hash;
      }
      type Job={buildId:string;status:string};
      let job=await invoke('build_start',{projectId:first,targetId:second,expectedSourceHash}) as Job;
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
  process.stderr.write(JSON.stringify({status,error})+'\n');
  process.exitCode=status===400?2:1;
}
