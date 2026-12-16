import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { UpdateManifestInfo } from "../../desktop/src/update-manifest.ts";
import {
  defaultUpdateArtifactVerification,
  isArtifactVerificationAvailable,
} from "../../desktop/src/update-verify.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "game-cat-update-verify-"));
  tempDirs.push(dir);
  return dir;
}

describe("desktop update artifact verification", () => {
  it("requires the configured verifier to match the platform and its configuration", () => {
    const base = {
      appUpdateConfigText: "provider: generic\nurl: https://updates.example.test\n",
      updaterSupportsWindowsCodeSignature: true,
    };
    expect(
      isArtifactVerificationAvailable({
        ...base,
        platform: "linux",
        platformVerification: "linux-signed-manifest-sha512",
      }),
    ).toBe(true);
    expect(
      isArtifactVerificationAvailable({
        ...base,
        platform: "win32",
        platformVerification: "linux-signed-manifest-sha512",
      }),
    ).toBe(false);
    expect(
      isArtifactVerificationAvailable({
        ...base,
        platform: "darwin",
        platformVerification: "macos-code-signature",
        codesignAvailable: true,
      }),
    ).toBe(true);
    expect(
      isArtifactVerificationAvailable({
        ...base,
        platform: "darwin",
        platformVerification: "macos-code-signature",
        codesignAvailable: false,
      }),
    ).toBe(false);
    expect(
      isArtifactVerificationAvailable({
        ...base,
        platform: "win32",
        platformVerification: "windows-authenticode",
        appUpdateConfigText: "provider: generic\nurl: https://updates.example.test\n",
      }),
    ).toBe(false);
    expect(
      isArtifactVerificationAvailable({
        ...base,
        platform: "win32",
        platformVerification: "windows-authenticode",
        appUpdateConfigText:
          "provider: generic\nurl: https://updates.example.test\npublisherName: CN=Example\n",
        updaterSupportsWindowsCodeSignature: false,
      }),
    ).toBe(false);
    expect(
      isArtifactVerificationAvailable({
        ...base,
        platform: "win32",
        platformVerification: "windows-authenticode",
        appUpdateConfigText:
          "provider: generic\nurl: https://updates.example.test\npublisherName: CN=Example\n",
      }),
    ).toBe(true);
    expect(
      isArtifactVerificationAvailable({
        ...base,
        platform: "linux",
        platformVerification: "none",
      }),
    ).toBe(false);
  });

  it("verifies Linux artifacts against the signed manifest SHA-512 and refuses mismatches", async () => {
    const dir = tempDir();
    const url = "game-cat-2.0.0.AppImage";
    const path = join(dir, url);
    const bytes = Buffer.from("artifact-bytes");
    writeFileSync(path, bytes);
    const manifest: UpdateManifestInfo = {
      version: "2.0.0",
      files: [
        {
          url,
          sha512: createHash("sha512").update(bytes).digest("base64"),
          size: bytes.byteLength,
        },
      ],
    };
    const base = {
      platform: "linux" as const,
      platformVerification: "linux-signed-manifest-sha512" as const,
      manifest,
      downloadedFiles: [path],
      appUpdateConfigText: "url: https://updates.example.test\n",
      windowsCodeSignatureVerified: false,
    };
    await expect(defaultUpdateArtifactVerification.verify(base)).resolves.toEqual({
      verified: true,
    });
    writeFileSync(path, "other-bytes");
    await expect(defaultUpdateArtifactVerification.verify(base)).resolves.toMatchObject({
      verified: false,
    });
    await expect(
      defaultUpdateArtifactVerification.verify({ ...base, downloadedFiles: [] }),
    ).resolves.toMatchObject({ verified: false });
    await expect(
      defaultUpdateArtifactVerification.verify({
        ...base,
        downloadedFiles: [join(dir, "unlisted.AppImage")],
      }),
    ).resolves.toMatchObject({ verified: false });
  });

  it("requires observed Windows Authenticode verification and refuses without it", async () => {
    const manifest: UpdateManifestInfo = {
      version: "2.0.0",
      files: [{ url: "game-cat-2.0.0-win-x64.exe", sha512: "abc", size: 1 }],
    };
    const base = {
      platform: "win32" as const,
      platformVerification: "windows-authenticode" as const,
      manifest,
      downloadedFiles: ["/tmp/game-cat-2.0.0-win-x64.exe"],
      appUpdateConfigText: "publisherName: CN=Example\n",
      windowsCodeSignatureVerified: false,
    };
    await expect(defaultUpdateArtifactVerification.verify(base)).resolves.toMatchObject({
      verified: false,
    });
    await expect(
      defaultUpdateArtifactVerification.verify({ ...base, windowsCodeSignatureVerified: true }),
    ).resolves.toEqual({ verified: true });
    await expect(
      defaultUpdateArtifactVerification.verify({
        ...base,
        appUpdateConfigText: "provider: generic\n",
        windowsCodeSignatureVerified: true,
      }),
    ).resolves.toMatchObject({ verified: false });
  });
});
