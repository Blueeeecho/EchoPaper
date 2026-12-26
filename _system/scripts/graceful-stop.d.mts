type WorkspaceInstance = { port: number; health: { pid?: number; capabilities?: { academicWorkspace?: boolean } } };
export function sameWorkspacePath(a: unknown, b: unknown): boolean;
export function probeWorkspacePort(port: number, root: string): Promise<WorkspaceInstance | null>;
export function findWorkspaceInstance(root: string, options?: {preferredPort?: number}): Promise<WorkspaceInstance | null>;
