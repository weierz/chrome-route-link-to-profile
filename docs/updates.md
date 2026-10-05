# Updates

## How the app updates

- Once a day, Profile Link Router downloads a small manifest (`latest.json`) from the address in `resources/update.json`. **Check for Updates…** in the menu bar checks immediately.
- When a newer version exists, the app asks first: **Install and Relaunch**, **Later**, or **Skip This Version**. The menu keeps an **Install Update…** item until you install it.
- Every update archive must carry an Ed25519 signature from the release key. The public key is compiled into the app, so a changed manifest or download server cannot install anything you did not sign.
- After installing, the app relaunches and deploys the new extension files. Each participating Chrome profile reloads the extension by itself within a minute.
- Windows and Linux builds are portable. For now, installing an update opens the download in the browser.

## One-time setup

1. The release key was created with `bun run update-key`. The private key is at `~/.config/profile-link-router/update-signing-key.pem`. **Back it up and never commit it.** Without it, installed copies cannot accept new updates.
2. Choose an HTTPS folder that will host releases, and set `manifestUrl` in `resources/update.json` to `<folder>/latest.json`. Builds with an empty `manifestUrl` say updates aren't set up.

## Publish a release

1. Raise the version in `Cargo.toml`, `extension/manifest.json`, and `resources/Info.plist` (`CFBundleShortVersionString`, and increase `CFBundleVersion`). The release script refuses mismatched versions, because the extension decides to reload by comparing them.
2. Build and sign:

   ```bash
   PLR_RELEASE_BASE_URL=https://example.com/profile-link-router PLR_RELEASE_NOTES="What changed." bun run release
   ```

3. Upload `dist/release/latest.json` and the `.zip` next to it to that folder. Upload the zip first, so the manifest never points to a missing file.

## Sharing with other people before notarization

Without a Developer ID certificate and Apple notarization, macOS blocks the first launch of a downloaded copy. Each person allows it once:

1. Open **Profile Link Router** from Applications and close the warning.
2. Go to  → **System Settings** → **Privacy & Security**, scroll to **Security**, and click **Open Anyway** next to the Profile Link Router message. Confirm with your password.

Updates installed by the app itself do not repeat this step. With a Developer ID certificate, set `PLR_CODESIGN_IDENTITY` to it before building; notarization can be added to the release script then.
