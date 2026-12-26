import type { FastifyInstance } from 'fastify';
import type { BuildService } from '../../shared/types.ts';
import { HttpError } from '../security.ts';
import { claimWorkbench, proof } from './coordination.ts';
import { runCoordinated } from './operations.ts';
import { parseTool } from './tools.ts';

export function attachPluginWriter(app:FastifyInstance, workspace:string, builds:BuildService,
                                  owner:Awaited<ReturnType<typeof claimWorkbench>>, notify:(id:string,path:string)=>void) {
  app.addHook('onListen',async()=>{
    const address=app.server.address();
    if (address && typeof address==='object') await owner.publish(address.port);
  });
  app.get<{Params:{challenge:string}}>('/api/plugin/challenge/:challenge',async r=>{
    if (!/^[a-f0-9]{48}$/.test(r.params.challenge)) throw new HttpError(400,'Invalid challenge.');
    return {proof:proof(owner.secret,r.params.challenge)};
  });
  // This private route accepts only the four coordinated operations. It never
  // accepts a workspace root, a raw URL, a command line or a compiler path.
  app.post<{Body:{name?:string;args?:unknown}}>('/api/plugin/command',{
    onRequest:async r=>{
      if (r.headers.origin || r.headers['x-echopaper-session']!==owner.secret ||
          !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(r.ip)) {
        throw new HttpError(403,'Local plugin session required.');
      }
    }
  },async r=>{
    const op=parseTool({workspace,allowWrite:true,allowBuild:true},r.body?.name,r.body?.args);
    return runCoordinated(workspace,op,builds,notify);
  });
}
