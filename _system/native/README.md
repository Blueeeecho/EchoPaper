# EchoPaper 工作台 · macOS 启动器

双击桌面的蓝色书本图标 **EchoPaper 工作台**，或在 Spotlight 搜索同名应用。首次打开时选择已有工作区，或选择空文件夹新建。下次启动会直接在默认浏览器里打开上次使用的工作区。路径失效或启动失败时，启动器会显示处理选项。你可以重新定位目录，也可以从「文件 → 最近使用的工作区」选择。

- 在浏览器使用工作台时，点 Dock 的蓝色书本图标可返回启动器。「在访达中显示工作区」定位当前科研文件夹。「切换工作区」选择另一个工作区并在浏览器打开，原工作区的服务和标签页继续使用。
- 「新建工作区」会在选中的空文件夹内初始化数据目录。已有论文和历史无需移动，旧布局可直接打开。
- 初次打开已运行的工作区时复用相同目录的服务。若该工作区正在使用独立模式，保存工作并正常停止它的服务，再用启动器打开。
- 点击「从备份恢复」可选择空文件夹并直接进入网页的「备份与恢复」。新布局 ZIP 在新工作区恢复；旧布局 ZIP 先打开旧工作区，再在网页导入并检查差异。
- 打开已有工作区时也可直接选择新布局中的科研项目文件夹，启动器会打开所属工作区并定位到该项目。「文件 → 打开插件文件夹」可在访达查看应用随附的插件。

## 迁移旧工作区

打开旧布局工作区后，选择「文件 → 迁移旧工作区…」查看项目、论文、编译目标、资料和复制体量。核对预览后，保存工作，关闭旧工作区的编辑页面并等待后台任务完成。确认迁移时填写一个尚未创建的目标目录名。

迁移会重新核对预览并将资料复制到新目录。迁移完成后打开新工作区，旧工作区与服务留在原位。迁移期间请保持启动器打开。

退出启动器后，本地服务继续运行。需要正常停止选定工作区时，可用已安装应用里的控制器：

```sh
program="$HOME/Applications/EchoPaper 工作台.app/Contents/Resources/workbench"
"$program/tools/node/bin/node" "$program/_system/scripts/control.mjs" stop --workspace "/完整/工作区路径"
```

## 构建或更新

当前发行目标为 Apple Silicon 和 macOS 13 或更新版本。构建端需要 Xcode Command Line Tools、Node.js 22 和源码目录的 npm 依赖。在可信的 EchoPaper 源码目录运行：

```sh
_system/scripts/build-macos-app.sh
```

默认安装到 `~/Applications/EchoPaper 工作台.app` 并保留现有桌面快捷方式。更新会保留旧版应用支持的本机工作区绑定。旧应用存档位于安装目录旁的 `.echopaper-launcher-backups/`。

传入自定义 `.app` 路径可单独构建，例如：

```sh
_system/scripts/build-macos-app.sh "/tmp/EchoPaper 测试.app"
```

应用随附工作台程序、预构建界面、Node、Python、Tectonic 和默认模板。Git 使用 macOS Git。构建会校验运行组件摘要并使用本地临时签名。离线构建可通过 `ECHOPAPER_MACOS_RUNTIME_CACHE` 使用已下载且与 `runtime-lock.json` 匹配的运行组件。已有论文、私人技能和运行状态留在用户文件夹。应用可放在其他目录，工作区也可单独搬迁。

服务日志在旧工作区的 `_system/runtime/server.log` 或新工作区的 `.echopaper/_system/runtime/server.log`。可从启动器的「帮助 → 查看运行日志」打开所在目录。
