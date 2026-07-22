# Profile Traffic Control

Profile Traffic Control routes web links to the local Google Chrome profile where they belong. It has two parts:

- A macOS menu-bar app that owns the rules and handles links from Mail, Slack, Notion, Terminal, and other desktop apps.
- A Manifest V3 Chrome extension that catches matched links clicked inside Chrome and forwards them to the app.

The extension does not require Profile Traffic Control to be the default browser. Making the app the HTTP/HTTPS handler is optional and is needed only for automatic routing from apps outside Chrome.

Everything stays on the Mac. The project has no analytics, account system, or network service.

## Current MVP

- macOS 13 or newer
- Stable Google Chrome 120 or newer
- Ordered `contains` and `equals` rules
- Real Chrome-profile discovery from local Chrome metadata
- Local JSON configuration with atomic writes
- Fail-open routing: if the app, helper, profile, or rule is unavailable, the link remains usable in the current profile
- Extension ID: `mfkmhfnhilbgkpjjahamepgciodlagin`

## Build

The local toolchain requires Bun and Swift Package Manager.

```bash
bun run build
```

This creates:

- `dist/Profile Traffic Control.app` — ad-hoc signed, not notarized
- `dist/extension` — unpacked Manifest V3 extension

Run the test suites independently with:

```bash
bun test extension/tests
bash scripts/test-swift.sh
```

## Install the macOS app

1. Build the project.
2. Move `dist/Profile Traffic Control.app` into `/Applications` before opening it. The native-host registration records the app's absolute location.
3. Open the app. It appears in the menu bar and installs its Chrome native-messaging manifest for the current macOS user.
4. Optionally click **Route Links from Other Apps** if links arriving from Mail, Slack, Notion, and other desktop apps should be routed automatically. macOS will treat Profile Traffic Control as the default HTTP/HTTPS handler; Chrome remains the browser that ultimately opens each link.
5. Add routes, order them from most specific to least specific, and click **Save Changes**.

The app writes only these user files:

- `~/Library/Application Support/Profile Traffic Control/config.json`
- `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/dev.profiletrafficcontrol.nativehost.json`

The rule editor shows Chrome's friendly profile name together with the actual directory identifier used for launching it.

## Install the Chrome extension

Repeat these steps in every Chrome profile that participates in routing:

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the absolute `dist/extension` directory.
4. Pin Profile Traffic Control and open its popup.
5. Select which local Chrome profile this extension instance belongs to.

The manifest contains a stable public key, so loading the same build in different Chrome profiles produces the same extension ID expected by the native host.

Chrome displays a broad website-access warning because automatic link routing requires a content script on HTTP and HTTPS pages. The content script reads only clicked anchor URLs; it does not inspect or transmit page content.

## Behavior

- Rules are evaluated top to bottom; the first enabled match wins.
- Handling an incoming web link is silent; the rules window opens only from the menu-bar command or the extension popup.
- `Contains` performs a case-insensitive literal comparison against the full URL.
- `Equals` normalizes and compares a complete HTTP(S) URL.
- A link already targeting the current Chrome profile opens normally without leaving Chrome.
- Unmatched external links open through Chrome's normal profile selection.
- Normal, Command/Control, middle, Shift, and `_blank` clicks are preserved as closely as Chrome allows across profiles.
- Option-clicks, downloads, named-frame links, non-HTTP links, and same-document fragments are never intercepted.
- Other Chrome profiles receive rule changes within one minute; opening the popup and clicking **Refresh** syncs immediately.

## Architecture

The Swift `RouterCore` module contains the configuration schema, matcher, profile discovery, Chrome launcher, and length-prefixed native-messaging protocol. The app and bundled helper both use this module.

The extension keeps a local rule snapshot so it can decide synchronously whether a click needs interception. Before launching anything, the native helper evaluates the current configuration again. A stale or conflicting snapshot is rejected and the service worker opens the link normally as a fallback.

Swift and TypeScript run against the same fixture file at `fixtures/matching.json` to keep matching behavior aligned.

## Development commands

```bash
bun run icons             # regenerate real 16/48/128 PNG extension icons
bun run build:extension   # rebuild dist/extension
bun run build:mac         # rebuild the ad-hoc signed .app bundle
bun run test              # run TypeScript and Swift harnesses
```

## MVP limitations

- Google Chrome stable only; Chrome Beta, Canary, Chromium, and other browsers are not discovered.
- No Windows, cloud sync, incognito-specific behavior, Chrome Web Store package, notarized installer, Alfred integration, or Shortcuts integration.
- Cross-profile openings are controlled by Chrome and may focus the destination profile even when the source gesture requested a background tab.
- The app must remain at the location where it registered the native host. Reopen it after moving it to update that registration.

To uninstall, first select another default browser in macOS if you enabled routing from other apps, remove the extension from each Chrome profile, then delete the app. The local configuration and native-host manifest can be removed separately if they are no longer wanted.
