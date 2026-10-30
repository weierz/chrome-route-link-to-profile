#!/usr/bin/env bash
# Builds dist/Profile Link Router.app: the menu bar app, its native helper, MCP server,
# Sparkle, and the bundled extension, signed inside-out.
set -euo pipefail

project_root=$(cd "$(dirname "$0")/.." && pwd)
# Keep Swift's build cache out of the repository, which may live in a synced folder.
scratch="${PLR_BUILD_DIR:-$HOME/Library/Caches/ProfileLinkRouter/build}"
# Synced folders such as Dropbox stamp Finder metadata on files, which code signing
# rejects, so the app is assembled and signed in the cache and then copied to dist/.
signed_app="${scratch%/build}/app/Profile Link Router.app"
app_path="$signed_app"
dist_app="$project_root/dist/Profile Link Router.app"

bun run "$project_root/scripts/build-extension.ts"
(cd "$project_root" && swift build -c release --scratch-path "$scratch" --product ProfileLinkRouter)
(cd "$project_root" && swift build -c release --scratch-path "$scratch" --product ProfileLinkRouterNativeHost)
(cd "$project_root" && swift build -c release --scratch-path "$scratch" --product ProfileLinkRouterMCP)
binaries="$scratch/release"
sparkle=$(find "$scratch/artifacts" -path "*macos*/Sparkle.framework" -maxdepth 6 -type d | head -1)
[[ -d "$sparkle" ]] || { echo "Sparkle.framework was not found under $scratch/artifacts." >&2; exit 1; }

rm -rf "$app_path"
mkdir -p "$(dirname "$app_path")"
mkdir -p "$app_path/Contents/MacOS" "$app_path/Contents/Helpers" "$app_path/Contents/Resources" "$app_path/Contents/Frameworks"
install -m 755 "$binaries/ProfileLinkRouter" "$app_path/Contents/MacOS/ProfileLinkRouter"
install -m 755 "$binaries/ProfileLinkRouterNativeHost" "$app_path/Contents/Helpers/ProfileLinkRouterNativeHost"
install -m 755 "$binaries/ProfileLinkRouterMCP" "$app_path/Contents/Helpers/ProfileLinkRouterMCP"
ditto "$sparkle" "$app_path/Contents/Frameworks/Sparkle.framework"
# The downloader service is only for sandboxed apps.
rm -rf "$app_path/Contents/Frameworks/Sparkle.framework/Versions/B/XPCServices/Downloader.xpc"
cp -R "$project_root/dist/extension" "$app_path/Contents/Resources/extension"
install -m 644 "$project_root/resources/AppIcon.icns" "$app_path/Contents/Resources/AppIcon.icns"
install -m 644 "$project_root/resources/MenuBarIcon.png" "$app_path/Contents/Resources/MenuBarIcon.png"

plist="$app_path/Contents/Info.plist"
install -m 644 "$project_root/resources/Info.plist" "$plist"
setting() { /usr/bin/plutil -extract "$1" raw -o - "$project_root/resources/update.json"; }
/usr/bin/plutil -replace SUPublicEDKey -string "$(setting publicKey)" "$plist"
feed_url=$(setting feedUrl)
if [[ -n "$feed_url" ]]; then
  /usr/bin/plutil -replace SUFeedURL -string "$feed_url" "$plist"
fi

identity_file="$project_root/.build/macos-signing-identity"
signing_identity="${PLR_CODESIGN_IDENTITY:-}"
if [[ -z "$signing_identity" && -f "$identity_file" ]]; then
  signing_identity=$(cat "$identity_file")
fi
if [[ -z "$signing_identity" ]]; then
  # Reuse a certificate-backed identity so macOS recognizes updates as the same app.
  available_identities=$(security find-identity -v -p codesigning)
  for certificate_type in "Developer ID Application:" "Apple Development:"; do
    matching_identities=$(awk -v label="$certificate_type" 'index($0, label) {print $2}' <<< "$available_identities")
    if [[ "$matching_identities" == *$'\n'* ]]; then
      echo "Multiple $certificate_type identities found. Set PLR_CODESIGN_IDENTITY explicitly." >&2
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
  echo "Warning: ad-hoc signing can require renewed macOS permissions after every update. Set PLR_CODESIGN_IDENTITY to a signing certificate." >&2
fi

# Copied files can carry extended attributes that code signing rejects.
xattr -cr "$app_path"

# Sign nested code first, with stable identifiers; never rely on --deep to re-sign.
sign() { codesign --force --sign "$signing_identity" "$@" >/dev/null; }
framework="$app_path/Contents/Frameworks/Sparkle.framework"
sign "$framework/Versions/B/XPCServices/Installer.xpc"
sign "$framework/Versions/B/Autoupdate"
sign "$framework/Versions/B/Updater.app"
sign "$framework"
sign --identifier com.weierz.ProfileLinkRouter.NativeHost "$app_path/Contents/Helpers/ProfileLinkRouterNativeHost"
sign --identifier com.weierz.ProfileLinkRouter.MCP "$app_path/Contents/Helpers/ProfileLinkRouterMCP"
sign "$app_path"
codesign --verify --deep --strict "$app_path"
if [[ "$signing_identity" != "-" ]]; then
  mkdir -p "$(dirname "$identity_file")"
  printf '%s\n' "$signing_identity" > "$identity_file"
fi
rm -rf "$dist_app"
ditto --norsrc --noextattr "$app_path" "$dist_app"
echo "Built $app_path (signed) and copied it to $dist_app"
