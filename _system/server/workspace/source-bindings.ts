import {constants} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {workspaceManifest} from '../layout.ts';
import {HttpError} from '../security.ts';
import {atomicWrite,hash} from '../storage.ts';

function defaultBindingsDirectory(){
  const home=os.homedir();
  if(process.platform==='darwin')return path.join(home,'Library','Application Support','EchoPaper','source-bindings');
  if(process.platform==='win32')return path.join(process.env.LOCALAPPDATA||path.join(home,'AppData','Local'),'EchoPaper','source-bindings');
  return path.join(process.env.XDG_STATE_HOME||path.join(home,'.local','state'),'echopaper','source-bindings');
}

/** A portable catalog can describe a source, but only a local grant resolves it. */
export async function openSourceBindings(root:string,directory=defaultBindingsDirectory()){
  const manifest=workspaceManifest(root);
  if(!manifest)return undefined;
  const canonical=await fs.realpath(root);
  const key=hash(JSON.stringify([manifest.workspaceId,process.platform==='win32'?canonical.toLowerCase():canonical]));
  const filename=path.join(directory,`${key}.json`);
  const bindings=new Map<string,string>();
  try{
    const handle=await fs.open(filename,constants.O_RDONLY|constants.O_NOFOLLOW);
    try{
      const stat=await handle.stat();
      if(!stat.isFile()||stat.size>4*1024*1024)throw new HttpError(409,'本机资料来源记录无法读取。');
      const record=JSON.parse(await handle.readFile('utf8'));
      for(const [id,filename] of Object.entries(record)){
        if(typeof filename==='string'&&path.isAbsolute(filename))bindings.set(id,filename);
      }
    }finally{await handle.close();}
  }catch(error){
    if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
  }
  return {
    get(id:string){return bindings.get(id);},
    async set(id:string,folder:string|undefined){
      const next=new Map(bindings);
      if(folder===undefined)next.delete(id);else next.set(id,folder);
      await fs.mkdir(directory,{recursive:true,mode:0o700});
      await atomicWrite(filename,JSON.stringify(Object.fromEntries(next))+'\n');
      if(folder===undefined)bindings.delete(id);else bindings.set(id,folder);
    },
  };
}
