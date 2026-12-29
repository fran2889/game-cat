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
  const dir = mkdtempSync(join(tmpdir(), "steam-cat-update-verify-"));
  tempDirs.push(dir);
  return dir;
}

describe("desktop update artifact verification", () => {
  it("requires signed-manifest SHA-512 verification to be configured", () => {
    expect(
      isArtifactVerificationAvailable({ platformVerification: "signed-manifest-sha512" }),
    ).toBe(true);
    expect(isArtifactVerificationAvailable({ platformVerification: "none" })).toBe(false);
  });

  it("verifies downloaded artifacts against the signed manifest SHA-512 and size", async () => {
    const dir = tempDir();
    const url = "steam-cat-2.0.0.AppImage";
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
      platformVerification: "signed-manifest-sha512" as const,
      manifest,
      downloadedFiles: [path],
    };
    await expect(defaultUpdateArtifactVerification.verify(base)).resolves.toEqual({
      verified: true,
    });

    writeFileSync(path, "other-bytes");
    await expect(defaultUpdateArtifactVerification.verify(base)).resolves.toMatchObject({
      verified: false,
    });

    writeFileSync(path, bytes);
    await expect(
      defaultUpdateArtifactVerification.verify({
        ...base,
        manifest: {
          version: "2.0.0",
          files: [{ ...manifest.files[0]!, size: bytes.byteLength + 1 }],
        },
      }),
    ).resolves.toEqual({
      verified: false,
      reason: `downloaded artifact ${url} failed its signed size check`,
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
    await expect(
      defaultUpdateArtifactVerification.verify({
        ...base,
        platformVerification: "none",
      }),
    ).resolves.toMatchObject({ verified: false });
    await expect(
      defaultUpdateArtifactVerification.verify({
        ...base,
        manifest: { version: "2.0.0", files: [] },
      }),
    ).resolves.toMatchObject({ verified: false });
  });
});
