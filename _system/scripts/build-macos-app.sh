#!/bin/zsh
set -euo pipefail
workspace_root="$(cd "$(dirname "$0")/../.." && pwd -P)"
native_root="$workspace_root/_system/native"
app_name="EchoPaper 工作台.app"
output_app="${1:-$HOME/Applications/$app_name}"
if [[ -L "$output_app" || "$output_app" != *.app ]]; then
  print -u2 "请选择实际的 .app 输出位置：$output_app"
  exit 1
fi
bundle_id="local.echopaper.workbench"
if [[ -e "$output_app" ]]; then
  existing_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$output_app/Contents/Info.plist" 2>/dev/null || true)"
  if [[ "$existing_id" != "$bundle_id" ]]; then
    print -u2 "拒绝覆盖已有的无关应用：$output_app"
    exit 1
  fi
fi
node_path="$(command -v node || true)"
if [[ -z "$node_path" && -x "$HOME/.local/bin/node" ]]; then node_path="$HOME/.local/bin/node"; fi
if [[ -z "$node_path" ]]; then print -u2 '找不到 Node.js。'; exit 1; fi
build_root="$(mktemp -d "${TMPDIR:-/tmp}/echopaper-native.XXXXXX")"
trap 'rm -rf "$build_root"' EXIT
stage_app="$build_root/EchoPaper.app"
mkdir -p "$stage_app/Contents/MacOS" "$stage_app/Contents/Resources" "$build_root/EchoPaper.iconset"
/usr/bin/xcrun clang -fobjc-arc -fno-modules -O2 -mmacosx-version-min=13.0 -framework AppKit "$native_root/Icon.m" -o "$build_root/icon-generator"
"$build_root/icon-generator" "$build_root/EchoPaper.iconset"
/usr/bin/iconutil -c icns "$build_root/EchoPaper.iconset" -o "$stage_app/Contents/Resources/EchoPaper.icns"
/usr/bin/xcrun clang -fobjc-arc -fno-modules -O2 -mmacosx-version-min=13.0 -framework AppKit "$native_root/EchoPaper.m" -o "$stage_app/Contents/MacOS/EchoPaper"
/usr/bin/python3 - "$stage_app/Contents/Info.plist" "$workspace_root" "$node_path" <<'PY'
import plistlib, sys
info = {
    'CFBundleName': 'EchoPaper 工作台', 'CFBundleDisplayName': 'EchoPaper 工作台',
    'CFBundleIdentifier': 'local.echopaper.workbench', 'CFBundleExecutable': 'EchoPaper',
    'CFBundlePackageType': 'APPL', 'CFBundleShortVersionString': '1.1', 'CFBundleVersion': '4',
    'CFBundleIconFile': 'EchoPaper.icns', 'LSMinimumSystemVersion': '13.0',
    'NSHighResolutionCapable': True, 'NSPrincipalClass': 'NSApplication',
    'LSApplicationCategoryType': 'public.app-category.productivity',
    'NSHumanReadableCopyright': 'EchoPaper · Local paper writing workspace',
    'NSDesktopFolderUsageDescription': 'EchoPaper 需要访问桌面上的文章工作目录，以启动本地编辑和 LaTeX 编译服务。',
    'EchoPaperWorkspaceRoot': sys.argv[2], 'EchoPaperNodePath': sys.argv[3],
}
with open(sys.argv[1], 'wb') as stream: plistlib.dump(info, stream, sort_keys=False)
PY
/usr/bin/codesign --force --sign - "$stage_app"
/usr/bin/codesign --verify --strict "$stage_app"
mkdir -p "$(dirname "$output_app")"
if [[ -d "$output_app" ]]; then
  previous_directory="$native_root/previous"
  mkdir -p "$previous_directory"
  backup_dir="$(mktemp -d "$previous_directory/launcher-XXXXXXXX")"
  /usr/bin/ditto -c -k --keepParent "$output_app" "$backup_dir/EchoPaper.zip"
  /usr/bin/unzip -tq "$backup_dir/EchoPaper.zip" >/dev/null
  # Leave the backup in place even if installation fails.
  mv "$output_app" "$backup_dir/original.app"
  if ! mv "$stage_app" "$output_app"; then
    mv "$backup_dir/original.app" "$output_app"
    exit 1
  fi
  mv "$backup_dir/original.app" "$build_root/previous.app"
else
  mv "$stage_app" "$output_app"
fi
/usr/bin/touch "$output_app"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$output_app" || true
if (( $# == 0 )) && [[ -d "$HOME/Desktop" ]]; then
  shortcut="$HOME/Desktop/$app_name"
  if [[ ! -e "$shortcut" && ! -L "$shortcut" ]]; then
    ln -s "$output_app" "$shortcut"
  elif [[ ! "$shortcut" -ef "$output_app" ]]; then
    print -u2 "桌面已有同名项目，已保留：$shortcut"
  fi
fi
print "EchoPaper 工作台已构建：$output_app"
