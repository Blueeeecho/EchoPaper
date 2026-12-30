# EchoPaper 独立插件

插件让宿主提供对话、模型和工具授权。EchoPaper 读取现有工作区，负责文件版本、引用检查、证据来源、提案和编译。插件不需要浏览器、常驻 HTTP 服务、Git 仓库、模型密钥或另行安装 npm 依赖。运行时使用 Node.js 22.13 以上版本，建议使用 Node 22 或 24。使用 SQLite 时，Node 22 可能将实验性功能提示写到标准错误。

操作顺序、来源核对和跨宿主验收见[科研工作流与设计依据](RESEARCH_WORKFLOW.md)。

## 打开原工作台

插件和原工作台共用同一个工作区。宿主通过标准输入输出调用工具，无需启动网页。需要看论文、PDF、会议倒计时、文献、实验记录或汇报时，`ui` 会打开这台机器上已安装的 EchoPaper 工作台。页面、导航、编辑权限和科研功能由该工作台提供。插件 ZIP 不包含另一套页面，也不另开端口。

```sh
node dist/cli.mjs ui --section papers
node dist/cli.mjs ui --workspace "/absolute/path/to/EchoPaper" --project DEMO --file manuscript/main.tex
node dist/cli.mjs ui --section library --no-open
```

未指定页面时，工作区绑定进入总览，科研项目绑定进入该项目，单篇绑定进入论文写作。用 `--section` 指定下列入口。

| 范围 | 入口 |
|---|---|
| 工作区 | `home`、`topics`、`experiments`、`results`、`papers`、`library`、`progress`、`presentations` |
| 单篇论文 | `writing`、`reviews`、`submissions`、`history`、`settings`、`backups` |

工作区导航显示七项，CLI 兼容八个工作区入口。 `--section experiments` 和兼容入口 `--section results` 均打开「实验与结果」的「实验记录」标签。可在页面切换到「论文证据」。

`--file` 可在写作页定位插件可读的论文文本。只取链接时加 `--no-open`。命令通过本机回环地址核实工作区、工作区 ID（新布局）和工作台能力，`--port 4173` 可限定检查某个端口。工作台未运行时可先在 EchoPaper 应用中打开所选工作区。显式使用 `ui --start` 时，源码 CLI 调用其所在安装的启动脚本，独立插件需要将 `ECHOPAPER_CONTROL_PATH` 设为已安装的 `control.mjs` 绝对路径。CLI 将所选目录作为 `--workspace` 传给安装位置的启动脚本。`--port` 和 `--start` 只能选一种。

打开工作台和启动服务仅由 CLI 提供。宿主获准的读写范围只适用于插件工具，浏览器中的用户仍按原工作台权限操作。

### 插件模式与独立模式

源码目录的 macOS 和 Windows 双击脚本默认用插件模式打开原工作台。终端可运行 `node _system/scripts/control.mjs start --plugin`。工作台保留原导航、论文编辑、编译与 PDF、审稿、版本、资料库、研究记录、备份和演示导出。设置中单独保留翻译与 OCR。已有文献分析和知识图谱仍可读取。

从关闭状态以插件模式启动时，后端不加载内置 Agent 运行时，不注册通用聊天、角色与模型管理、上下文压缩和依赖助手的生成接口。旧对话和配置保留在原处。需要独立模式时，先保存编辑、等待任务完成，用停止脚本退出，再运行 `node _system/scripts/control.mjs start`。

两种入口都复用当前工作区已有进程。`?plugin=1` 控制新版网页显示，不能改变一个已运行服务的能力。要核实后台是否处于插件模式，查看 `/api/health` 中的 `capabilities.externalHarness` 是否为 `true`。旧工作台需要更新到支持此模式的版本。切换模式时，保存工作并正常停止旧服务后再启动。

### 把科研任务交给宿主

写作页的「研究 → 交给宿主写作」按选区、文件或全文明确修改范围。可单独选择写回后编译。确认前查看具体要求、论文 ID、目标入口与已保存版本。宿主必须另行核对授权和实际主稿。发送回执只证明投递，只有回读写入版本并核对构建状态后才能确认相应结果。

