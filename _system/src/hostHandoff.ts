import type { HostTask } from '../shared/host-handoff';

export const hostRequestEvent = 'echopaper:host-task';

// Scope is local preview state. Only the final {kind, text} request goes to a host.
export type HostRequest = HostTask & {reviewScope?: 'selection'|'entry'|'file'};

export type WritingScope = 'selection'|'file'|'manuscript';
export type WritingRequest = {
  writing: {
    workspaceKey: string;
    projectId: string;
    updatedAt: string;
    targetId: string;
    targetLabel: string;
    main: string;
    path: string;
    hash: string;
    selection: readonly string[];
    verify: () => Promise<boolean>;
  };
};

export const writingScopeLabels: Record<WritingScope, string> = {
  selection: '当前选区', file: '当前文件', manuscript: '全文（当前目标）',
};

export function writingTask({writing}: WritingRequest, scope: WritingScope, instructions: string, compile: boolean): HostTask {
  const {workspaceKey, projectId, updatedAt, targetId, main, path, hash, selection} = writing;
  const boundary = scope === 'manuscript'
    ? '仅处理此编译目标加载的当前主稿及相关图表、引用文件。按既有结构增量修改。'
    : scope === 'selection'
      ? `仅修改当前文件内所选范围（行、列从 1 起算，列按 UTF-16，结束位置不含）：${selection.join('；')}。可读取上下文，保留选区之外的内容。`
      : '仅修改当前文件。可读取上下文以核对论证、引用和衔接。';
  return {kind:'write', text:[
    '请按本次要求修改 EchoPaper 的唯一当前主稿，并在宿主会话中报告结果。',
    `工作区标识 workspaceKey ${JSON.stringify(workspaceKey)}`,
    `论文 ID ${JSON.stringify(projectId)}　目标 ID ${JSON.stringify(targetId)}　编译入口 ${JSON.stringify(main)}`,
    `项目配置版本 ${JSON.stringify(updatedAt)}　当前文件 ${JSON.stringify(path)}　已保存版本 SHA-256 ${hash}`,
    `修改范围：${writingScopeLabels[scope]}。${boundary}`,
    `本次写作要求：\n${instructions.trim()}`,
    '若有 paper_resolve，按 projectId 和 targetId 定位并核对 workspaceKey，确认 state=ready。再用 paper_context 核对 workspaceKey、projectId、updatedAt、目标和入口，读取 writingGuide；用 paper_read.expectedHash 核对文件版本。无法核对或不匹配时说明并停止。',
    '本次交接只授权此论文、上述范围和本次写作要求。保留私有提纲、历史版本、投稿快照与配置。可用 writing_sources 读取与任务相关的来源。保留既有科研事实，缺证据处如实标记。',
    '若常驻 echopaper_lookup 仅负责定位，且本机工作区已明确授予按篇 CLI 写入权限，按工作区写作技能 references/access.md，仅绑定此 projectId。',
    '完整读取待改文件。change_preview 同时传入原 expectedHash 和 paper_context.manifestHash（expectedManifestHash）。核对完整差异后用 change_apply 写回并回读。可用 writing_check 核对保存稿。遇 409、未保存编辑或权限不足，回读比较、保留双方内容并报告阻塞。',
    compile
      ? '写回并回读后，从 paper_context 取该目标最新 sourceHash 作为 expectedSourceHash，用原编译入口作为 expectedTargetMain 调用 build_start，再用 build_status 核对结果和诊断。'
      : '本次不编译。',
  ].join('\n')};
}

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


export function requestHostTask(task: HostRequest | WritingRequest) {
  window.dispatchEvent(new CustomEvent<HostRequest | WritingRequest>(hostRequestEvent, { detail: task }));
}
