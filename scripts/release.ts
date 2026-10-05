// Packages a signed update for this Mac's architecture: the app archive plus the
// latest.json manifest that announces it. Upload both to PLR_RELEASE_BASE_URL.
import { createPrivateKey, sign } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { signingKeyPath } from "./update-key";

const root = resolve(import.meta.dir, "..");
const baseUrl = process.env.PLR_RELEASE_BASE_URL?.replace(/\/+$/, "");
if (process.platform !== "darwin") throw new Error("Release packaging currently runs on macOS.");
if (!baseUrl?.startsWith("https://")) throw new Error("Set PLR_RELEASE_BASE_URL to the HTTPS folder that will host the release files.");

async function run(command: string[]): Promise<string> {
  const child = Bun.spawn(command, { cwd: root, stdout: "pipe", stderr: "inherit" });
  const output = await new Response(child.stdout).text();
  if (await child.exited !== 0) throw new Error(`${command.join(" ")} failed`);
  return output.trim();
}

const cargoVersion = (await readFile(join(root, "Cargo.toml"), "utf8")).match(/^version = "([^"]+)"/m)?.[1];
const extensionVersion = JSON.parse(await readFile(join(root, "extension", "manifest.json"), "utf8")).version;
const plistVersion = await run(["/usr/bin/plutil", "-extract", "CFBundleShortVersionString", "raw", "-o", "-", "resources/Info.plist"]);
if (!cargoVersion || cargoVersion !== extensionVersion || cargoVersion !== plistVersion) {
  throw new Error(`Versions differ: Cargo ${cargoVersion}, extension ${extensionVersion}, Info.plist ${plistVersion}. The extension reloads itself by comparing them.`);
}

await run(["bun", "run", "build"]);
const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
const output = join(root, "dist", "release");
const archiveName = `Profile-Link-Router-${cargoVersion}-macos-${arch}.zip`;
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await run(["/usr/bin/ditto", "-c", "-k", "--keepParent", "dist/Profile Link Router.app", join(output, archiveName)]);

const archive = await readFile(join(output, archiveName));
const signature = sign(null, archive, createPrivateKey(await readFile(signingKeyPath))).toString("base64");
const manifest = {
  version: cargoVersion,
  notes: process.env.PLR_RELEASE_NOTES ?? "",
  pubDate: new Date().toISOString(),
  platforms: { [`macos-${arch}`]: { url: `${baseUrl}/${archiveName}`, signature } },
};
await writeFile(join(output, "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Upload dist/release/${archiveName} and dist/release/latest.json to ${baseUrl}/`);
