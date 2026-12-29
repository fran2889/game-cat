import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  canonicalizeForSigning,
  loadUpdateSigningKey,
  signUpdateManifestInfo,
  validateSignedManifestShape,
  verifyManifestSignatures,
  type UpdateManifestInfo,
} from "../../desktop/src/update-manifest.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "steam-cat-update-manifest-"));
  tempDirs.push(dir);
  return dir;
}

function makeKeyPair() {
  return generateKeyPairSync("ed25519", {
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
}

function sampleManifest(): UpdateManifestInfo {
  return {
    version: "1.2.3",
    stagingPercentage: 25,
    minimumSystemVersion: "10.0.19041",
    files: [{ url: "App-1.2.3.exe", sha512: "abc123", size: 100 }],
  };
}

describe("update manifest signing (EBUM1)", () => {
  it("canonicalizes manifests into the documented wire format", () => {
    expect(canonicalizeForSigning(sampleManifest())).toBe(
      [
        "EBUM1",
        'version:"1.2.3"',
        "staging:25",
        'minimumSystemVersion:"10.0.19041"',
        'file:"App-1.2.3.exe"\t"abc123"\t100',
      ].join("\n"),
    );
  });

  it("sorts file records so manifest order cannot change the signed bytes", () => {
    const manifest = sampleManifest();
    manifest.files = [
      { url: "b.AppImage", sha512: "bbb", size: 2 },
      { url: "a.AppImage", sha512: "aaa", size: 1 },
    ];
    const reversed = sampleManifest();
    reversed.files = [...manifest.files].reverse();
    expect(canonicalizeForSigning(reversed)).toBe(canonicalizeForSigning(manifest));
  });

  it("signs a manifest with an Ed25519 key and verifies it fail-closed", () => {
    const keys = makeKeyPair();
    const signed = signUpdateManifestInfo(sampleManifest(), keys.privateKey);

    expect(signed.signature).toEqual(expect.any(String));
    expect(signed.signatures).toEqual([
      expect.objectContaining({
        keyId: expect.stringMatching(/^[0-9a-f]{64}$/),
        signature: signed.signature,
      }),
    ]);
    expect(verifyManifestSignatures(signed, [keys.publicKey])).toMatchObject({
      ok: true,
      keyId: signed.signatures?.[0]?.keyId,
    });

    const tampered = { ...signed, version: "1.2.4" };
    expect(verifyManifestSignatures(tampered, [keys.publicKey]).ok).toBe(false);
    const tamperedDigest = {
      ...signed,
      files: [{ ...signed.files[0]!, sha512: "tampered" }],
    };
    expect(verifyManifestSignatures(tamperedDigest, [keys.publicKey]).ok).toBe(false);
  });

  it("covers blockMapSize in the signed file record", () => {
    const manifest = {
      version: "1.2.3",
      files: [{ url: "App-1.2.3.AppImage", sha512: "abc123", size: 100, blockMapSize: 12 }],
    };
    expect(canonicalizeForSigning(manifest)).toContain(
      'file:"App-1.2.3.AppImage"\t"abc123"\t100\tblockMapSize:12',
    );
    expect(
      validateSignedManifestShape({
        version: "1.2.3",
        files: [{ url: "App-1.2.3.AppImage", sha512: "abc123", blockMapSize: "12" }],
      } as unknown as UpdateManifestInfo),
    ).toMatch(/blockMapSize/);
  });

  it("signs and validates the file-level admin rights requirement", () => {
    const keys = makeKeyPair();
    const manifest: UpdateManifestInfo = {
      version: "1.2.3",
      files: [
        {
          url: "steam-cat-1.2.3-win-x64-unsigned.exe",
          sha512: "abc123",
          size: 100,
          blockMapSize: 12,
          isAdminRightsRequired: true,
        },
      ],
    };
    expect(canonicalizeForSigning(manifest)).toContain("isAdminRightsRequired:true");
    const signed = signUpdateManifestInfo(manifest, keys.privateKey);
    expect(verifyManifestSignatures(signed, [keys.publicKey]).ok).toBe(true);
    const tampered = {
      ...signed,
      files: [{ ...signed.files[0]!, isAdminRightsRequired: false }],
    };
    expect(verifyManifestSignatures(tampered, [keys.publicKey]).ok).toBe(false);
    expect(
      validateSignedManifestShape({
        version: "1.2.3",
        files: [{ url: "a.exe", sha512: "abc", isAdminRightsRequired: "true" }],
      } as unknown as UpdateManifestInfo),
    ).toMatch(/isAdminRightsRequired/);
  });

  it("rejects unsigned manifests and invalid shapes", () => {
    const keys = makeKeyPair();
    expect(verifyManifestSignatures(sampleManifest(), [keys.publicKey]).ok).toBe(false);
    expect(validateSignedManifestShape({ version: "1.0.0", files: [] })).toMatch(/files/);
    expect(
      validateSignedManifestShape({
        version: "1.0.0",
        files: [{ url: "a\nb", sha512: "x" }],
      }),
    ).toMatch(/control character/);
    expect(() => signUpdateManifestInfo({ version: "1.0.0", files: [] }, keys.privateKey)).toThrow(
      /files/,
    );
  });

  it("rejects plaintext HTTP artifact URLs in update manifests", () => {
    expect(
      validateSignedManifestShape({
        version: "1.0.0",
        files: [{ url: "http://updates.example.test/steam-cat.AppImage", sha512: "x" }],
      }),
    ).toMatch(/https/i);
    expect(
      validateSignedManifestShape({
        version: "1.0.0",
        files: [
          {
            url: "steam-cat.AppImage",
            sha512: "x",
            blockMapUrl: "http://updates.example.test/steam-cat.AppImage.blockmap",
          },
        ],
      }),
    ).toMatch(/https/i);
    expect(
      validateSignedManifestShape({
        version: "1.0.0",
        files: [{ url: "https://updates.example.test/steam-cat.AppImage", sha512: "x" }],
      }),
    ).toBeNull();
  });

  it("verifies against any trusted key for key rotation", () => {
    const oldKeys = makeKeyPair();
    const newKeys = makeKeyPair();
    const signed = signUpdateManifestInfo(sampleManifest(), newKeys.privateKey);
    expect(verifyManifestSignatures(signed, [oldKeys.publicKey, newKeys.publicKey]).ok).toBe(true);
  });

  it("loads signing keys from base64 env or a key file", () => {
    const keys = makeKeyPair();
    const fromEnv = loadUpdateSigningKey({
      ELECTRON_BUILDER_UPDATE_SIGN_KEY: Buffer.from(keys.privateKey, "utf8").toString("base64"),
    });
    expect(fromEnv?.source).toBe("ELECTRON_BUILDER_UPDATE_SIGN_KEY");
    expect(fromEnv?.publicKeyPem).toBe(keys.publicKey);

    const dir = tempDir();
    const keyPath = join(dir, "update-key.pem");
    writeFileSync(keyPath, keys.privateKey, { mode: 0o600 });
    const fromFile = loadUpdateSigningKey(
      { ELECTRON_BUILDER_UPDATE_SIGN_KEY_FILE: "update-key.pem" },
      dir,
    );
    expect(fromFile?.source).toBe("ELECTRON_BUILDER_UPDATE_SIGN_KEY_FILE");
    expect(fromFile?.publicKeyPem).toBe(keys.publicKey);

    expect(loadUpdateSigningKey({})).toBeNull();
    expect(() =>
      loadUpdateSigningKey({
        ELECTRON_BUILDER_UPDATE_SIGN_KEY: Buffer.from("not a key", "utf8").toString("base64"),
      }),
    ).toThrow();
  });
});
