import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..", "..");
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "steam-cat-update-manifests-"));
  tempDirs.push(dir);
  return dir;
}

function runScript(args: string[], env: Record<string, string>) {
  return spawnSync(process.execPath, [join(ROOT, "scripts/sign-update-manifest.mjs"), ...args], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
}

describe("update manifest release CLI", () => {
  it("signs latest*.yml with the environment Ed25519 key and verifies fail-closed", () => {
    const dir = tempDir();
    const manifestPath = join(dir, "latest-linux.yml");
    writeFileSync(
      manifestPath,
      [
        "version: 1.2.3",
        "files:",
        "  - url: steam-cat-1.2.3-linux-x64-unsigned.AppImage",
        "    sha512: abc123",
        "    size: 42",
        "    blockMapSize: 12",
        "path: steam-cat-1.2.3-linux-x64-unsigned.AppImage",
        "sha512: abc123",
        "releaseDate: '2026-12-16T00:00:00.000Z'",
        "",
      ].join("\n"),
    );
    const keys = generateKeyPairSync("ed25519", {
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    const env = {
      ELECTRON_BUILDER_UPDATE_SIGN_KEY: Buffer.from(keys.privateKey, "utf8").toString("base64"),
    };

    const unsignedVerify = runScript(["--verify", manifestPath], env);
    expect(unsignedVerify.status).not.toBe(0);
    expect(unsignedVerify.stderr).toContain("verification failed");

    const sign = runScript([manifestPath], env);
    expect(sign.status).toBe(0);
    expect(sign.stdout).toContain("signed");
    const signed = readFileSync(manifestPath, "utf8");
    expect(signed).toContain("signature:");
    expect(signed).toContain("signatures:");

    const verify = runScript(["--verify", manifestPath], env);
    expect(verify.status).toBe(0);
    expect(verify.stdout).toContain("verified");

    const publicKeyPath = join(dir, "update-public-key.pem");
    writeFileSync(publicKeyPath, keys.publicKey);
    const verifyWithPublicKey = spawnSync(
      process.execPath,
      [
        join(ROOT, "scripts/sign-update-manifest.mjs"),
        "--verify",
        "--public-key-file",
        publicKeyPath,
        manifestPath,
      ],
      { cwd: ROOT, encoding: "utf8" },
    );
    expect(verifyWithPublicKey.status).toBe(0);

    writeFileSync(manifestPath, signed.replace("version: 1.2.3", "version: 1.2.4"));
    const tamperedVerify = runScript(["--verify", manifestPath], env);
    expect(tamperedVerify.status).not.toBe(0);
    expect(tamperedVerify.stderr).toContain("verification failed");

    const missingKey = spawnSync(
      process.execPath,
      [join(ROOT, "scripts/sign-update-manifest.mjs"), manifestPath],
      {
        cwd: ROOT,
        env: { ...process.env, ELECTRON_BUILDER_UPDATE_SIGN_KEY: "" },
        encoding: "utf8",
      },
    );
    expect(missingKey.status).not.toBe(0);
  });
});
