#!/bin/zsh
set -euo pipefail
source_root="$(cd "$(dirname "$0")/../.." && pwd -P)"
native_root="$source_root/_system/native"
app_name="EchoPaper 工作台.app"
output_app="${1:-$HOME/Applications/$app_name}"
if [[ -L "$output_app" || "$output_app" != *.app ]]; then
  print -u2 "请选择实际的 .app 输出位置：$output_app"
  exit 1
fi
# The default destination upgrades the installed blue launcher. Explicit
# destinations can be built and tested without changing Finder registration.
bundle_id="${ECHOPAPER_APP_BUNDLE_ID:-local.echopaper.workbench}"
legacy_root="${ECHOPAPER_INITIAL_WORKSPACE:-}"
if [[ -e "$output_app" ]]; then
  existing_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$output_app/Contents/Info.plist" 2>/dev/null || true)"
  if [[ "$existing_id" != "$bundle_id" ]]; then
    print -u2 "拒绝覆盖已有的无关应用：$output_app"
    exit 1
  fi
  if [[ -z "$legacy_root" ]]; then
    legacy_root="$(/usr/libexec/PlistBuddy -c 'Print :EchoPaperWorkspaceRoot' "$output_app/Contents/Info.plist" 2>/dev/null || true)"
  fi
fi
node_path="$(command -v node || true)"
if [[ -z "$node_path" && -x "$HOME/.local/bin/node" ]]; then node_path="$HOME/.local/bin/node"; fi
if [[ -z "$node_path" ]]; then print -u2 '构建需要 Node.js。'; exit 1; fi
build_root="$(mktemp -d "${TMPDIR:-/tmp}/echopaper-native.XXXXXX")"
trap 'rm -rf "$build_root"' EXIT
stage_app="$build_root/EchoPaper.app"
resources="$stage_app/Contents/Resources"
mkdir -p "$stage_app/Contents/MacOS" "$resources" "$build_root/EchoPaper.iconset"
/usr/bin/xcrun clang -fobjc-arc -fno-modules -O2 -mmacosx-version-min=13.0 -framework AppKit "$native_root/Icon.m" -o "$build_root/icon-generator"
"$build_root/icon-generator" "$build_root/EchoPaper.iconset"
/usr/bin/python3 - "$build_root/EchoPaper.iconset" "$resources/EchoPaper.icns" <<'PY'
import pathlib, struct, sys
images = {
    b'icp4': '16x16', b'ic11': '16x16@2x', b'icp5': '32x32', b'ic12': '32x32@2x',
    b'ic07': '128x128', b'ic13': '128x128@2x', b'ic08': '256x256',
    b'ic14': '256x256@2x', b'ic09': '512x512', b'ic10': '512x512@2x',
}
chunks = []
for tag, size in images.items():
    image = (pathlib.Path(sys.argv[1]) / f'icon_{size}.png').read_bytes()
    chunks.append(struct.pack('>4sI', tag, len(image) + 8) + image)
body = b''.join(chunks)
pathlib.Path(sys.argv[2]).write_bytes(struct.pack('>4sI', b'icns', len(body) + 8) + body)
PY
/usr/bin/xcrun clang -fobjc-arc -fno-modules -O2 -mmacosx-version-min=13.0 -framework AppKit "$native_root/EchoPaper.m" -o "$stage_app/Contents/MacOS/EchoPaper"
cp "$native_root/README.md" "$resources/Launcher.md"
"$node_path" "$native_root/stage-program.mjs" "$resources/workbench" "$build_root"
/usr/bin/python3 - "$stage_app/Contents/Info.plist" "$bundle_id" "$legacy_root" <<'PY'
import os, plistlib, sys
info = {
    'CFBundleName': 'EchoPaper 工作台', 'CFBundleDisplayName': 'EchoPaper 工作台',
    'CFBundleIdentifier': sys.argv[2], 'CFBundleExecutable': 'EchoPaper',
    'CFBundlePackageType': 'APPL', 'CFBundleShortVersionString': '1.2', 'CFBundleVersion': '5',
    'CFBundleIconFile': 'EchoPaper.icns', 'LSMinimumSystemVersion': '13.0',
    'NSHighResolutionCapable': True, 'NSPrincipalClass': 'NSApplication',
    'LSApplicationCategoryType': 'public.app-category.productivity',
    'NSHumanReadableCopyright': 'EchoPaper · Local paper writing workspace',
    'NSDesktopFolderUsageDescription': 'EchoPaper 需要访问您选择的科研工作区，以提供本地编辑和 LaTeX 编译。',
}
if sys.argv[3]:
    if not os.path.isabs(sys.argv[3]):
        raise SystemExit('ECHOPAPER_INITIAL_WORKSPACE must be absolute')
    info['EchoPaperWorkspaceRoot'] = sys.argv[3]
with open(sys.argv[1], 'wb') as stream: plistlib.dump(info, stream, sort_keys=False)
PY
/usr/bin/codesign --force --sign - "$stage_app"
/usr/bin/codesign --verify --strict "$stage_app"
mkdir -p "$(dirname "$output_app")"
if [[ -d "$output_app" ]]; then
  previous_directory="$(dirname "$output_app")/.echopaper-launcher-backups"
  mkdir -p "$previous_directory"
  backup_dir="$(mktemp -d "$previous_directory/launcher-XXXXXXXX")"
  /usr/bin/ditto -c -k --keepParent "$output_app" "$backup_dir/EchoPaper.zip"
  /usr/bin/unzip -tq "$backup_dir/EchoPaper.zip" >/dev/null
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
if (( $# == 0 )); then
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$output_app" || true
  if [[ -d "$HOME/Desktop" ]]; then
    shortcut="$HOME/Desktop/$app_name"
    if [[ ! -e "$shortcut" && ! -L "$shortcut" ]]; then
      ln -s "$output_app" "$shortcut"
    elif [[ ! "$shortcut" -ef "$output_app" ]]; then
      print -u2 "桌面已有同名项目，已保留：$shortcut"
    fi
  fi
fi
print "EchoPaper 工作台已构建：$output_app"
