# EchoPaper

**English** | [简体中文](README.zh-CN.md) | [日本語](README.ja.md) | [한국어](README.ko.md)

EchoPaper is a local research workspace for reading papers, keeping track of experiments and writing LaTeX manuscripts. It runs in a browser and works directly with files on your computer. You can use your usual editor or work with a coding assistant on the same files.

For example, while reading a paper, you can translate a passage, save it in your reading notes, and come back to its original PDF page later. When you're writing the related work or discussing an experiment, those notes and the original records are still in the workspace.

## Features

- Read PDFs from your local library, search original and Chinese-translated titles, filter by venue, year or keyword, and read translations alongside the original. Save excerpts and Markdown notes as you read.
- Organize papers by research topic, keep experiment records and daily progress, and view a map of relationships between papers. Link evidence from an experiment to the part of a manuscript that uses it.
- Edit LaTeX and compile with Tectonic. Jump between the source and PDF, annotate pages, compare versions, organize reviewer responses and check submission packages before exporting them.
- Configure your own AI model for paper discussion or draft revision. The writing tool shows suggested changes so you can choose which ones to apply. You can also generate editable `.pptx` presentations from papers or notes.
- **My edits** (我的修改) highlights paragraphs you edit in light green. Typing, pasting or deleting even one character counts. The initial draft and AI-only changes keep their original colour. Use the arrows to review edited paragraphs or hide the marks from the View menu. Marks stay out of the manuscript and PDF.
- Use the CLI or MCP plugin to work on the same project from an external assistant.

## Install and run

### Windows installer (v1.0.0)

Download [EchoPaper-1.0.0-win-x64.exe](https://github.com/Blueeeecho/EchoPaper/releases/download/v1.0.0/EchoPaper-1.0.0-win-x64.exe) from the [v1.0.0 release](https://github.com/Blueeeecho/EchoPaper/releases/tag/v1.0.0). Run the installer and choose a local workspace for your papers and notes. It includes Node.js, Python, Git and Tectonic.

The preview installer is unsigned, so Windows may show a SmartScreen warning. It predates the current source version; use the following instructions if you want to try the newer features.

### Run from source on macOS or Windows

Install **Node.js 22.13 or later in the 22.x line, or Node.js 24.x**, **Git 2.28+** and **Python 3**. Git is required even if you download the source as a ZIP. Keep the entire repository together, including folders outside `_system`.

```sh
git clone https://github.com/Blueeeecho/EchoPaper.git
cd EchoPaper
```

Double-click `启动工作台.command` on macOS or `启动工作台.bat` on Windows. Use the matching `停止工作台` script to stop EchoPaper. The first launch, or the first launch after moving between macOS and Windows, needs internet access to install the locked npm dependencies and platform binaries from `registry.npmmirror.com`.

If the browser doesn't open automatically, use the address printed by the launcher. It normally uses `http://127.0.0.1:4173`, or another port if that one is occupied.

You can also start from the terminal:

```sh
npm --prefix _system ci --no-audit --no-fund
npm --prefix _system run build
node _system/scripts/control.mjs start
```

To run the source build in plugin mode with an external assistant, stop any running instance and start it again with `node _system/scripts/control.mjs start --plugin`. See the [plugin guide](_system/docs/PLUGIN.md) for host configuration.

The repository contains a synthetic sample project at `papers/DEMO/`. You can edit a LaTeX file without compiling on every keystroke. Save a build target or click Compile when you want a new PDF.

### Optional setup

- **LaTeX:** Install Tectonic and the template's fonts. Set `TECTONIC_PATH` if the compiler is not detected. The first build may download a TeX bundle. For offline builds, use cached assets or set `TECTONIC_BUNDLE_PATH` to the absolute path of a trusted, compatible local directory, ZIP or TTB before starting EchoPaper. With this setting, EchoPaper uses the specified bundle without retrying the default network bundle.
- **AI, translation and OCR:** Reading, notes, local search and LaTeX editing work without an API key. To use AI chat, document translation or OCR, configure your own endpoint and credentials in Settings. Those services may receive the text or document you ask them to process. macOS Keychain or Windows Credential Manager stores the credentials, rather than the repository.
- **Presentations:** The included HZAU slide template needs LiSu (隶书) and Times New Roman. EchoPaper does not silently substitute missing fonts.

If startup fails after dependency installation, run `npm --prefix _system run doctor`.

On macOS, a locked Keychain pauses automatic OCR and translation while keeping completed work. Test the affected service in Settings, then enable automatic processing again in the library. Testing or saving a credential can open a system prompt. See the [service guide](_system/docs/TRANSLATION_SERVICES.md).

## Documentation

- [CLI and MCP plugin](_system/plugin/README.md)
- [Local API](_system/docs/LOCAL_API.md) and [academic API](_system/docs/ACADEMIC_API.md)
- [Translation and OCR setup](_system/docs/TRANSLATION_SERVICES.md)
- [macOS launcher](_system/native/README.md)

## Sharing and licenses

This public source release has been cleaned of personal papers, libraries and credentials. After using EchoPaper, avoid sharing a ZIP of your entire local workspace. See [SHARING_NOTES.md](SHARING_NOTES.md) for what to exclude.

EchoPaper’s original code and documentation are available under the [MIT License](LICENSE). Third-party packages retain their own licenses. The MIT License does not cover the HZAU slide template, university logos, photos, or other third-party materials; their rights remain with the original owners. See [ACADEMIC_REUSE.md](_system/docs/ACADEMIC_REUSE.md).
