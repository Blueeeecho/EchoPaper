import { randomUUID } from 'node:crypto';
import type { Build, BuildService, Project } from '../../shared/types.ts';
import { createBuildService } from '../builds.ts';
import { fingerprint, sourceFiles, targetSource } from '../compile-utils.ts';
import { assertNoSymlinks, HttpError, registeredRoot } from '../security.ts';
import { withLock } from '../storage.ts';
import { workspaceMaintenance } from '../maintenance.ts';
import { addFigure, applyChange, inspectChange, previewChange, recoverChanges, undoChange } from './changes.ts';
import { coordinate } from './coordination.ts';
import { paperPath, readBytes } from './paths.ts';
import { assertBindingWorkspace, scopedPaperIds, scopedPaperRoot, type Binding } from './profile.ts';
import { auditCitations, listPapers, paperContext, readPaper, searchPaper, traceEvidence } from './read.ts';
import { parseTool, type Operation } from './tools.ts';
import { resolvePaper } from './resolve.ts';
import { writingSources } from './sources.ts';
import { writingCheck } from './writing-check.ts';

export type CreatePaper = (args:Extract<Operation,{name:'paper_create'}>['args'])=>Promise<unknown>;

async function existingProject(workspace:string,id:string) {
  const root=await registeredRoot(workspace,id);
  const project=JSON.parse((await readBytes(root,'project.json',256*1024)).toString()) as Project;
  if (project.id!==id || !Array.isArray(project.targets)) throw new HttpError(422,'Invalid project manifest.');
  if (project.trashed || project.archived) throw new HttpError(409,'Restore the project before using this operation.');
  return {root,project};
}

async function checkSource(workspace:string,id:string,targetId:string) {
  const {root,project}=await existingProject(workspace,id);
  const target=project.targets.find(t=>t.id===targetId);
  if (!target) throw new HttpError(404,'Unknown build target.');
  await assertNoSymlinks(root,paperPath(target.main));
  const source=await targetSource(workspace,id,targetId);
  if (source.target.main!==target.main) throw new HttpError(409,'Target changed. Reopen the paper context.');
  const files=await sourceFiles(source.sourceDirectory,source.main,{strict:true});
  if (!files.some(f=>f.path===source.main)) throw new HttpError(404,'Main file not found.');
  return {main:target.main,hash:fingerprint(files)};
}

function summary(b:Build) {
  const {id,projectId,targetId,status,sourceHash,stale,createdAt,finishedAt,reason}=b;
  const pdf=b.status==='succeeded' && typeof b.pdf==='string' && /^[^\\/:]+\.pdf$/i.test(b.pdf) ?
    'build/'+id+'/artifacts/'+b.pdf : undefined;
  return {buildId:id,projectId,targetId,status,sourceHash,stale,createdAt,finishedAt,reason,pdf,
    diagnostics:b.diagnostics.slice(0,50).map(d=>({...d,message:String(d.message).slice(0,1600)})),
    truncated:b.diagnostics.length>50};
}

// Status inspection is a pure disk read. Starting BuildService here would mark
// tasks in a different process as interrupted.
async function buildStatus(workspace:string,id:string,buildId:string) {
  const {root}=await existingProject(workspace,id);
  const b=JSON.parse((await readBytes(root,'build/'+buildId+'/build.json',4*1024*1024)).toString()) as Build;
  if (b.id!==buildId || b.projectId!==id || !Array.isArray(b.diagnostics)) throw new HttpError(404,'Unknown build.');
  const current=await checkSource(workspace,id,b.targetId).catch(()=>undefined);
  b.stale=!current || current.hash!==b.sourceHash || (!!b.expectedTargetMain && b.expectedTargetMain!==current.main);
  return summary(b);
}

