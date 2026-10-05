// Packages a signed update: the app archive and the Sparkle appcast that announces it.
// Upload both to PLR_RELEASE_BASE_URL; set feedUrl in resources/update.json to its appcast.xml.
import { createPrivateKey, sign } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { signingKeyPath } from "./update-key";

const root = resolve(import.meta.dir, "..");
const baseUrl = process.env.PLR_RELEASE_BASE_URL?.replace(/\/+$/, "");
if (!baseUrl?.startsWith("https://")) throw new Error("Set PLR_RELEASE_BASE_URL to the HTTPS folder that will host the release files.");

async function run(command: string[]): Promise<string> {
  const child = Bun.spawn(command, { cwd: root, stdout: "pipe", stderr: "inherit" });
  const output = await new Response(child.stdout).text();
  if (await child.exited !== 0) throw new Error(`${command.join(" ")} failed`);
  return output.trim();
}

const plist = (key: string) => run(["/usr/bin/plutil", "-extract", key, "raw", "-o", "-", "resources/Info.plist"]);
const version = await plist("CFBundleShortVersionString");
const build = await plist("CFBundleVersion");
const minimumSystem = await plist("LSMinimumSystemVersion");
const extensionVersion = JSON.parse(await readFile(join(root, "extension", "manifest.json"), "utf8")).version;
if (extensionVersion !== version) {
  throw new Error(`The extension is ${extensionVersion} but the app is ${version}. The extension reloads itself by comparing them.`);
}

await run(["bash", "scripts/package-macos.sh"]);
const signedApp = join(process.env.PLR_BUILD_DIR?.replace(/\/build$/, "") ?? join(homedir(), "Library/Caches/ProfileLinkRouter"), "app", "Profile Link Router.app");
const output = join(root, "dist", "release");
const archiveName = `Profile-Link-Router-${version}.zip`;
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await run(["/usr/bin/ditto", "-c", "-k", "--sequesterRsrc", "--keepParent", signedApp, join(output, archiveName)]);

const archive = await readFile(join(output, archiveName));
// Sparkle's EdDSA signature is a plain Ed25519 signature of the archive.
const signature = sign(null, archive, createPrivateKey(await readFile(signingKeyPath))).toString("base64");
const notes = (process.env.PLR_RELEASE_NOTES ?? "").replaceAll("]]>", "]]&gt;");
const appcast = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">
  <channel>
    <title>Profile Link Router</title>
    <item>
      <title>Version ${version}</title>
      <pubDate>${new Date().toUTCString()}</pubDate>
      <sparkle:version>${build}</sparkle:version>
      <sparkle:shortVersionString>${version}</sparkle:shortVersionString>
      <sparkle:minimumSystemVersion>${minimumSystem}</sparkle:minimumSystemVersion>
      <description><![CDATA[${notes}]]></description>
      <enclosure url="${baseUrl}/${archiveName}" length="${(await stat(join(output, archiveName))).size}" type="application/octet-stream" sparkle:edSignature="${signature}"/>
    </item>
  </channel>
</rss>
`;
await writeFile(join(output, "appcast.xml"), appcast);
console.log(`Upload dist/release/${archiveName}, then dist/release/appcast.xml, to ${baseUrl}/`);
