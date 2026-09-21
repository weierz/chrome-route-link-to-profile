# Profile Traffic Control landing page

A standalone, responsive marketing page with an interactive routing demonstration, setup instructions, and FAQ. It does not access or modify the installed extension, routing rules, or Chrome profiles.

From the project root, preview with:

```sh
bun landing/serve.ts
```

Open http://127.0.0.1:4173. Set `PORT` to change the port. The preview server exposes only the four public page assets.

No dependencies or build step are required. To host the page, publish `index.html`, `styles.css`, `script.js`, and `icon.png` together. Do not publish the preview server or this README. The icon is copied from the extension's existing 128px asset.

The main call to action leads to actual local setup instructions. Replace it with a public download only when a verified distribution is available. The diagram uses example rules and never opens links or changes real profiles.
