export type WorkspaceManifest = {schemaVersion:2;workspaceId:string}
export function workspaceManifest(root:string):WorkspaceManifest|undefined;
export function isPortable(root:string):boolean;
export function internalRoot(root:string):string;
export function prepareWorkspace(root:string, options?:{create?:boolean;seedDirectory?:string}):Promise<string>;
