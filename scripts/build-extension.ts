import { copyFile, mkdir, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const output = join(root, "dist", "extension");

if (basename(output) !== "extension" || basename(dirname(output)) !== "dist") {
  throw new Error(`Refusing to clean unexpected output path: ${output}`);
}

await rm(output, { recursive: true, force: true });
await mkdir(join(output, "icons"), { recursive: true });

async function bundle(entry: string, format: "esm" | "iife"): Promise<void> {
  const result = await Bun.build({
    entrypoints: [join(root, "extension", "src", entry)],
    outdir: output,
    target: "browser",
    format,
    minify: false,
    sourcemap: "none",
    naming: "[name].js",
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error(`Failed to bundle ${entry}`);
  }
}

await Promise.all([
  bundle("background.ts", "esm"),
  bundle("content.ts", "iife"),
  bundle("popup.ts", "iife"),
  bundle("options.ts", "iife"),
  bundle("route.ts", "iife"),
]);

await Promise.all([
  copyFile(join(root, "extension", "manifest.json"), join(output, "manifest.json")),
  copyFile(join(root, "extension", "popup.html"), join(output, "popup.html")),
  copyFile(join(root, "extension", "popup.css"), join(output, "popup.css")),
  copyFile(join(root, "extension", "options.html"), join(output, "options.html")),
  copyFile(join(root, "extension", "options.css"), join(output, "options.css")),
  copyFile(join(root, "extension", "route.html"), join(output, "route.html")),
  copyFile(join(root, "extension", "route.css"), join(output, "route.css")),
  ...[16, 48, 128].map((size) =>
    copyFile(
      join(root, "extension", "icons", `icon-${size}.png`),
      join(output, "icons", `icon-${size}.png`),
    ),
  ),
]);

console.log(`Built extension at ${output}`);
