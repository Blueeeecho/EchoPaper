# 用 EchoPaper 从实验记录走到论文

EchoPaper 保存研究对象、来源版本、修改提案与编译记录。模型、会话和任务审批交给外部宿主。浏览器工作台和插件可以分别使用。初次接入见[安装与授权](PLUGIN.md)。

## 日常操作

| 现在要做的事 | 最短路径 | 提交前看什么 |
|---|---|---|
| 继续一篇论文 | 在当前课题进入「论文写作」，按标题、会议或文件名搜索。只有一条结果时可按回车 | 「上次打开」只推荐当前范围内仍可用的论文。跨课题找稿时选「查看全部论文」 |
| 核对一段原文 | 在阅读摘录中点击页码，回到原 PDF 和对应摘录 | 同页的不同摘录各有身份。原件变动或缺少页码时，按页面提示复核 |
| 整理一次实验 | 在「实验与结果 → 实验记录」选中观察，点「提取证据」 | 检查标题、原始观察和自动附上的记录。可以先留在「待核查」 |
| 找出需复核的证据 | 打开「论文证据」，搜索标题、观察、来源或使用位置，按回车打开首条。必要时点「核对全部来源」 | 来源变化、不可用和未关联分开统计。点击汇总可逐条检查，版本一致只说明所列原件未变 |
| 把证据用于论文 | 选「用于论文」，多篇稿件先选论文，再选正文文件，填用途与章节、表号或图号 | 核对观察、判断、版本与来源状态，点「保存文件关联」。仅打开文件不会建关联 |
| 从草稿回查实验 | 在写作页选「研究 → 当前文件证据」，查看关联、原件及使用位置 | 若正文改过，先核实位置再记录新版。原件与位置分别保留版本 |
| 请外部助手审阅 | 保存稿件，必要时选择文本，在「研究 → 交给宿主审阅」选重点、目标，再确认 | 核对项目 ID、相对文件、保存版本、行号与接收方。审阅只要求文字反馈 |

### 记录、证据与主张

一条实验记录可以包含表格、失败尝试和多项观察。需要被论文使用的观察再提取为证据，保留比较条件和原始出处。标题应让读者能在列表中区分不同对照。对照不足时记录限制，结论可以暂时留空。

来源核对按需分批读取当前课题的未归档证据，结果仅代表该次检查。在「核对全部来源」之后继续更改外部文件，请重新核对。系统不会自动更新证据指纹，也不会替作者判定「支持」「部分支持」或「不支持」。

如果有人在你选完原文后改写记录，或在你核对使用位置时改动稿件，先保留当前选择，对照新内容再决定是否提交。冲突时请勿直接用最新版本号覆盖旧内容。具体读写约定见[本地接口](LOCAL_API.md)。

## 写作技能怎样分工

[EchoPaper 技能](../plugin/skills/echopaper/SKILL.md)负责找到正确的论文、判断权限、读完整文件和复核修改。[修订指引](../plugin/skills/echopaper/references/revision.md)按具体写作任务提供检查方法。作者已指定的写作规范继续生效。包内技能、宿主已加载的技能和当前论文的写作要求是三个不同的问题。

| 审阅重点 | 适用时机 | 有用的交付 |
|---|---|---|
| 综合审阅 | 本节已基本成形 | 给出最影响判断的问题与位置，区分写作缺陷和缺失证据 |
| 段落润色 | 只修改选定文字 | 可直接比较的替换段落，保留条件、术语、公式、引文和数值 |
| 论证结构 | 有一节读起来反复或跳步 | 逐段说明用途，标出缺失前提或重复，提出最小调整 |
| 写作格式 | 在主入口检查全稿，或选中部分行局部复核 | 依照当前写作规范标出编号、图表文件、三条贡献及主表问题，单列无法核实的项 |
| 实验数字 | 写摘要、整理主表或答复审稿人 | 逐项对应原表、日志和版本，核对分母、单位、预算及反例。无法回查的单列 |

## 接入环境

先在执行主机运行 `node dist/cli.mjs info` 看随附技能与插件版本。再用 `doctor` 核对实际绑定。最后在宿主中调用 `paper_context` 验证论文 ID 与权限。工作台切换课题不改变已连接的 MCP 会话。

