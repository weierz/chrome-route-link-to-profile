# Updates

## How the app updates

- Profile Link Router uses [Sparkle](https://sparkle-project.org), the standard macOS updater. Once a day it reads the appcast at `feedUrl` in `resources/update.json`; **Check for Updates…** in the menu bar checks immediately.
- When a newer version exists, Sparkle asks first and offers **Install Update**, **Remind Me Later**, or **Skip This Version**. It then installs and relaunches the app.
- Every archive must carry an EdDSA (Ed25519) signature from the release key. The public key is built into the app's `Info.plist`, so a changed appcast or download server cannot install anything you did not sign.
- After the app relaunches, it deploys the new extension files, and each participating Chrome profile reloads the extension by itself within a minute.

## One-time setup

1. The release key was created with `bun run update-key`. The private key is at `~/.config/profile-link-router/update-signing-key.pem`. **Back it up and never commit it.** Without it, installed copies cannot accept new updates.
2. Choose an HTTPS folder that will host releases, and set `feedUrl` in `resources/update.json` to `<folder>/appcast.xml`. Builds without a `feedUrl` say updates aren't set up.

## Publish a release

1. Raise `CFBundleShortVersionString` and `CFBundleVersion` in `resources/Info.plist`, and `version` in `extension/manifest.json` to match. Sparkle compares `CFBundleVersion`, so it must always increase; the extension reloads itself by comparing the short versions.
2. Build and sign:

   ```bash
   PLR_RELEASE_BASE_URL=https://example.com/profile-link-router PLR_RELEASE_NOTES="What changed." bun run release
   ```

3. Upload the `.zip` from `dist/release/`, then `appcast.xml`, to that folder, so the appcast never points to a missing file.

## Sharing with other people before notarization

Without a Developer ID certificate and Apple notarization, macOS blocks the first launch of a downloaded copy. Each person allows it once:

1. Open **Profile Link Router** from Applications and close the warning.
2. Go to  → **System Settings** → **Privacy & Security**, scroll to **Security**, and click **Open Anyway** next to the Profile Link Router message. Confirm with your password.

Updates installed by Sparkle do not repeat this step. With a Developer ID certificate, set `PLR_CODESIGN_IDENTITY` to it before building; notarization and the hardened runtime can be added to the packaging script then.
