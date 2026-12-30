import type { FastifyInstance } from 'fastify';
import type { BuildService } from '../../shared/types.ts';
import { HttpError } from '../security.ts';
import { claimWorkbench, proof } from './coordination.ts';
import { runCoordinated, type CreatePaper } from './operations.ts';
import { createProject, type PaperOwner } from '../projects.ts';
import { matchesPaper, normalizedName } from './resolve.ts';
import { listPapers } from './read.ts';
import { parseTool } from './tools.ts';

// Only the running workbench owns the live topic catalog. Do not bootstrap
// a second writer or initialize a workspace from an untrusted command.
function createInWorkspace(workspace:string, catalog:PaperOwner, changed:(id:string)=>void):CreatePaper {
  return async ({projectId, title, topicId, newTopic, template}) => {
    const topics=catalog.topics();
    const selected=topics.find(topic=>topic.id===topicId && !topic.archived);
    if (topicId && !selected) throw new HttpError(409,'The selected research topic is unavailable. Resolve it again.');
    if (newTopic && topics.some(t=>normalizedName(t.title)===normalizedName(newTopic)))
      throw new HttpError(409,'A topic with this name already exists. Check its ID before creating a paper.');
    const list=await listPapers(workspace, selected?.paperIds, {allowBuild:false,allowWrite:false,authoring:true});
    if (list.truncated || list.papers.some(p=>matchesPaper(p,normalizedName(title))))
      throw new HttpError(409,'Cannot establish a unique new title. Check existing and archived papers first.');
    const project=await createProject(workspace,{id:projectId,title,template,topicId},undefined,catalog,newTopic);
    changed(project.id);
    const linked=catalog.topics().find(t=>(!topicId || t.id===topicId) && t.paperIds.includes(project.id));
    if (!linked) throw new HttpError(409,'Paper saved. Verify its topic link using the same ID. Do not recreate.');
    return {state:'created', projectId:project.id, topicId:linked.id, target:project.targets[0]};
  };
}

export function attachPluginWriter(app:FastifyInstance, workspace:string, builds:BuildService,
                                  owner:Awaited<ReturnType<typeof claimWorkbench>>, notify:(id:string,path:string)=>void,
                                  catalog:PaperOwner, changed:(id:string)=>void) {
  const create=createInWorkspace(workspace,catalog,changed);
  app.addHook('onListen',async()=>{
    const address=app.server.address();
    if (address && typeof address==='object') await owner.publish(address.port);
  });
  app.get<{Params:{challenge:string}}>('/api/plugin/challenge/:challenge',async r=>{
    if (!/^[a-f0-9]{48}$/.test(r.params.challenge)) throw new HttpError(400,'Invalid challenge.');
    return {proof:proof(owner.secret,r.params.challenge)};
  });
  // This private route accepts only coordinated operations. It never
  // accepts a workspace root, a raw URL, a command line or a compiler path.
  app.post<{Body:{name?:string;args?:unknown}}>('/api/plugin/command',{
    onRequest:async r=>{
      if (r.headers.origin || r.headers['x-echopaper-session']!==owner.secret ||
          !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(r.ip)) {
        throw new HttpError(403,'Local plugin session required.');
      }
    }
  },async r=>{
    const op=parseTool({workspace,allowWrite:true,allowBuild:true,authoring:r.body?.name==='paper_create'||r.body?.name==='figure_add',allowCreate:true},r.body?.name,r.body?.args);
    return runCoordinated(workspace,op,builds,notify,create);
  });
}
