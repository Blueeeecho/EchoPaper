// The host owns execution, conversation history and approvals. The workbench
// only hands over a user-reviewed research request.
export const hostTaskLabels = {
  review: '审阅当前稿件', search: '整理检索词', analysis: '文献分析', question: '文献问答',
  graph: '提取知识关系', outline: '拟定汇报大纲', slide: '改写汇报单页',
} as const;
export type HostTask = { kind: keyof typeof hostTaskLabels; text: string };
export type HostTarget = { id: string; label: string };
export type HostChoices = { ticket: string; targets: HostTarget[]; preferred?: string };
export type HostReceipt = 'queued' | 'started' | 'draft';
