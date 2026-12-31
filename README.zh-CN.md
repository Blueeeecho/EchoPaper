# EchoPaper

[English](README.md) | **简体中文** | [日本語](README.ja.md) | [한국어](README.ko.md)

EchoPaper 是一个在本地运行的科研工作台，可以用来读文献、记录实验、写 LaTeX 论文。打开浏览器就能使用，稿件和资料仍是电脑里的普通文件，也可以用熟悉的编辑器或其他 AI 编程助手继续修改。

比如读论文时，遇到有用的段落，除了翻译和记录笔记，还可以保存摘录及其对应的原文页码。以后写相关工作、整理实验或回复审稿意见时，能够再找到当时的文献和记录。

## 主要功能

- 文献阅读：导入本地论文目录，可以搜索英文原题和中文译题，按会议、期刊、年份和关键词查找文献。阅读时可以对照译文、划词翻译、保存摘录和撰写 Markdown 笔记。
- 课题管理：按课题整理文献、实验结果、进展和待办。通过文献关系图查看研究之间的联系，也可以把实验中的具体证据关联到论文的使用位置。
- 论文写作：在同一个页面编辑 LaTeX 并用 Tectonic 编译，从 PDF 跳转到源码或反向定位。支持 PDF 标注、版本对比、逐条整理审稿回复，以及检查和导出投稿压缩包。
- AI 辅助：接入自己的模型后，可以讨论文献、润色选中的文字，在差异审阅中决定接受哪些修改。还可以根据论文或笔记生成可编辑的 `.pptx` 汇报文稿。
- 「我的修改」默认开启。初稿和仅由 AI 修改的段落保持原色。在写作区输入、粘贴或删除一个字，整段就会标成浅绿色。上下箭头可逐段查看，点击「我的修改」可隐藏标记。标记不会写入正文或 PDF。
- 外部工具：提供 CLI 和 MCP 插件，方便在其他助手中读取或修改同一工作区。

## 安装与启动

### Windows 安装版（v1.0.0）

从 [v1.0.0 发布页](https://github.com/Blueeeecho/EchoPaper/releases/tag/v1.0.0)下载 [EchoPaper-1.0.0-win-x64.exe](https://github.com/Blueeeecho/EchoPaper/releases/download/v1.0.0/EchoPaper-1.0.0-win-x64.exe)。运行安装程序后，选择一个本地目录作为存放论文和笔记的工作区。安装包内置 Node.js、Python、Git 和 Tectonic。

这个预览安装包尚未签名，Windows 可能显示 SmartScreen 提示。安装包早于目前的源码版本，想体验新功能可以按下面的步骤从源码启动。

### macOS / Windows 源码版

请先安装 **Node.js 22.13 及以上的 22.x，或 Node.js 24.x**、**Git 2.28+** 和 **Python 3**。即使通过 ZIP 下载源码，打开论文工作区也需要 Git。请保留整个仓库目录，不要只拷贝 `_system`。

```sh
git clone https://github.com/Blueeeecho/EchoPaper.git
cd EchoPaper
```

macOS 双击 `启动工作台.command`，Windows 双击 `启动工作台.bat`。关闭后台服务时，运行对应的 `停止工作台` 脚本。首次启动或在两个系统间搬迁后，需要联网从 `registry.npmmirror.com` 安装锁定的 npm 依赖及平台二进制文件。

如果浏览器没有自动打开，可使用启动脚本打印的本地地址。默认是 `http://127.0.0.1:4173`，端口被占用时会另选。

也可以直接在终端运行：

```sh
npm --prefix _system ci --no-audit --no-fund
npm --prefix _system run build
node _system/scripts/control.mjs start
```

如果想把 AI 助手交给外部宿主，可先停止正在运行的工作台，再执行 `node _system/scripts/control.mjs start --plugin` 进入插件模式；宿主配置见[插件指南](_system/docs/PLUGIN.md)。

仓库中有一个供试用的合成示例项目 `papers/DEMO/`。修改 LaTeX 不会在每次输入时触发编译；需要更新 PDF 时，主动保存编译目标或点击编译即可。

### 按需配置

- **LaTeX 编译：** 需要安装 Tectonic 和模板需要的字体。如果找不到编译器，可设置 `TECTONIC_PATH`。首次编译可能要下载 TeX 宏包。离线编译可以使用已有缓存，也可以在启动前将 `TECTONIC_BUNDLE_PATH` 设为可信、兼容的本地资源目录、ZIP 或 TTB 的绝对路径。指定后不再用默认在线宏包重试。
- **AI、翻译与 OCR：** 读文献、记笔记、本地搜索和 LaTeX 编辑不需要 API Key。使用 AI 助手、全文翻译或 OCR 解析时，在设置中配置自己的接口与密钥。启用外部服务后，待处理的文本或文档可能会发送给相应的服务商。密钥保存在 macOS 钥匙串或 Windows 凭据管理器中，不会明文写入仓库。
- **汇报模板：** 内置 HZAU 幻灯片模板需要隶书和 Times New Roman，缺少字体时不会擅自替换。

安装 npm 依赖后，如果启动仍有问题，可以运行 `npm --prefix _system run doctor`。

macOS 上钥匙串需要授权时，自动 OCR 和翻译会暂停，已处理的进度会保留。在设置中测试对应服务，然后回到资料库重新开启自动处理。主动测试或保存凭据时，系统可能弹出授权窗口。详见[翻译与 OCR 设置](_system/docs/TRANSLATION_SERVICES.md)。

## 使用文档

- [CLI 与 MCP 插件](_system/docs/PLUGIN.md)
- [本地接口](_system/docs/LOCAL_API.md)与[学术工作台接口](_system/docs/ACADEMIC_API.md)
- [翻译与 OCR 设置](_system/docs/TRANSLATION_SERVICES.md)
- [macOS 桌面启动器](_system/native/README.md)

## 分享与许可

这份公开源码已清理个人论文、文献库和密钥。本地使用后，请不要直接把整个工作区打包分享，具体排除项见 [SHARING_NOTES.md](SHARING_NOTES.md)。

EchoPaper 的原创代码和文档采用 [MIT 许可证](LICENSE)。第三方依赖沿用各自的许可，MIT 许可证不覆盖 HZAU 汇报模板、校徽、照片或其他第三方素材，其权利仍归原权利人所有。详见 [ACADEMIC_REUSE.md](_system/docs/ACADEMIC_REUSE.md)。
