# Profile Link Router

Profile Link Router routes links to the local Google Chrome profile where they belong. Version 0.2.2 is a native Swift app for macOS plus a Manifest V3 Chrome extension:

- The Chrome extension owns rule editing, profile binding, address-bar interception, and click interception.
- The Swift native host validates routes and launches the selected Chrome profile.
- The menu bar app installs the native host manifest, routes links from other apps when selected as the default browser, guides setup and permissions, and updates itself with Sparkle.

The menu bar app does not need to remain running. Chrome launches the native host only when a route needs another profile. Everything stays local; there is no account system, analytics, or network service.

## Platforms

macOS 13 or newer with Google Chrome. Windows and Linux versions are planned as separate native apps; [the contract](docs/contract.md) lists what they must match so the extension and your rules work unchanged.

## Build

The local toolchain requires Bun and Swift 6 (Xcode or the Command Line Tools).

```bash
bun install
bun run build
```

Swift's build cache lives in `~/Library/Caches/ProfileLinkRouter`, outside the repository (override with `PLR_BUILD_DIR`). The app is signed there too, because synced folders such as Dropbox add Finder metadata that code signing rejects; the build then copies it to `dist/`. Avoid plain `swift build` in the repository, which would put its cache in `.build/`.

This creates:

- `dist/Profile Link Router.app` — the menu bar app, with the native host, the MCP server, and Sparkle inside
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
2. Open it once. The menu bar app registers the bundled native host and prepares the bundled extension in `~/Library/Application Support/Profile Link Router/extension`.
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

Click the extension icon to open the options page directly:

- The top bar holds the **Routing** master switch.
- The rules table lists shared rules in matching order, each with its match type, URL pattern, destination profile, and switch. Drag a rule's handle, or focus its number and press the arrow keys, to reorder. **Add rule** adds a row at the bottom; deleted rules can be undone. A rule is dimmed when no profile that routes links can send links to it.
- The **Profiles** table above the rules lists every Chrome profile with its display and routing switch. **This profile** marks the current one.

Profile switches control routing **from** that profile, not whether it can receive links. Preferences are stored in the native layer's local JSON file, so any participating profile can manage them. Existing local pauses migrate without overriding a preference already saved centrally. Links from other apps still follow the shared rules.

With more than one display connected, **Opens links on** in the Profiles table picks the display each profile's routed links open on, for example the Mac's built-in screen for Personal. The routed tab joins that profile's window on the display, or opens a new window there; tabs you open yourself never move. Rules that open in that profile show the display beside it. If the display isn't connected, links open wherever Chrome puts them.

The master switch takes precedence: when it is off, all profile switches show off and are disabled; turning it back on restores their saved preferences. Changes save automatically. Other profiles refresh within one minute; opening the options page syncs immediately. Native routing also checks the latest source-profile preference before launching a link.

## Use with AI agents (MCP)

The app includes a [Model Context Protocol](https://modelcontextprotocol.io) server, so an agent such as Claude can read and edit your rules and open links in a profile. It runs over stdio and only touches the same local files as the app.

| Tool | Does |
|---|---|
| `list_profiles` | Lists Chrome profiles |
| `get_rules` | Returns the rules in matching order, the master switch, profile switches, and the revision |
| `test_url` | Shows which rule a URL matches and where it would open, without opening it |
| `open_url` | Opens a URL in a given profile, or routes it like a link from another app |
| `add_rule`, `update_rule`, `delete_rule`, `move_rule` | Edit rules; new rules go first |
| `set_routing`, `set_profile_routing` | Turn routing on or off, globally or from one profile |
| `set_profile_display` | Choose the display a profile's routed links open on |

Each edit applies to the latest saved rules, so it never overwrites a change made on the Rules page. Pass the `revision` from `get_rules` as `expectedRevision` to have an edit refused if the rules changed after the agent read them. Edits are checked like the Rules page: profiles must exist, conditions can't repeat, and conversions can't loop. Open Rules pages pick up the changes within a minute.

Register it with Claude Code:

```bash
claude mcp add --scope user profile-link-router -- "/Applications/Profile Link Router.app/Contents/Helpers/ProfileLinkRouterMCP"
```

For Claude Desktop, open Settings → Developer → Edit Config and add it to `claude_desktop_config.json`, then restart Claude:

```json
{
  "mcpServers": {
    "profile-link-router": {
      "command": "/Applications/Profile Link Router.app/Contents/Helpers/ProfileLinkRouterMCP"
    }
  }
}
```

macOS checks Chrome data access for the app that starts the server, not for Profile Link Router. If a tool reports that macOS is blocking access, go to  → System Settings → Privacy & Security → Files & Folders, expand that app (for example Claude, or the terminal that runs Claude Code), turn on Google Chrome, and restart it. `get_rules` and `set_routing` work without it; the other tools need it.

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

The Swift package (`Package.swift`) has four targets:

- `Sources/RouterCore` — config storage, matching, Chrome profile discovery, safe process launching, host registration, extension deployment, native-message framing, and the MCP server
- `Sources/ProfileLinkRouterNativeHost` — one-shot Chrome native-messaging process
- `Sources/ProfileLinkRouterMCP` — the stdio MCP server for AI agents
- `Sources/ProfileLinkRouter` — the AppKit menu bar app, with Sparkle for updates

The extension caches the shared rule snapshot in `chrome.storage.local` for synchronous matching and installs dynamic main-frame routing rules. The native host reloads the shared configuration before every launch and validates the requested destination against discovered Chrome profiles.

## Development commands

```bash
bun run build:extension  # build dist/extension
bun run build            # build and sign dist/Profile Link Router.app
bun run icons            # render every icon from scripts/render-icons.ts
bun run test:extension   # run TypeScript tests
bun run test:swift       # run Swift tests
```

## Limitations

- External-app routing requires Profile Link Router as the default browser.
- Each participating source profile must have the extension installed and be automatically identifiable.
- Cross-profile openings may focus the destination even when the gesture requested a background tab.
- Address-bar routing may briefly display the extension handoff page.
- macOS only for now.
