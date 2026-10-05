// Creates the Ed25519 key pair that signs update archives. The private key stays
// outside the repository; the public key is compiled into the app.
import { generateKeyPairSync } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const signingKeyPath = process.env.PLR_UPDATE_SIGNING_KEY
  ?? join(homedir(), ".config", "profile-link-router", "update-signing-key.pem");
const configPath = resolve(import.meta.dir, "..", "resources", "update.json");

if (import.meta.main) {
  if (existsSync(signingKeyPath)) {
    throw new Error(`A signing key already exists at ${signingKeyPath}. Replacing it would stop installed apps from accepting updates.`);
  }
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  await mkdir(dirname(signingKeyPath), { recursive: true });
  await writeFile(signingKeyPath, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
  await chmod(signingKeyPath, 0o600);
  // An SPKI-encoded Ed25519 key ends with the 32-byte raw public key.
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  await writeFile(configPath, `${JSON.stringify({ ...config, publicKey: raw }, null, 2)}\n`);
  console.log(`Private signing key: ${signingKeyPath} (back it up; never commit it)`);
  console.log(`Public key written to resources/update.json: ${raw}`);
}
