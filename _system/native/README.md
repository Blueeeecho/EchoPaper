# EchoPaper 工作台 · macOS 启动器

双击桌面的蓝色书本图标 **EchoPaper 工作台**，或在 Spotlight 搜索同名应用。启动器在默认浏览器里打开本机科研工作台。使用网页时可以关闭启动台窗口。

- 启动器会检查本机 4173 到 4203 端口，复用属于当前工作区的插件模式服务。若原后台处于独立模式，先保存编辑、等待任务完成，再正常停止原后台并重试。
- 没有服务时，启动器调用工作区的 `_system/scripts/control.mjs start --plugin --no-open`。首次启动可能需要联网安装依赖并构建网页。若 macOS 提示选择文件夹，请选取构建启动器时绑定的工作区根目录。
- 点击「打开工作台」或再次点 Dock 图标，默认浏览器会打开工作台地址。浏览器可能会新建标签页。「重新检查」会检查或启动服务。「打开文件夹」在访达中显示工作区。
- 退出启动器后，本地服务会继续运行。需要完全关闭时，保存工作后运行工作区中的 `停止工作台.command`。

## 安装或更新

需要 macOS 13 或更新版本、Xcode Command Line Tools 和 Node.js 22.13 或更新版本。在可信的 EchoPaper 源码工作区根目录运行一次

```sh
_system/scripts/build-macos-app.sh
```

默认安装到 `~/Applications/EchoPaper 工作台.app`，并在桌面创建同名快捷方式。可将应用拖入 Dock。桌面已有同名项目时保留原项目。也可传入自定义的 `.app` 输出路径，此时不会创建桌面快捷方式。

构建会把本机工作区和 Node.js 路径写入启动器，并使用本地临时签名。移动工作区或更换电脑后请重新构建。更新同一启动器时，旧版压缩包存放在 `_system/native/previous/`。请勿公开包含个人路径的应用或备份。

本地启动日志位于 `~/Library/Logs/EchoPaper/native-startup.log`，工作台服务日志位于 `_system/runtime/server.log`。
