# Native app contract

Every native version of Profile Link Router (today the Swift app for macOS; later Windows and Linux) must keep these interfaces identical, so the Chrome extension and people's existing rules keep working. Changing one is a coordinated change to the extension and every native app.

## Native messaging host

- Name `com.weierz.profilelinkrouter`, allowed origin `chrome-extension://mfkmhfnhilbgkpjjahamepgciodlagin/`, type `stdio`.
- One request per process: a 4-byte little-endian length, then that many bytes of UTF-8 JSON, at most 1 MiB. The reply uses the same framing.
- Request: `{ "operation": string, ...fields }`. Reply: `{ "ok": boolean, "error"?: string, "errorCode"?: string, ...results }`. Absent results are omitted, not `null`.

| Operation | Request fields | Reply fields |
|---|---|---|
| `health` | — | `appVersion` (the app's short version) |
| `listProfiles` | — | `profiles: [{ directory, displayName }]`, Default first, then by name |
| `getRuleSnapshot` | — | `snapshot` |
| `identifyProfile` | `profileAccountId?`, `profileAccountEmail?` | `profileDirectory?` (only when exactly one profile matches) |
| `setProfileRouting` | `profileDirectory`, `enabled`, `onlyIfUnset?` | `snapshot` |
| `saveConfig` | `config` | `snapshot` |
| `routeUrl` | `url`, `sourceProfileDirectory`, `targetProfileDirectory` | `routed`, `reason`, `targetProfileDirectory?` |
| `openPrivacySettings` | — | — |

- Unknown operations reply `ok: false` with `Unsupported native operation: <name>`.
- `errorCode: "browserAccessDenied"` means an OS privacy control blocked reading browser data; `error` then explains how to allow it.
- `routeUrl` reasons: `profilePaused`, `noMatch`, `staleSnapshot`, `sameProfile`, `matched`.

## Configuration file

`config.json` in the app's data folder (`~/Library/Application Support/Profile Link Router` on macOS), written atomically with owner-only permissions under an exclusive lock on `config.lock`:

```json
{
  "schemaVersion": 1,
  "revision": 1789881410290,
  "enabled": true,
  "rules": [{ "id": "<uuid>", "name": "", "enabled": true, "matchType": "contains", "pattern": "example.com", "targetProfileDirectory": "Profile 1" }],
  "profileRouting": { "Default": false },
  "defaultAction": "chrome-normal"
}
```

- `revision` becomes `max(previous + 1, now in milliseconds)` on every write. Rule IDs are kept exactly as written.
- A rule may have a `targetURL` (an HTTP or HTTPS URL): matching URLs are converted to it, then opened in `targetProfileDirectory`. Older rules may have `targetProfileDirectory` `""`: the converted URL stays in the profile it was opened in, and such a rule needs a `targetURL`. The Rules page no longer offers this and asks for a profile. Rules without a conversion omit `targetURL`.
- `profileRouting` changes only through `setProfileRouting`; `saveConfig` keeps the stored value.
- With known profiles, a saved rule may keep a missing destination it already had, but new or changed destinations must exist.
- Duplicate conditions (same match type and normalized pattern) keep one rule, preferring an enabled one, at the winner's position.

A snapshot is the same object without `defaultAction`.

## Matching

`fixtures/matching.json` is the shared test: every implementation must return the expected rule for each case.

- Only `http` and `https` URLs match. URLs compare in browser form: lowercase scheme and host, default port removed, `/` for an empty path.
- `contains`: the lowercased URL contains the lowercased, trimmed pattern.
- `regex`: the pattern, as a case-insensitive regular expression, matches anywhere in the URL. Invalid patterns match nothing. Keep to syntax that JavaScript, ICU and RE2 share (no lookaround or backreferences).
- `startsWith`: the lowercased URL starts with the lowercased, trimmed pattern; a pattern without `://` is compared from the host, after `scheme://`. `equals`: the normalized pattern equals the normalized URL.
- The first enabled matching rule wins; nothing matches while `enabled` is false. Rules whose destination profile no longer exists are skipped.
- A matching rule without a profile replaces the URL, which is then matched again, so a profile rule can route the converted URL. Rules whose conversion leads back to themselves, directly or through other rules, are ignored by the extension and refused by the Rules page, and links from other apps follow at most five such conversions.
- `routeUrl` receives the original URL; the native app opens the matching rule's conversion.

## Updates

Release archives are signed with the Ed25519 key whose public half is in `resources/update.json`. The macOS app reads a Sparkle appcast; other platforms should verify the same signature before installing.
