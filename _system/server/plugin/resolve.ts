import { HttpError } from '../security.ts';
import { listPapers, paperContext } from './read.ts';
import { scopedPaperIds, scopedPaperRoot, type Binding } from './profile.ts';
import { writingTopics } from './sources.ts';
import type { Operation } from './tools.ts';

export const normalizedName = (s:string) => s.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase();
type Selector = Extract<Operation, {name:'paper_resolve'}>['args'];
type Candidate = Awaited<ReturnType<typeof listPapers>>['papers'][number];
export const matchesPaper = (p:Candidate, key:string) =>
  [p.id, p.title, p.storedTitle].some(value => value && normalizedName(value) === key);

// An exact name may be shared by several topics, or by a topic and an unrelated
// paper. Never resolve by modification time, a partial match or array order.
export async function resolvePaper(binding:Binding, args:Selector) {
  const {workspace, project, topic} = binding;
  const query = args.query && normalizedName(args.query);
  const id = args.projectId ?? project;
  if (!id && !topic && !query && !args.topicId)
    return {state:'needs_selector', reason:'Specify a paper or research topic by name or ID.'};
  // Narrow SQL and filesystem reads before applying limits. An exact ID in
  // a large collection should not require enumerating every unrelated paper.
  const narrowed = id ? {...binding,project:id} : binding;
  const scoped = !id && args.topicId ? await writingTopics(narrowed,args.topicId) : undefined;
  const ids = id ? [id] : scoped ? scoped.flatMap(t=>t.paperIds) : topic ? scopedPaperIds(workspace,topic) : undefined;
  const list = await listPapers(workspace, ids, binding);
  if (list.truncated) return {state:'incomplete', reason:'Too many papers. Specify an exact projectId.'};
  const active = list.papers.filter(p => !p.archived);
  if (!active.length && id) return {state:'unavailable', reason:'The selected paper is missing, unreadable or archived.'};

  const topics = scoped ?? await writingTopics(narrowed,args.topicId);
  const selectedTopics = topics.filter(t =>
    (!args.topicId || t.id===args.topicId) && (query ? [t.id,t.title].some(name => normalizedName(name)===query)
      : t.id===(args.topicId ?? topic)));
  const linked = new Set(selectedTopics.flatMap(t => t.paperIds));
  const scope = args.topicId ? topics.find(t => t.id===args.topicId)?.paperIds ?? [] : undefined;
  const candidates = active.filter(p => (!scope || scope.includes(p.id)) &&
    (!query || matchesPaper(p,query) || linked.has(p.id)));
  const choices = candidates.slice(0,50).map(({id:projectId,title}) => ({projectId,title}));
  const matchingTopics = selectedTopics.slice(0,50).map(({id:topicId,title}) => ({topicId,title}));
  if (candidates.length>1 || selectedTopics.length>1 ||
      (query && selectedTopics.length===1 && candidates.length===1 && !linked.has(candidates[0].id))) {
    return {state:'ambiguous', choices, topics:matchingTopics,
      truncated:candidates.length>50 || selectedTopics.length>50};
  }
  if (!candidates.length) {
    const empty = !args.projectId && !project && selectedTopics.length===1 && !linked.size;
    return {state:empty ? 'empty_topic' : 'not_found', topics:matchingTopics};
  }
  const paper = candidates[0];
  await scopedPaperRoot(binding,paper.id);
  const context = await paperContext(workspace,paper.id,binding);
  if (context.archived || context.updatedAt!==paper.updatedAt || context.title!==paper.title)
    throw new HttpError(409,'The selected paper changed. Resolve again.');
  // Never fall back to a response letter, a missing file, or a guessed main.tex.
  const targets = context.targets.filter(t => t.main.startsWith('manuscript/') && t.main.endsWith('.tex'));
  const desired = args.targetId ?? (context.targets.some(t => t.id==='main') ? 'main' : undefined);
  const matches = desired ? targets.filter(t => t.id===desired) : targets;
  const related = topics.filter(t => t.paperIds.includes(paper.id) && (!args.topicId || t.id===args.topicId));
  const summary = {
    workspaceKey:context.workspaceKey, projectId:paper.id, title:paper.title,
    updatedAt:context.updatedAt, manifestHash:context.manifestHash,
    topics:related.slice(0,50).map(({id:topicId,title}) => ({topicId,title})),
    topicsTruncated:related.length>50, permissions:context.permissions,
  };
  if (matches.length!==1 || matches[0].sourceState!=='available')
    return {...summary, state:matches.length>1 ? 'ambiguous_target' : 'unavailable_target', targets};
  return {...summary, state:'ready', target:matches[0], researchBasis:context.researchBasis};
}
