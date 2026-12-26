# EchoPaper

[English](README.md) | **简体中文**

平时做科研，文献常年躺在不同的软件和浏览器标签页里：读 PDF 用一个工具、翻译复制去网页、笔记散在零碎的 Markdown 里、写论文再切回 LaTeX 编辑器，到组会前还要重头拼一份 PPT。**EchoPaper** 想做的事情很简单——把这一整条研究链路放进电脑里的同一个本地文件夹，浏览器打开就能用，所有稿件、资料和缓存都踏实留在你自己硬盘上，没有任何云端绑定。

## 在编程助手中使用 EchoPaper

[独立插件](_system/docs/PLUGIN.md) 给 Codex、Antigravity、T3 Code 和 Orca 提供同一套 CLI 与 MCP 工具。日常查稿无需启动网页或配置第二套模型。默认只读，改稿和离线编译分别授权。在仓库根目录执行 `node _system/scripts/echopaper.mjs plugin ui --workspace "$PWD" --section papers` 可打开正在运行的原工作台，沿用原界面和本机端口。

在干净源码仓库的根目录使用 Node.js 22.13 以上版本，可以通过终端或 PowerShell 试读合成样例。

```sh
npm --prefix _system ci
npm --prefix _system run build:plugin
node _system/release-plugin/echopaper/dist/cli.mjs project DEMO --workspace "$PWD"
```

生成的 `_system/release-plugin/echopaper.zip` 可直接解压到执行主机。[插件检查流程](.github/workflows/plugin.yml) 也会生成名为 `echopaper-plugin` 的构建产物。[接入指南](_system/docs/PLUGIN.md) 包含宿主设置、权限与撤销说明。

## 选择科研工作区

在 [macOS 启动器](_system/native/README.md) 里选择已有工作区，或用空文件夹新建。应用记住上次打开的位置。双击图标后在浏览器里工作，切换目录时已打开的工作区仍可使用。程序、插件和默认技能随应用安装，无需放在每个项目里。

每个科研项目占一个子文件夹，里面有 `问题与选题/`、`文献/`、`资料/`、`实验与结果/`、`写作/<论文ID>/` 和 `汇报/`。论文正文保留在各自的 `manuscript/`。工作区的 `.echopaper/` 保存识别信息和索引，移动工作区时请带上隐藏文件。外部挂载的资料仍保存在原位置，换设备后需重新定位。宿主登录和系统钥匙串凭据留在本机。

含 `papers/` 的原工作区仍可直接打开。先保存并关闭编辑页面，等待后台任务结束，再用「文件 → 迁移旧工作区…」核对清单并选一个尚不存在的独立目录。迁移会校验新副本并保留原件。迁移完成后请只在新工作区继续编辑，并把宿主的 `--workspace` 指向新位置。旧备份留在原工作区，恢复时请使用相同布局。

## 日常可以这样用