export async function runCoordinated(workspace:string,op:Operation,builds?:BuildService,
                                      notify?:(id:string,path:string)=>void,create?:CreatePaper) {
  if (op.name!=='paper_create' && op.name!=='figure_add' && op.name!=='build_start' && op.name!=='change_preview' && op.name!=='change_apply' && op.name!=='change_undo') {
    throw new HttpError(403,'This operation cannot be delegated.');
  }
  return withLock('plugin:'+workspace,()=>workspaceMaintenance(workspace).withOperation(async()=>{
    if (op.name==='paper_create') {
      if (!create) throw new HttpError(503,'Start the local EchoPaper workbench for this workspace before creating a paper. No paper was created.');
      return create(op.args);
    }
    const id=op.args.projectId;
    const {root}=await existingProject(workspace,id);
    if (op.name==='build_start') return startBuild(workspace,root,op,builds);
    await recoverChanges(root);
    if (op.name==='figure_add') {
      const result=await addFigure(root,op.args);
      notify?.(id,result.path);
      return result;
    }
    if (op.name==='change_preview') return previewChange(root, op.args);
    const {changeId,confirmHash}=op.args;
    const result=await (op.name==='change_apply'?applyChange:undoChange)(root,changeId,confirmHash);
    notify?.(id,result.path);
    return result;
  }));
}

async function startBuild(workspace:string,root:string,op:Extract<Operation,{name:'build_start'}>,attached?:BuildService) {
  const {projectId:id,targetId,expectedSourceHash,requestId}=op.args;
  const source=await checkSource(workspace,id,targetId);
  if (op.args.expectedTargetMain!==undefined && source.main!==op.args.expectedTargetMain)
    throw new HttpError(409,'Build target entry changed. Resolve the paper and verify the selected main file.');
  if (source.hash!==expectedSourceHash) throw new HttpError(409,'Source changed. Inspect the new target hash before compiling.');
  await assertNoSymlinks(root,'build',true);
  const standalone=attached?undefined:createBuildService({workspaceRoot:workspace,onlyProject:id,emit:()=>{}});
  const service=attached??standalone!;
  try {
    let b=await service.request(id,targetId,{runId:'plugin',offline:true,idempotencyKey:requestId||randomUUID(),
      expectedSourceHash,expectedTargetMain:source.main});
    // A standalone invocation holds the lease until its frozen build finishes.
    // A running workbench owns its own queue and returns a pollable ID immediately.
    if (standalone) b=await standalone.waitForCompletion(b.id);
    return summary(b);
  } finally { await standalone?.close(); }
}

export async function invokeTool(binding:Binding,name:string,raw:unknown):Promise<unknown> {
  const op=parseTool(binding,name,raw);
  const w=binding.workspace;
  const validate = async () => {
    await assertBindingWorkspace(binding);
    const id = op.args.projectId ?? binding.project;
    if (binding.topic && id && op.name!=='paper_create') await scopedPaperRoot(binding, id);
  };
  await validate();
  switch(op.name) {
    case 'paper_resolve': return resolvePaper(binding,op.args);
    case 'writing_sources': return writingSources(binding,op.args);
    case 'writing_check': return writingCheck(binding,op.args);
    case 'paper_context': {
      const id=op.args.projectId??binding.project;
      return id ? paperContext(w,id,binding) : listPapers(w,binding.topic ? scopedPaperIds(w,binding.topic) : undefined,binding);
    }
    case 'paper_read': return readPaper(w,op.args.projectId,op.args);
    case 'paper_search': return searchPaper(w,op.args.projectId,op.args);
    case 'citation_audit': return auditCitations(w,op.args.projectId);
    case 'evidence_trace': return traceEvidence(w,op.args.projectId,op.args,binding.topic);
    case 'build_status': return buildStatus(w,op.args.projectId,op.args.buildId);
    case 'change_inspect': return inspectChange((await existingProject(w,op.args.projectId)).root,op.args.changeId);
    default: return coordinate(w,op,()=>runCoordinated(w,op),validate);
  }
}
