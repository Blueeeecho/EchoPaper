import { MAX_TEXT } from './paths.ts';
import { z } from 'zod';
import { HttpError } from '../security.ts';
import type { Binding } from './profile.ts';

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/);
const file = z.string().min(1).max(1024);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const changeset = {projectId:id, changeId:z.string().regex(/^pc-[a-f0-9-]{36}$/)};
const confirm = {...changeset, confirmHash:digest};
const schema = {
  paper_context: z.strictObject({projectId:id.optional()}),
  paper_read: z.strictObject({projectId:id, path:file, startLine:z.number().int().positive().optional(),
    endLine:z.number().int().positive().optional(), startColumn:z.number().int().positive().optional(), expectedHash:digest.optional()}),
  paper_search: z.strictObject({projectId:id, query:z.string().min(1).max(200), limit:z.number().int().min(1).max(100).optional()}),
  citation_audit: z.strictObject({projectId:id}),
  evidence_trace: z.strictObject({projectId:id, path:file}),
  build_start: z.strictObject({projectId:id, targetId:id, expectedSourceHash:digest, requestId:z.string().min(1).max(128).optional()}),
  build_status: z.strictObject({projectId:id, buildId:id}),
  change_preview: z.strictObject({projectId:id, path:file, expectedHash:digest.nullable(), content:z.string().max(MAX_TEXT), description:z.string().max(1000).optional()}),
  change_inspect: z.strictObject(changeset),
  change_apply: z.strictObject(confirm),
  change_undo: z.strictObject(confirm),
};
export type ToolName = keyof typeof schema;
export type Operation = { [K in ToolName]: {name:K; args:z.infer<(typeof schema)[K]>} }[ToolName];

type Mode = 'read' | 'build' | 'write';
const tools: Record<ToolName,[Mode,string]> = {
  paper_context:['read','List authorized papers and their effective permissions, or inspect one paper, targets with source hashes, files and research basis. Read writingGuide before drafting or reviewing. Omit projectId to discover projects.'],
  paper_read:['read','Read a file or line range. Only complete=true covers the entire file in one response. For full text, start without a range and pass next unchanged until exhausted. Join pages with a newline unless lineClipped is true. expectedHash pins the whole file version.'],
  paper_search:['read','Search text in the bound paper and return source locations for a literal query.'],
  citation_audit:['read','Check citations and BibTeX offline. This does not verify publication or retraction status.'],
  evidence_trace:['read','Find evidence linked to a file and check source versions. Missing evidence or unchanged hashes do not establish scientific validity.'],
  build_start:['build','Explicitly compile a configured target with offline Tectonic. Use its sourceHash from paper_context. Reuse requestId only for an identical retry.'],
  build_status:['read','Read the build status, diagnostics and PDF location. Check stale before relying on the result.'],
  change_preview:['write','Persist a reviewable, single-file proposal only. Supply complete UTF-8 text and the original hash, or null for a new file. Never replace based on a partial read.'],
  change_inspect:['write','Inspect the stored proposal and review its exact changes before applying or undoing.'],
  change_apply:['write','Apply the reviewed proposal only when authorized. Pass the confirmHash returned by preview or inspection. On conflict, reread and compare.'],
  change_undo:['write','Reverse an authorized change only if its applied version remains current. Supply the reviewed confirmHash.'],
};
function visible(binding: Binding, mode:Mode) {
  return mode === 'read' || (mode === 'write' ? binding.allowWrite : binding.allowBuild);
}
export function listTools(binding: Binding) {
  return (Object.keys(tools) as ToolName[]).filter(k=>visible(binding,tools[k][0])).map(name=>{
    const [mode,description] = tools[name];
    const { $schema:_, ...inputSchema } = z.toJSONSchema(schema[name],{target:'draft-7'});
    return {name,description,inputSchema,annotations:{
      readOnlyHint:mode==='read',openWorldHint:false,
      destructiveHint:name==='change_apply'||name==='change_undo',
      idempotentHint:mode==='read'||name==='change_inspect',
    }};
  });
}
export function parseTool(binding: Binding, name: unknown, raw:unknown): Operation {
  if (typeof name!=='string' || !Object.hasOwn(schema,name)) throw new HttpError(400, 'Unknown EchoPaper tool.');
  const key=name as ToolName;
  if (!visible(binding,tools[key][0])) throw new HttpError(403, 'This profile does not grant ' + tools[key][0] + ' access.');
  const parsed=schema[key].safeParse(raw);
  if (!parsed.success) throw new HttpError(400,parsed.error.issues.slice(0,4).map(e=>e.path.join('.')+' '+e.message).join(', '));
  if (binding.project && parsed.data.projectId && binding.project !== parsed.data.projectId) {
    throw new HttpError(403, 'Project is outside the current binding.');
  }
  return {name:key,args:parsed.data} as Operation;
}
