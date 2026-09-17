#!/usr/bin/env bash
set -euo pipefail

project_root=$(cd "$(dirname "$0")/.." && pwd)
target_dir="$project_root/target/release"

# Build the extension here as well so a native-only package cannot contain stale UI.
bun run "$project_root/scripts/build-extension.ts"
bash "$project_root/scripts/run-cargo.sh" build --workspace --release

case "$(uname -s)" in
  Darwin)
    app_path="$project_root/dist/Profile Traffic Control.app"
    if [[ "$(basename "$app_path")" != "Profile Traffic Control.app" ]]; then
      echo "Refusing to replace unexpected app path: $app_path" >&2
      exit 1
    fi
    rm -rf "$app_path"
    mkdir -p "$app_path/Contents/MacOS" "$app_path/Contents/Helpers" "$app_path/Contents/Resources"
    cp -R "$project_root/dist/extension" "$app_path/Contents/Resources/extension"
    install -m 755 "$target_dir/ProfileTrafficControl" "$app_path/Contents/MacOS/ProfileTrafficControl"
    install -m 755 "$target_dir/ProfileTrafficControlNativeHost" "$app_path/Contents/Helpers/ProfileTrafficControlNativeHost"
    install -m 644 "$project_root/resources/Info.plist" "$app_path/Contents/Info.plist"
    codesign --force --deep --sign - "$app_path" >/dev/null
    echo "Built Rust menu-bar app: $app_path"
    ;;
  *)
    platform_dir="$project_root/dist/native-$(uname -s)-$(uname -m)"
    mkdir -p "$platform_dir"
    rm -rf "$platform_dir/extension"
    cp -R "$project_root/dist/extension" "$platform_dir/extension"
    install -m 755 "$target_dir/ProfileTrafficControl" "$platform_dir/ProfileTrafficControl"
    install -m 755 "$target_dir/ProfileTrafficControlNativeHost" "$platform_dir/ProfileTrafficControlNativeHost"
    echo "Built Rust native binaries: $platform_dir"
    ;;
esac