在写作页保存稿件，选择「研究 → 交给宿主审阅」。可选综合审阅、段落润色、论证结构、写作格式或实验数字。选择「写作格式」时，主入口无选区会沿引用核对相关章节和图表。有选区时只检查所选行涉及的格式，其他文件只检查当前文件。任务引用论文 ID、项目内相对路径、已保存版本和选区所在行，不附稿件正文。切换审阅重点会重新获取确认凭据。整理检索词、文献分析、文献问答、建图、拟定汇报大纲和单页改写也可从原位置发起。查看任务内容，选择会话或宿主，确认后再发送。

| 宿主 | 确认后的操作 |
|---|---|
| [Codex](https://developers.openai.com/codex/app-server/) | 列出本工作区最近的交互会话，发送前复核工作区和会话，通过 [`codex queue`](https://github.com/openai/codex/blob/main/codex-rs/cli/src/main.rs) 入队并尝试恢复会话。入队后若未开始执行，请打开对应会话。 |
| [T3 Code](https://github.com/pingdotgg/t3code/blob/main/docs/user/outside-agents.md) | 要求在已关联的原项目目录中新建会话。按本机帮助检测 `--local`，只兼容明确以项目目录为默认值的旧版。无法确认时不发出任务。 |
| [Orca](https://orca.dev/docs/cli/reference) | 指定 `--environment local` 和当前工作区路径，在本机启动 Codex。 |
| [Antigravity](https://antigravity.google/press/) | 在 macOS 打开预填草稿，需在宿主内核对工作区并发送。 |

请先安装并配置相应的应用或兼容的命令行工具。此功能需要新版插件模式工作台，仅从本机网页发起，不向 MCP 暴露发送工具。确认凭据五分钟内有效，仅可使用一次。部分宿主通过本机进程参数或应用链接接收文字，请勿放入密钥。执行、审批、历史和回复都由宿主处理。宿主自己的文件访问权限可能超出 MCP 绑定范围。工作台只显示投递结果，不自动写回。

没有目标时可重新检测。已尝试发送而回执不明确时，先去宿主会话核对，避免重复发送。会话入队、启动和打开草稿各有独立回执，均不代表科研任务已完成。

## 在宿主上运行

有插件 ZIP 时，解压到能长期保留的目录，在包含 `plugin.json` 的目录执行下列命令。将路径替换成执行主机的绝对路径。在 Windows 上也可以使用 `C:/Research/EchoPaper` 这样的路径。

```sh
node dist/cli.mjs projects --workspace "/absolute/path/to/EchoPaper"
node dist/cli.mjs bind --workspace "/absolute/path/to/EchoPaper" --project DEMO
node dist/cli.mjs project DEMO
node dist/cli.mjs file read DEMO manuscript/main.tex
node dist/cli.mjs references audit DEMO --offline
node dist/cli.mjs config
```

`DEMO` 是公开仓库的合成论文样例。新布局支持以下绑定方式，旧布局可继续直接绑定 `/absolute/path/to/EchoPaper/papers/ID`。

| 授权范围 | `--workspace` 的值与可选参数 |
|---|---|
| 整个工作区中的可见论文 | 用户选择的工作区根目录，例如 `/absolute/path/我的科研` |
| 一个科研项目中的论文 | `/absolute/path/我的科研/图推理`，或使用工作区根目录配合 `--topic TOPIC_ID` |
| 单篇论文 | `/absolute/path/我的科研/图推理/写作/DEMO`，或使用工作区根目录配合 `--project DEMO` |

MCP 工具接收论文 ID 和允许的相对文件路径。远程或容器宿主需要能访问同一个工作区和 Node 可执行文件。

| 宿主 | 启用方法 |
|---|---|
| Codex | 加载包含 `plugin.json`、`mcp.json` 和 `skills/` 的插件目录，或用下面的 MCP 命令 |
| Antigravity | 使用插件目录或将 `config` 输出的服务条目合入 MCP 配置 |
| T3 Code | 在 Settings → Tools 中按 `hosts/t3-code.settings.json` 注册服务，已有下层 Agent 注册时保留一份 |
| Orca | 使用 `orca-plugin.json` 或在 Settings → MCP servers 中注册，选择允许访问的项目与 Agent |

```sh
codex mcp add echopaper -- node "/absolute/path/to/echopaper/dist/cli.mjs" mcp --profile default
```

T3 Code 与 Orca 模板依赖 PATH 中的 `echopaper`。可以在解压目录执行 `npm link`，也可以直接复制 `config` 生成的 Node 和 CLI 绝对路径。配置只合并 `mcpServers.echopaper`，保留其他服务。技能可从 `skills/echopaper` 单独加载。重新打开会话，调用 `paper_context`，核对项目 ID 和主文件。宿主可能把返回内容发给模型，选择项目前请确认授权范围。

### 在新电脑上检查接入

```sh
node dist/cli.mjs info
node dist/cli.mjs doctor --workspace "/absolute/path/to/EchoPaper"
node dist/cli.mjs doctor --profile default
```

`info` 只列出当前程序的版本、分发形式和随附技能目录，无需绑定。`--version` 仅打印插件版本。以上结果不能确认宿主已加载某个技能或指定了它作为默认写作风格。

两条 `doctor` 命令分别临时检查指定目录和检查已保存的绑定。程序返回运行环境、绑定范围、可见论文数量、是否截断、可用权限和工具名，不打印本机路径、标题或正文。诊断不保存配置，不编译，不联络宿主。权限表示可见结果中至少有一篇符合条件，具体论文与单个文件仍须查 `paper_context`。更换电脑后需在该执行主机绑定项目并注册服务。

## 按名称定位并写回单篇

以下命令在插件安装目录运行。将示例根目录、论文 ID 和名称替换为已核实的值。宿主有 MCP 时调用同名工具即可。仅有 CLI 的宿主也可用 `call 工具名 --input -` 从标准输入接收 JSON。

```sh
node dist/cli.mjs resolve "示例课题" --workspace "/absolute/path/to/EchoPaper" --authoring
node dist/cli.mjs config --workspace "/absolute/path/to/EchoPaper" --project DEMO --authoring --allow-write --allow-build
```

1. `paper_resolve` 可传完整名称 `query`，或传确定的 `projectId`、`topicId` 和 `targetId`。工作台交接有 `workspaceKey` 时必须与定位结果相符，该值仅用于识别工作区。选择结果 `ready` 只说明主稿已定位，写权限另看 `permissions`。同名、同一课题多篇或目标有歧义时列出候选。准确指定后再继续。保留已配置的主文件和已有结构。
2. 阅读 `paper_context.writingGuide`、已有研究依据及 `writing_sources` 相关记录。可按 `overview`、`experiment`、`evidence`、`literature` 查询，跟随 `nextOffset` 翻页。用课题 ID 与条目 ID 获取限长详情，核实数据来源和适用范围。返回的文献元数据与重点笔记无法替代原论文。
3. 启用 `--authoring` 时，修改和编译只开放给单篇绑定。`change_preview` 必须同时传入原文件 `expectedHash` 和定位时的 `expectedManifestHash`。后者取自 `manifestHash`，防止审阅后入口变化。核对全文差异后按授权应用并用 `afterHash` 回读。多文件依次保存，独立图表和章节在先，主入口最后。遇到冲突先重读比较，不能自动覆盖。
4. `writing_check` 沿选定目标的可解析引用检查实际文件，返回 `issues`、`uncovered` 和已读 TeX 的 `checkedTexHash`。它不执行 TeX，也不证明实验数据或版面正确。编译时按选定的入口和最新 `paper_context` 中的 `sourceHash` 传入 `expectedTargetMain` 和 `expectedSourceHash`。CLI 可用 `--expected-main` 和 `--expected-hash`。
5. 只有作者明确新建时才单独使用 `paper_create`。传入未占用的 `projectId`、确定的 `title` 和已有 `topicId`。已绑定课题可省略课题 ID。明确新建课题时改用 `newTopic`。模板可选 `english` 或 `chinese`。工作台须运行在同一数据根目录。关联失败或请求超时时先查原 ID，避免新建副本。

### 新增论文图片

宿主本机能读取成图时，直接用 `node dist/cli.mjs figure add "/absolute/path/plot.pdf" --workspace "/absolute/path/to/EchoPaper" --project DEMO --authoring --allow-write --expected-manifest-hash MANIFEST_HASH`。替换为已确认的 `manifestHash`。仅支持普通文件，使用小写扩展名，文件名使用中英文、数字、点、连字符或下划线。MCP 工具 `figure_add` 只接收编号、文件名、版本、Base64 和二进制内容摘要，不能指定磁盘路径。返回的 `afterHash` 来自实际保存的文件。检查签名和摘要不能判断图中的科学内容，仍须核对数据与渲染。超过 3 MiB 用工作台上传。随后独立写入同目录图表 TeX，在正文中引用。

## 工作区与权限

默认绑定文件为 `~/.config/echopaper/profiles/default.json`。使用不同的 `--profile NAME` 为各工作区或项目保留独立绑定，`ECHOPAPER_CONFIG_DIR` 可指定绝对配置目录。配置保留在执行主机。要临时使用，给命令加 `--workspace` 即可。`config` 输出含本机路径，供个人合入宿主配置。浏览器切换工作区或项目时，已有 MCP 会话继续使用已加载的绑定。工作区搬迁或身份变化后，先显式重新绑定，再重启对应 MCP 会话。

```sh
node dist/cli.mjs profile
node dist/cli.mjs bind --workspace "/absolute/path/to/EchoPaper" --project DEMO --allow-write --allow-build --expected-hash PROFILE_HASH
node dist/cli.mjs tools
```

替换已存在的绑定时，`PROFILE_HASH` 来自上一步的 `profile`。重新指定完整权限，省略的权限自动关闭。需要新建独立绑定时使用新的 `--profile` 名称，首次创建省略预期哈希。已有绑定不能通过给 `mcp` 或 `call` 追加授权参数来提升权限。

| 开关 | 工具 | 约定 |
|---|---|---|
| 默认只读 | `paper_context`、`paper_read`、`paper_search` | 读取配置中的目标、整文件哈希和行号。指定单篇绑定时，空上下文请求直接返回该篇 |
| 默认只读 | `citation_audit`、`evidence_trace`、`build_status` | 离线检查本地引用、证据状态和构建产物。未找到证据不能直接推导出结论错误 |
| `--authoring` | `paper_resolve`、`writing_sources`、`writing_check` | 按名称定位，读取关联课题、实验、证据及书目信息，静态检查实际稿件结构。默认不开启 |
| `--authoring --allow-write` | `figure_add` | 仅限单篇。只新增已授权的 PNG、JPEG、PDF，最多 3 MiB，固定在 `manuscript/tab_and_fig/`。同名不覆盖 |
| `--authoring --allow-create` | `paper_create` | 仅工作区或课题绑定。单独授权使用运行中的工作台创建论文和关联课题，不含改稿和编译权限 |
| `--allow-write` | `change_preview`、`change_inspect`、`change_apply`、`change_undo` | 允许持久化单文件提案、检查差异、应用及撤销。写入不会触发编译 |
| `--allow-build` | `build_start` | 仅允许已有 Tectonic 显式编译配置中的目标。缺少缓存时返回失败诊断 |

### 识别当前写作规范

选定单篇后，`paper_context` 返回 `writingGuide.skill`、`rules` 和 `revision`。规则摘自本次安装的技能入口，版本指纹随这段规则变化。只支持 MCP 的宿主也可以先核对这段约定。文件目录或版本号本身无法保证宿主已执行，需要从实际主文件检查编号、单独的 `tab_and_fig/` 图表、引言贡献和表格。此信息不扩大工具读写权限。

### 长文件与写作范围

按需读[修订指引](../plugin/skills/echopaper/references/revision.md)。仅需检索词、资料或演示文稿时，无需打开无关论文。改稿遵循作者已选写作规范。

`paper_read` 的 `truncated: false` 只表示所请求范围已读完。替换整份文件时，从头读取且不设结束行。单次覆盖全文件才有 `complete: true`。收到 `next` 就将整个对象作为下一次请求，直至没有下一页。它包含版本哈希，遇到 409 需重读对比。上一页被截在一行中间时 `lineClipped` 为真，直接拼接。其他页间补回一个换行符，保留已有回车与最后的空行。

## 如何复核改动

1. 用 `paper_read` 获取整文件的 SHA-256。文本上限 3 MiB，每次最多返回 400 行和约 24,000 个字符。分段读取时核对同一哈希、行号和 `truncated`。内容不全时停止整文件替换。
2. `change_preview` 接受 `projectId`、`path`、`expectedHash` 和完整的 `content`，新文件的 `expectedHash` 用 JSON 的 `null`。允许修改正文、笔记和回复信中的指定文本格式。不要修改模板、生成文件、项目设置或工作台内部记录。
3. 检查返回的差异。跨会话可用 `projectId` 与 `changeId` 调用 `change_inspect`。确认差异完整并获得授权后，再使用同一组 ID 和 `confirmHash` 调用 `change_apply`。撤销时使用相同参数调用 `change_undo`。摘要只标识提案内容，人工审批需由宿主执行。收到 409 时先重读和比较，保留作者改动。
4. 项目内的 `.workbench/plugin-changes/` 保存前后快照和日志，按内容去重。目前无自动清理，需排除在公开仓库与分享包之外。操作中断后，下次写入会核对进行中的记录与磁盘状态。程序不会擅自回写旧内容。

CLI 和 MCP 使用相同的参数。执行 `node dist/cli.mjs tools` 查看结构，使用 `node dist/cli.mjs call TOOL --input request.json` 调用任一已授权工具，或将 JSON 通过 `--input -` 传入。

## 编译与工作台共存

编译时使用 `paper_context` 的目标 `id` 和 `sourceHash` 作为 `targetId` 与 `expectedSourceHash`。可提供稳定的 `requestId` 复用同一次请求。终端可用 `node dist/cli.mjs compile DEMO main --wait`，默认先读取当前指纹。结果中的 PDF 路径相对单篇目录。检查 `status`、`stale` 和诊断，编译成功不能证明符合投稿要求。

独立写入或编译会在 `.echopaper/_system/runtime/` 短暂持有工作区锁，旧工作区使用 `_system/runtime/`。独立编译等到作业结束，较长任务可使用 CLI 的等待模式。新版工作台运行时，写操作交由本地工作台检查编辑状态，编译可先返回任务编号，再用 `build_status` 查询。旧工作台运行时先保存未提交编辑并重启到新版。外部 IDE 未保存的缓冲区、宿主直接写盘和绕过插件的脚本不受这套协调机制保护。多个主机同时写同一网络目录不在支持范围内。

## 源码构建

在包含 `_system` 的干净仓库根目录运行以下命令。已有开发环境可跳过依赖安装。

```sh
npm --prefix _system ci
npm --prefix _system run test:plugin
npm --prefix _system run build:plugin
node _system/scripts/echopaper.mjs plugin help
```

输出为 `_system/release-plugin/echopaper/` 和同级 `echopaper.zip`。已有产物被手工修改时构建会停止，使用 `-- --out-dir /absolute/path/to/output` 写入新位置。完整工作台继续使用[原有接口](LOCAL_API.md)。开发同步接口只在显式设置 `ECHOPAPER_DEV_SYNC=1` 的开发环境中注册。

公开构建仅包含 EchoPaper 技能。运行 `npm --prefix _system run build:plugin -- --with-ccfa` 可生成个人版 `echopaper-personal/` 和 `echopaper-personal.zip`，按清单加入获授权的 CCF-A 写作技能。默认技能来源为源码旁的 `shared/skills/ccfa-writing`。可通过 `--ccfa-source /absolute/path/to/ccfa-writing` 指定已授权的副本。个人版沿用同一份正文规范，构建时将 `references/plugin-access.md` 放到包内 `references/access.md`，避免把本机文件权限或命令当成插件能力。自选来源也需要这个适配文件。个人包仅供本人使用，公开包和个人包可以同时保存在同一输出目录。
