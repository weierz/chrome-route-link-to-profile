# Profile Traffic Control

Profile Traffic Control routes links to the local Google Chrome profile where they belong. Version 0.2.2 uses a cross-platform Rust native layer and a Manifest V3 Chrome extension:

- The Chrome extension owns rule editing, profile binding, address-bar interception, and click interception.
- The Rust native host validates routes and launches the selected Chrome profile.
- The optional Rust tray/menu-bar app installs the native host manifest and provides setup diagnostics.

The tray app does not need to remain running. Chrome launches the native host only when a route needs another profile. Everything stays local; there is no account system, analytics, or network service.

## Platforms

The Rust source supports:

- macOS 13 or newer with Google Chrome
- Windows with Google Chrome
- Linux with Google Chrome or Chromium at a supported executable path

Native binaries must be compiled on their target operating system. The current packaging script creates a signed macOS app on macOS and standalone binaries on other Unix environments.

## Build

The local toolchain requires Bun and Rust.

```bash
bun install
bun run build
```

On macOS this creates:

- `dist/Profile Traffic Control.app` — Rust menu-bar app containing the native host
- `dist/extension` — unpacked Manifest V3 extension

Run all tests with:

```bash
bun run test
```

## macOS signing and profile-data permission

Packaging uses `PTC_CODESIGN_IDENTITY` when set, otherwise reuses the certificate recorded in `.build/macos-signing-identity`. On the first signed build it selects a unique Developer ID Application or Apple Development identity from the local keychain. Ambiguous identities require an explicit choice. The selected certificate is pinned for later builds; changing it is an identity migration and may require renewed macOS permission.

Without a certificate, packaging warns and falls back to ad-hoc signing for local development. Ad-hoc signatures change identity between builds and can invalidate saved privacy permissions. The native helper is signed separately with a fixed identifier before the app is signed and verified. Apple Development signing here is for local use, not a notarized distribution release.

If Rules says macOS blocked Chrome profile data, open **System Settings → Privacy & Security → Files & Folders → Profile Traffic Control**, enable **Google Chrome**, and then select **Refresh** in Rules. Grant only the relevant app-data permission. Reinstalling the Chrome connection does not restore privacy permissions. Direct helper execution from a terminal does not prove Chrome-launched access because macOS attributes access to the responsible app.

## Install the native app

1. Move `dist/Profile Traffic Control.app` into `/Applications`.
2. Open it once. The menu-bar app registers the bundled Rust native host and prepares the bundled extension in `~/Library/Application Support/Profile Traffic Control/extension`.
3. The app may then remain open in the menu bar or be quit. Routing continues because Chrome starts the helper on demand.

The app writes only:

- `~/Library/Application Support/Profile Traffic Control/config.json`
- `~/Library/Application Support/Profile Traffic Control/extension/` (managed extension files)
- `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/dev.profiletrafficcontrol.nativehost.json`

Windows registers the manifest under the current user's Chrome `NativeMessagingHosts` registry key. Linux installs the manifest under the current user's Google Chrome configuration directory.

## Install the extension

Repeat in every Chrome profile that participates in routing:

1. Choose **Set Up Chrome Extension…** from the app menu. It prepares the current bundled files, opens their folder, and opens Chrome’s extension settings.
2. In each participating Chrome profile, open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select `~/Library/Application Support/Profile Traffic Control/extension`. For development, `dist/extension` remains available.
4. Pin Profile Traffic Control. Clicking its icon opens the Rules page directly.
5. The extension identifies the current profile automatically. No manual profile selection is needed. If several profiles are signed out or share the same account, Chrome cannot uniquely identify them; routing pauses until a unique identity is available.

**Repair Chrome Connection** only repairs the native helper registration. It reports success or failure in the menu; it does not install the extension in Chrome.

After updating the app, reopen it, then click **Reload** for the extension in every participating profile. Refresh existing web pages to update their content scripts. App packaging always rebuilds and bundles the extension, including when using `build:native`.

The extension ID is stabilized as `mfkmhfnhilbgkpjjahamepgciodlagin`, matching the native host manifest.

## Edit rules

Click the extension icon to open **Rules**. The page provides:

- Global enable or pause
- Ordered `contains` and `equals` rules
- Chrome profile destinations
- Per-rule enable state
- A focused rule editor with reordering and deletion
- Explicit Save and Discard controls for pending changes

Rules are stored in the native layer's local JSON file so every participating Chrome profile sees the same ordered configuration. Other profiles refresh within one minute; opening the Rules page syncs immediately. **Refresh** is also available when there are no pending changes.

## Behavior

- Rules are evaluated top to bottom; the first enabled match wins.
- Address-bar entries, bookmarks, and matching top-level navigations can route across profiles.
- A URL already targeting the current Chrome profile opens normally.
- Current-tab cross-profile routing closes the source first and then opens the destination. If it was the profile's last tab, a replacement New Tab preserves the window.
- Modifier and `_blank` clicks keep their originating tab.
- Unsupported, unmatched, unbound, or failed routes open normally in the current profile.
- Only HTTP and HTTPS URLs are accepted.

## Architecture

The Cargo workspace contains three Rust packages:

- `native/router-core` — config storage, matching, Chrome profile discovery, safe process launching, host registration, and native-message framing
- `native/native-host` — one-shot Chrome native-messaging process
- `native/tray-app` — cross-platform system tray app that registers the bundled helper

The extension caches the shared rule snapshot in `chrome.storage.local` for synchronous matching and installs dynamic main-frame routing rules. The native host reloads the shared configuration before every launch and validates the requested destination against discovered Chrome profiles.

## Development commands

```bash
bun run build:extension  # build dist/extension
bun run build:native     # build Rust native artifacts for the current OS
bun run test:extension   # run TypeScript tests
bun run test:rust        # run Rust workspace tests
```

## Limitations

- Links from Mail, Slack, Notion, and other non-browser apps are not intercepted in v0.2.
- Each participating source profile must have the extension installed and be automatically identifiable.
- Cross-profile openings may focus the destination even when the gesture requested a background tab.
- Address-bar routing may briefly display the extension handoff page.
- Linux tray support requires the system GTK/AppIndicator libraries used by `tray-icon`.
- Windows and Linux packaging/installers are source-ready but must be built and validated on those operating systems.
