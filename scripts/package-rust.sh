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
    identity_file="$project_root/.build/macos-signing-identity"
    signing_identity="${PTC_CODESIGN_IDENTITY:-}"
    if [[ -z "$signing_identity" && -f "$identity_file" ]]; then
      signing_identity=$(cat "$identity_file")
    fi
    if [[ -z "$signing_identity" ]]; then
      # Reuse a certificate-backed identity so macOS can recognize app updates.
      available_identities=$(security find-identity -v -p codesigning)
      for certificate_type in "Developer ID Application:" "Apple Development:"; do
        matching_identities=$(awk -v label="$certificate_type" 'index($0, label) {print $2}' <<< "$available_identities")
        if [[ "$matching_identities" == *$'\n'* ]]; then
          echo "Multiple $certificate_type identities found. Set PTC_CODESIGN_IDENTITY explicitly." >&2
          exit 1
        fi
        if [[ -n "$matching_identities" ]]; then
          signing_identity="$matching_identities"
          break
        fi
      done
    fi
    if [[ -z "$signing_identity" ]]; then
      signing_identity="-"
      echo "Warning: ad-hoc signing can require renewed macOS data permissions after every update. Set PTC_CODESIGN_IDENTITY to a signing certificate." >&2
    fi
    # Sign nested code first, with stable identifiers; do not rewrite nested
    # signatures implicitly with --deep.
    codesign --force --sign "$signing_identity" --identifier dev.will.ProfileTrafficControl.NativeHost "$app_path/Contents/Helpers/ProfileTrafficControlNativeHost" >/dev/null
    codesign --force --sign "$signing_identity" "$app_path" >/dev/null
    codesign --verify --deep --strict "$app_path"
    if [[ "$signing_identity" != "-" ]]; then
      mkdir -p "$(dirname "$identity_file")"
      printf '%s\n' "$signing_identity" > "$identity_file"
    fi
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