| 宿主 | 读取与修改的工具入口 | 工作台发起任务 |
|---|---|---|
| [Codex](https://developers.openai.com/plugins/build/plugins) | 可移植插件目录或 stdio MCP | 明确选本工作区会话。入队后到会话看回复 |
| [Antigravity](https://antigravity.google/docs/build-plugins/) | 可移植插件或手工合并 MCP 服务项 | macOS 可请求打开预填草稿。核对所在工作区后在应用中发送 |
| [T3 Code](https://github.com/pingdotgg/t3code/blob/main/docs/user/tools.md) | 在执行环境的 Tools 中注册一次，避免和底层 Agent 重复 | [命令行](https://github.com/pingdotgg/t3code/blob/main/docs/user/outside-agents.md)应能确认使用原目录，无法识别版本行为时不投递 |
| [Orca](https://orca.dev/docs/agents/mcp-servers) | 使用清单或注册 MCP，限定工作区和 Agent | [命令行](https://orca.dev/docs/cli/reference)明确选择本机环境及当前路径，启动 Codex |

以上是入口和适配语义。客户端版本、登录状态、命令安装和主机可见的文件系统都影响实际可用性。在远程或容器环境里，必须从执行主机可见的文件路径绑定。插件权限只约束通过插件工具进行的操作。确认框中的材料可能交给模型处理，请勿放入凭据。

## 设计取舍与依据

- **回到原文。** [Zotero 允许从注释回到 PDF 对应位置](https://www.zotero.org/support/pdf_reader)。[Obsidian 的反向链接](https://help.obsidian.md/plugins/backlinks)提供从当前对象反查引用关系的思路。这里保留从证据到稿件、从稿件到实验两个方向，并显示原件的记录版本。
- **找回上下文。** [Obsidian 快速切换](https://help.obsidian.md/plugins/quick-switcher)支持键盘搜索和打开。EchoPaper 保留当前课题范围并提供跨课题入口，减少在不同项目之间选错稿件的机会。
- **区分版本和结论。** [Overleaf 历史记录](https://docs.overleaf.com/writing-and-editing/history-and-versioning)可比较稿件版本。EchoPaper 额外记录证据原件和稿件位置的指纹。两个版本即使完全匹配，仍需检查研究方法和推断。
- **用最小的写作检查回答具体问题。** [PLOS 的科研论文结构建议](https://journals.plos.org/ploscompbiol/article?id=10.1371%2Fjournal.pcbi.1005619)强调核心贡献。[威斯康星大学麦迪逊分校的反向提纲方法](https://writing.wisc.edu/handbook/processandstructure/reverseoutlines/)帮助辨别每段用途。[哈佛写作中心](https://writingcenter.fas.harvard.edu/counterargument)讨论如何处理实质性反驳。这些方法适合结构审阅和审稿回复，改单句时不必重做整篇规划。
- **保留不利证据。** [NeurIPS 论文检查表](https://neurips.cc/public/guides/PaperChecklist)要求主张与理论、实验和适用条件一致。[K-Dense 的 scientific-writing 技能](https://github.com/K-Dense-AI/scientific-agent-skills/blob/main/skills/scientific-writing/SKILL.md)强调区分缺失与未验证的信息。论文修改时分别处理原件不可访问、记录未关联和实验尚未完成。具体投稿仍以当届官方要求为准。
- **按需加载。** 参考 [Agent Skills 规范](https://agentskills.io/specification)拆分操作入口和任务说明。参考 [OpenAI 的技能评估方法](https://developers.openai.com/blog/eval-skills)，同时验证任务选择、工具使用和最终行为。格式检查通过只能说明结构可识别。

## 怎样复验

在 `_system` 目录执行下列命令。浏览器测试需要本机已安装 Playwright 可用的 Chromium，也可把环境变量 `PLAYWRIGHT_CHANNEL` 设为 `chrome` 来使用已安装的 Chrome。

```sh
npm run build
npm run test:plugin
npm run test:research
```

科研流程回归使用临时项目、合成文件和受控宿主回执。它检查列表只读元数据、失效链接不打开其他文章、慢保存完成后再离开，以及外部修改先落盘时保留双方内容。真实客户端接入单独验收。选无敏感信息的测试论文，在宿主核对绑定后先读一段。只有计划验证投递时才在工作台确认发送。检查收到的文件 ID、行号和版本，记录真实回执，确认主稿未被改写。
