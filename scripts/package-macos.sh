#!/usr/bin/env bash
set -euo pipefail

project_root=$(cd "$(dirname "$0")/.." && pwd)
build_cache="$project_root/.build/module-cache"
app_path="$project_root/dist/Profile Traffic Control.app"

mkdir -p "$build_cache" "$project_root/dist"

env \
  SWIFTPM_MODULECACHE_OVERRIDE="$build_cache" \
  CLANG_MODULE_CACHE_PATH="$build_cache" \
  XDG_CACHE_HOME="$project_root/.build/cache" \
  swift build --disable-sandbox -c release --product ProfileTrafficControlApp

env \
  SWIFTPM_MODULECACHE_OVERRIDE="$build_cache" \
  CLANG_MODULE_CACHE_PATH="$build_cache" \
  XDG_CACHE_HOME="$project_root/.build/cache" \
  swift build --disable-sandbox -c release --product ProfileTrafficControlNativeHost

binary_path=$(env \
  SWIFTPM_MODULECACHE_OVERRIDE="$build_cache" \
  CLANG_MODULE_CACHE_PATH="$build_cache" \
  XDG_CACHE_HOME="$project_root/.build/cache" \
  swift build --disable-sandbox -c release --show-bin-path)

rm -rf "$app_path"
mkdir -p "$app_path/Contents/MacOS" "$app_path/Contents/Helpers" "$app_path/Contents/Resources"

install -m 755 "$binary_path/ProfileTrafficControlApp" "$app_path/Contents/MacOS/ProfileTrafficControlApp"
install -m 755 "$binary_path/ProfileTrafficControlNativeHost" "$app_path/Contents/Helpers/ProfileTrafficControlNativeHost"
install -m 644 "$project_root/resources/Info.plist" "$app_path/Contents/Info.plist"

codesign --force --deep --sign - "$app_path" >/dev/null

echo "Built ad-hoc signed app: $app_path"
