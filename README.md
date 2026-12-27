# EchoPaper

**English** | [简体中文](README.zh-CN.md)

Research usually ends up scattered across too many places: PDFs in one app, translations in a browser tab, notes in Markdown files, manuscripts in a LaTeX editor, and group-meeting slides in PowerPoint. **EchoPaper** brings those pieces together into one ordinary local folder on your computer—open it in your browser, work directly on your own files, and keep everything on disk without cloud lock-in.

## Use EchoPaper from your coding agent

The [portable plugin](_system/plugin/README.md) provides a local CLI and an MCP server for Codex, Antigravity, T3 Code and Orca. It works without the web workbench or a second model account. It starts read-only. You can grant reviewed edits and offline Tectonic builds separately. Open the original workbench with `node _system/scripts/echopaper.mjs plugin ui --workspace "$PWD" --section papers`. The command reuses the running application and its existing local port.

Try the synthetic paper from a clean source checkout with Node.js 22.13+ in a POSIX shell or PowerShell.

```sh
npm --prefix _system ci
npm --prefix _system run build:plugin
node _system/release-plugin/echopaper/dist/cli.mjs project DEMO --workspace "$PWD"
```

The build outputs `_system/release-plugin/echopaper.zip`. Unpack it on the execution host, then use the [host setup instructions](_system/plugin/README.md). The [plugin workflow](.github/workflows/plugin.yml) also packages the portable ZIP as the `echopaper-plugin` artifact. The desktop installer is a separate distribution.

## Choose a workspace

Use the [macOS launcher](_system/native/README.md) to open an existing workspace or initialize an empty folder. The app remembers your last workspace. Switching folders leaves other workspaces available in their browser tabs. The app supplies the program, plugin and default skill.

Each topic has a directory for notes (`问题与选题/`), literature (`文献/`), materials (`资料/`), experiments and evidence (`实验与结果/`), papers (`写作/<paper-id>/`) and slides (`汇报/`). Each paper keeps its own `manuscript/`. Include hidden `.echopaper/` metadata when moving a workspace. Relink external folders on a new device. Host logins and Keychain credentials stay on the original device.

You can continue to use an existing `papers/` workspace. To migrate, save and close its editors, wait for background jobs to finish and choose **文件 → 迁移旧工作区…** in the launcher. Review the inventory and select a new destination outside the source. Migration verifies the copy and keeps the source intact. Continue editing only in the new workspace and update the host's `--workspace` argument. Old backups remain in the source workspace. Restore archives into the matching layout.

## What you can do with it

- **Read papers without losing context**: Connect your local paper folders to browse titles, translated Chinese titles, venues/years, and keywords at a glance, search across originals and translations, and read PDFs side-by-side with translations and Markdown notes.
- **Keep each research topic straight**: Track milestones and daily todos, organize experiment records and link them to paper evidence in the Experiments and Results workspace, and explore an interactive map showing how the papers in a topic connect to one another.
- **Write and revise LaTeX in one place**: Edit manuscripts with Tectonic PDF preview, jump back and forth between source lines and the PDF, leave highlights or sticky notes on pages, manage point-by-point reviewer responses, and bundle clean submission archives.
- **Prepare a talk** with the slide editor and export an editable `.pptx`. Review an outline or slide revision request and send it directly to your host.
- **Ask your host to review a manuscript** from 研究 → 交给宿主审阅. Choose an existing Codex session, start a task with T3 Code or Orca, or open an Antigravity draft on macOS. See the [supported actions and setup](_system/plugin/README.md#send-a-research-request-to-your-host).

## Quick start

**Windows installer (v1.0.0)**: Download [EchoPaper-1.0.0-win-x64.exe](https://github.com/Blueeeecho/EchoPaper/releases/download/v1.0.0/EchoPaper-1.0.0-win-x64.exe) from the [v1.0.0 release](https://github.com/Blueeeecho/EchoPaper/releases/tag/v1.0.0) and choose a local workspace folder for your papers and notes. The installer bundles Node.js, Python, Git, and Tectonic. This preview installer is unsigned; Windows may show a SmartScreen warning.

**macOS or Windows from source**:

Use **Node.js 22.13 or later in the 22.x line, or Node.js 24.x**, and install **Git 2.28+** and **Python 3**. Git is needed to open the paper workspace even if you downloaded a ZIP. Keep the whole repository folder together, not just `_system`.

```sh
git clone https://github.com/Blueeeecho/EchoPaper.git
cd EchoPaper
```

**Easiest way**: double-click `启动工作台.command` on macOS or `启动工作台.bat` on Windows. To stop the server, use the matching `停止工作台` script. First launch (or moving between macOS and Windows) needs internet access to install the locked npm dependencies from `registry.npmmirror.com` and their platform binaries. If the browser doesn't open, use the local address printed by the launcher. It normally uses `http://127.0.0.1:4173`, but picks another port if needed.

**Mac app icon** — Run `_system/scripts/build-macos-app.sh` once to install **EchoPaper 工作台** in your user Applications folder and create a desktop shortcut. Open the blue book icon to start or reuse this workspace in plugin mode. The workbench opens in your default browser. See the [macOS launcher guide](_system/native/README.md) for prerequisites and custom install paths.

**Prefer the terminal?**

```sh
npm --prefix _system ci --no-audit --no-fund
npm --prefix _system run build
node _system/scripts/control.mjs start --plugin
```

Reading, notes, local search and LaTeX editing don't need an API key. To compile LaTeX, install **Tectonic** (set `TECTONIC_PATH` if it isn't found) and the template's fonts. The first build may need to download a TeX bundle; offline builds need cached assets or a trusted local Tectonic resource bundle. Set `TECTONIC_BUNDLE_PATH` to the absolute path of a compatible directory, ZIP or TTB before starting EchoPaper. If it is set, EchoPaper uses that bundle without retrying the default network bundle. The HZAU slide template requires **LiSu (隶书)** and **Times New Roman** and does not silently replace them. If setup fails, run `npm --prefix _system run doctor` after installing npm dependencies.

The source launchers use the original workbench in plugin mode. Your host handles chat and model selection. Translation and OCR have their own settings. To use the standalone assistant, save and stop the workbench first, then run `node _system/scripts/control.mjs start`. See the [mode and host guide](_system/plugin/README.md).

## More

- Sample project lives in `papers/DEMO/`; LaTeX edits sync on disk and only compile when you save a build target or click Compile.
- Looking for CLI commands, local APIs, translation setup, or the optional macOS launcher? See [`LOCAL_API.md`](_system/docs/LOCAL_API.md), [`ACADEMIC_API.md`](_system/docs/ACADEMIC_API.md), [`TRANSLATION_SERVICES.md`](_system/docs/TRANSLATION_SERVICES.md), and [`_system/native/README.md`](_system/native/README.md).
- This is a sanitized public source release with no personal papers or credentials ([`SHARING_NOTES.md`](SHARING_NOTES.md)). After using it locally, avoid zipping the whole folder to share.
- Third-party packages keep their original licenses, and the included HZAU slide template assets retain their original rights ([`ACADEMIC_REUSE.md`](_system/docs/ACADEMIC_REUSE.md)); no unified open-source license is declared for the repository as a whole.
