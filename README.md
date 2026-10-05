# Profile Link Router

Profile Link Router routes links to the local Google Chrome profile where they belong. Version 0.2.2 uses a cross-platform Rust native layer and a Manifest V3 Chrome extension:

- The Chrome extension owns rule editing, profile binding, address-bar interception, and click interception.
- The Rust native host validates routes and launches the selected Chrome profile.
- The optional Rust tray/menu-bar app installs the native host manifest, routes links from other
  macOS apps when selected as the default browser, and provides setup diagnostics.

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

Cargo cannot hard-link build scripts inside some synced folders such as Dropbox. If the build fails with `Operation not permitted` under `target/`, set `CARGO_TARGET_DIR` to a directory outside the synced folder; packaging uses it too.

On macOS this creates:

- `dist/Profile Link Router.app` — Rust menu-bar app containing the native host
- `dist/extension` — unpacked Manifest V3 extension

Run all tests with:

```bash
bun run test
```

## macOS signing and profile-data permission

Packaging uses `PLR_CODESIGN_IDENTITY` when set, otherwise reuses the certificate recorded in `.build/macos-signing-identity`. On the first signed build it selects a unique Developer ID Application or Apple Development identity from the local keychain. Ambiguous identities require an explicit choice. The selected certificate is pinned for later builds; changing it is an identity migration and may require renewed macOS permission.

Without a certificate, packaging warns and falls back to ad-hoc signing for local development. Ad-hoc signatures change identity between builds and can invalidate saved privacy permissions. The native helper is signed separately with a fixed identifier before the app is signed and verified. Apple Development signing here is for local use, not a notarized distribution release.

macOS asks you once to let Profile Link Router read each browser's profile list: go to  → System Settings → Privacy & Security → Files & Folders → Profile Link Router, then turn on Google Chrome. The Rules page and the menu bar both link straight to that pane. See [Allow access to browser data](docs/permissions.md) for screenshots and details. Direct helper execution from a terminal does not prove Chrome-launched access because macOS attributes access to the responsible app.

## Install the native app

1. Move `dist/Profile Link Router.app` into `/Applications`.
2. Open it once. The menu-bar app registers the bundled Rust native host and prepares the bundled extension in `~/Library/Application Support/Profile Link Router/extension`.
3. The app may then remain open in the menu bar or be quit. Routing continues because Chrome starts the helper on demand.
4. To route links from Mail, Slack, Notion, and other apps, choose **Profile Link Router**
   as the default web browser in macOS System Settings.

## Menu bar

The menu bar icon follows the system's light and dark appearance. Its menu shows whether routing is ready and offers:

- **Open Rules…** (⌘,) — the extension's Rules page in Chrome.
- **Allow Access to Google Chrome Data…** — shown only while macOS blocks access; explains the steps and opens Privacy & Security.
- **Set Up Chrome Extension…** — guides loading the extension in each profile.
- **Check for Updates…** — see [Updates](docs/updates.md).
- **Hide Menu Bar Icon…** — routing keeps working. Open Profile Link Router from Applications to show the icon again.
- **Troubleshooting** — repair the browser connection, show the extension folder, or open Privacy & Security.
- **About Profile Link Router** and **Quit Profile Link Router** (⌘Q).

The app writes only:

- `~/Library/Application Support/Profile Link Router/config.json`
- `~/Library/Application Support/Profile Link Router/extension/` (managed extension files)
- `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.weierz.profilelinkrouter.json`

Windows registers the manifest under the current user's Chrome `NativeMessagingHosts` registry key. Linux installs the manifest under the current user's Google Chrome configuration directory.

## Upgrading from Profile Traffic Control

The app was renamed, which also changed its bundle identifier, native host name (`com.weierz.profilelinkrouter`), and folders. To upgrade:

1. Install `Profile Link Router.app` and open it once. It imports your rules and profile switches from the old `Profile Traffic Control/config.json` (the old file is left untouched) and removes the old native host registration.
2. In every participating profile, remove the old unpacked extension, then **Load unpacked** from `~/Library/Application Support/Profile Link Router/extension`. The extension ID does not change.
3. macOS treats the renamed app as a new app: [grant it Chrome data access again](docs/permissions.md), and select it as the default browser again if you used that.
4. Delete `Profile Traffic Control.app`.

## Install the extension

Repeat in every Chrome profile that participates in routing:

1. Choose **Set Up Chrome Extension…** from the app menu. It prepares the current bundled files, opens their folder, and opens Chrome’s extension settings.
2. In each participating Chrome profile, open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select `~/Library/Application Support/Profile Link Router/extension`. For development, `dist/extension` remains available.
4. Pin Profile Link Router. Clicking its icon opens the Rules page directly.
5. The extension identifies the current profile automatically. No manual profile selection is needed. If several profiles are signed out or share the same account, Chrome cannot uniquely identify them; routing pauses until a unique identity is available.

**Troubleshooting → Repair Browser Connection** only repairs the native helper registration; it does not install the extension in Chrome.

When the app updates itself, each participating profile reloads the extension automatically within a minute. After installing a build by hand, reopen the app; the extension reloads on its own when the app's version is newer. Refresh existing web pages to update their content scripts. App packaging always rebuilds and bundles the extension, including when using `build:native`.

The extension ID is stabilized as `mfkmhfnhilbgkpjjahamepgciodlagin`, matching the native host manifest.

## Edit rules

Click the extension icon to open the options page directly, with two tabs:

- **Rules**: shared routing rules, the **All rules** master switch, destinations, and per-rule switches.
- **Profiles**: one routing switch per Chrome profile. **This profile** marks the current one.

Profile switches control routing **from** that profile, not whether it can receive links. Preferences are stored in the native layer's local JSON file, so any participating profile can manage them. Existing local pauses migrate without overriding a preference already saved centrally. Links from other apps still follow the shared rules.

The master switch takes precedence: when it is off, all profile switches show off and are disabled; turning it back on restores their saved preferences. Changes save automatically. Other profiles refresh within one minute; opening the options page syncs immediately. Native routing also checks the latest source-profile preference before launching a link.

## Behavior

- Rules are evaluated top to bottom; the first enabled match wins.
- Rules targeting a removed profile remain visible as **Profile unavailable** and are skipped while the destination is missing. Other rules can still be edited and saved. Reassigning the destination restores the rule’s saved enabled state.
- Address-bar entries, bookmarks, and matching top-level navigations can route across profiles.
- On macOS, links from other apps follow the same rules when Profile Link Router is the
  selected default browser. Unmatched links open normally in Chrome.
- Local files handed to Profile Link Router by macOS open normally in Chrome and do not
  participate in profile routing rules.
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

- External-app routing currently requires macOS and Profile Link Router as the default browser.
- Each participating source profile must have the extension installed and be automatically identifiable.
- Cross-profile openings may focus the destination even when the gesture requested a background tab.
- Address-bar routing may briefly display the extension handoff page.
- Linux tray support requires the system GTK/AppIndicator libraries used by `tray-icon`.
- Windows and Linux packaging/installers are source-ready but must be built and validated on those operating systems.
