import { HttpError, relativePath } from './security.ts';

export function agentPath(path: unknown): string {
 const value = relativePath(path), parts = value.split('/');
 if (value === 'project.json' || parts.some(part => part.startsWith('.')) || ['build', 'submissions'].includes(parts[0])) throw new HttpError(403, '此路径由工作台管理，不属于写作资料目录。');
 if (/^notes\/(?:(?:ai-conversations|pdf-annotations)\.json$|agent-runs(?:\/|$))/i.test(value)) throw new HttpError(403, '内部对话、任务记录与批注状态不作为助手自动读取材料。');
 return value;
}