- **读文献**：连上你本机的论文目录后，列表会整齐列出英文原题、中文译题、发表会议或期刊年份与关键词，支持同时搜索原文和译文；点开就能连续看 PDF、对照双语译文、划词翻译并随手写阅读笔记。
- **理课题**：按课题记下每天的进展和待办，在「实验与结果」中管理实验记录并关联论文证据，还能把同一个课题下的文献自动连成一张可交互的知识关系图，理清彼此的承接与对比。
- **写稿与返修**：内置 LaTeX 编辑与 Tectonic 编译预览，点一下 PDF 就能跳回对应源码行；支持在 PDF 上做标注、逐条整理审稿回复，也能直接校验打包投稿压缩包。
- **汇报演示**可以手工编辑大纲和页面，导出可编辑的 `.pptx`，也可以确认内容后将大纲或单页改写任务直接交给宿主。
- **审阅稿件**可从写作页「研究 → 交给宿主审阅」进入，选择已有 Codex 会话、通过 T3 Code 或 Orca 启动任务，或在 macOS 打开 Antigravity 草稿。详见[宿主接入说明](_system/docs/PLUGIN.md#把科研任务交给宿主)。

## 快速上手

**Windows 安装版（v1.0.0）**：在 [v1.0.0 发布页](https://github.com/Blueeeecho/EchoPaper/releases/tag/v1.0.0)下载 [EchoPaper-1.0.0-win-x64.exe](https://github.com/Blueeeecho/EchoPaper/releases/download/v1.0.0/EchoPaper-1.0.0-win-x64.exe)，运行后选择本地工作区目录，用于存放论文和笔记。安装包内置 Node.js、Python、Git 和 Tectonic。此预览安装包未签名，Windows 可能显示 SmartScreen 提示。

**macOS 或 Windows 从源码运行**：

请先安装 **Node.js 22.13 及以上的 22.x，或 Node.js 24.x**、**Git 2.28+** 和 **Python 3**。即使是下载 ZIP，打开论文工作区也需要 Git。请保留完整目录，不要只拷贝 `_system`。

```sh
git clone https://github.com/Blueeeecho/EchoPaper.git
cd EchoPaper
```

**最省事的方式**：在 macOS 上双击 `启动工作台.command`，在 Windows 上双击 `启动工作台.bat`，关闭后台用对应的 `停止工作台`。首次启动或在 macOS 和 Windows 间搬迁后，需要联网从 `registry.npmmirror.com` 安装锁定的 npm 依赖及其平台二进制文件。如果浏览器没自动打开，请用启动脚本打印的本地地址。默认是 `http://127.0.0.1:4173`，端口占用时会另选。

**习惯用终端的话**：

```sh
npm --prefix _system ci --no-audit --no-fund
npm --prefix _system run build
node _system/scripts/control.mjs start --plugin
```

阅读、笔记、本地搜索和 LaTeX 编辑不需要 API Key。编译 LaTeX 还要安装 **Tectonic** 和模板所需字体；找不到编译器时可设置 `TECTONIC_PATH`。首次编译可能要下载 TeX 宏包资源，离线编译需要已有缓存，或在启动 EchoPaper 前把 `TECTONIC_BUNDLE_PATH` 设为可信、兼容的本地宏包目录、ZIP 或 TTB 的绝对路径。指定时不会改用默认在线宏包重试。HZAU 幻灯片模板需要 **隶书** 和 **Times New Roman**，缺字体不会静默替换。已经安装 npm 依赖但启动有问题时，可以运行 `npm --prefix _system run doctor` 检查。

源码启动脚本默认用插件模式打开原工作台，通用对话和模型选择由宿主负责。翻译和 OCR 保留独立设置。需要使用原内置助手时，先保存并停止工作台，再运行 `node _system/scripts/control.mjs start`。详见[模式切换与宿主接入](_system/docs/PLUGIN.md)。

## 补充说明

- 仓库自带一个空白合成示例 `papers/DEMO/` 供试用；平时改源码不会每次敲字就触发编译，需要生成 PDF 时主动保存编译目标或点一下编译即可。
- 如果你想了解命令行工具、本地接口、翻译源配置或构建 macOS 桌面启动器，可以看 [`LOCAL_API.md`](_system/docs/LOCAL_API.md)、[`ACADEMIC_API.md`](_system/docs/ACADEMIC_API.md)、[`TRANSLATION_SERVICES.md`](_system/docs/TRANSLATION_SERVICES.md) 和 [`_system/native/README.md`](_system/native/README.md)。
- 这是一份清理过个人信息的公开源码版，不包含任何私人论文、文献库或密钥（详见 [`SHARING_NOTES.md`](SHARING_NOTES.md)）；自己本地用过之后，请不要直接把整个文件夹打成 ZIP 分享给别人。
- 第三方依赖各自遵循原开源许可；内置 HZAU 汇报模板中的校徽、照片等素材版权归原权利人所有（详见 [`ACADEMIC_REUSE.md`](_system/docs/ACADEMIC_REUSE.md)），本仓库暂未统一指定开源许可证。
