import type { HostTask } from '../shared/host-handoff';

export const hostRequestEvent = 'echopaper:host-task';

// These prompts only narrow the read-only review. Do not send editor contents,
// physical workspace paths, or assumptions about how a paper is stored on disk.
export const reviewFocus = {
  general: {label:'综合审阅',instruction:'按影响大小列出论证、证据与引用问题，指出最值得先改的一处。'},
  language: {label:'段落润色',instruction:'给出可替换的段落及简短理由。保留术语、LaTeX 命令、引文、数值和主张的适用条件。'},
  structure: {label:'论证结构',instruction:'归纳每段在回答的问题，找出推理断点或重复，给出尽可能小的结构调整建议。'},
  evidence: {label:'实验数字',instruction:'逐项核对数值、单位、分母、比较条件和反例。用 evidence_trace 回查已关联的来源版本，标清无法复核的项目，不能凭版本一致推断结论成立。'},
} as const;
export type ReviewFocus = keyof typeof reviewFocus;

export function reviewRequest(task:HostTask, mode:ReviewFocus):HostTask {
  if(task.kind!=='review')return task;
  return {kind:'review',text:[
    '请只读审阅 EchoPaper 论文，按作者已选写作规范给出建议。仅在宿主会话回复，标明文件及行号，不直接改稿。',
    reviewFocus[mode].instruction,task.text,
  ].join('\n')};
}

export function privateOutline(path:string, content:string) {
  return /\/00_core\.tex$/i.test(path)&&content.slice(0,96).split('\n',1)[0].trim()==='% EchoPaper: private outline';
}


export function requestHostTask(task: HostTask) {
  window.dispatchEvent(new CustomEvent<HostTask>(hostRequestEvent, { detail: task }));
}
