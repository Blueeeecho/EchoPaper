import type { HostTask } from '../shared/host-handoff';

export const hostRequestEvent = 'echopaper:host-task';

// Scope is local preview state. Only the final {kind, text} request goes to a host.
export type HostRequest = HostTask & {reviewScope?: 'selection'|'entry'|'file'};

// These prompts only narrow the read-only review. Do not send editor contents,
// physical workspace paths, or assumptions about how a paper is stored on disk.
export const reviewFocus = {
  general: {label:'综合审阅',instruction:'按影响大小列出论证、证据与引用问题，指出最值得先改的一处。'},
  language: {label:'段落润色',instruction:'给出可替换的段落及简短理由。保留术语、LaTeX 命令、引文、数值和主张的适用条件。'},
  structure: {label:'论证结构',instruction:'归纳每段在回答的问题，找出推理断点或重复，给出尽可能小的结构调整建议。'},
  format: {label:'写作格式',instruction:'按 paper_context.writingGuide 或作者已选规范核对章节编号、tab_and_fig 独立图表与图源、引言末三条自然贡献，以及主表顺序、分组、缺项与最优标记。只列适用项，分开说明不符合和无法核实之处。'},
  evidence: {label:'实验数字',instruction:'逐项核对数值、单位、分母、比较条件和反例。用 evidence_trace 回查已关联的来源版本，标清无法复核的项目，不能凭版本一致推断结论成立。'},
} as const;
export type ReviewFocus = keyof typeof reviewFocus;

export function reviewRequest(task:HostRequest, mode:ReviewFocus):HostTask {
  if(task.kind!=='review')return task;
  const scope=mode==='format' && task.reviewScope==='entry'
    ? '从当前编译入口沿 \\input 核对已加载的章节和图表，先核对入口与引用文件的保存版本。'
    : task.reviewScope==='selection' ? '只检查指定行涉及的内容。' : '审阅当前文件。';
  return {kind:'review',text:[
    '请只读审阅 EchoPaper 论文，按作者已选写作规范给出建议。仅在宿主会话回复，标明文件及行号，不直接改稿。',
    scope,reviewFocus[mode].instruction,task.text,
  ].join('\n')};
}

export function privateOutline(path:string, content:string) {
  return /\/00_core\.tex$/i.test(path)&&content.slice(0,96).split('\n',1)[0].trim()==='% EchoPaper: private outline';
}


export function requestHostTask(task: HostRequest) {
  window.dispatchEvent(new CustomEvent<HostTask>(hostRequestEvent, { detail: task }));
}
