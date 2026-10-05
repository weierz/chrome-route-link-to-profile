# Allow access to browser data

Profile Link Router reads each browser's list of profiles so it can open a link in the right one. On macOS, that list lives in another app's data folder, which macOS protects until you allow access once.

## When you need this

- The extension's Rules page shows **Allow access to browser data**.
- The menu bar menu shows **Needs access to Google Chrome data**.

## Steps on macOS

1. Go to  → **System Settings** → **Privacy & Security** → **Files & Folders**.
   Shortcuts: click **Open Privacy & Security** on the Rules page, or choose **Allow Access to Google Chrome Data…** from the menu bar icon.
2. Expand **Profile Link Router**.
3. Turn on the browser named in the message, for example **Google Chrome**.
4. Go back to the Rules page and click **Try again**. The menu bar status updates within 15 seconds.

Turn on only the browsers you route links to:

| Browser | Switch to turn on |
|---|---|
| Google Chrome | Google Chrome |
| Microsoft Edge (coming) | Microsoft Edge |
| Brave (coming) | Brave Browser |
| Firefox (coming) | Firefox |

## If Profile Link Router isn't in the list

macOS adds the app the first time it tries to read browser data. Open the extension's Rules page once, or quit and reopen Profile Link Router, then check the list again.

## Why the permission is needed again

macOS ties the permission to the app's identity. Renaming the app, or installing a copy signed by a different developer certificate, counts as a new app, so the switch must be turned on again. Reinstalling the same app from the same developer keeps it.

## Windows and Linux

These systems have no per-app permission for browser data. If the Rules page reports that access was denied, check that your user account can read the browser's profile folder.
