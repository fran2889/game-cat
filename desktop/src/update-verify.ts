import { createHash, timingSafeEqual } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { basename } from "node:path";
import { validateSignedManifestShape, type UpdateManifestInfo } from "./update-manifest.ts";
import type { UpdatePlatformVerification } from "./update-policy.ts";

export interface ArtifactVerificationAvailabilityInput {
  readonly platformVerification: UpdatePlatformVerification;
}

export interface ArtifactVerificationInput {
  readonly platformVerification: UpdatePlatformVerification;
  readonly manifest: UpdateManifestInfo;
  readonly downloadedFiles: readonly string[];
}

export interface ArtifactVerificationResult {
  readonly verified: boolean;
  readonly reason?: string;
}

export interface UpdateArtifactVerification {
  isAvailable(input: ArtifactVerificationAvailabilityInput): boolean;
  verify(input: ArtifactVerificationInput): Promise<ArtifactVerificationResult>;
}

/** True only when the build embeds the signed-manifest verification policy. */
export function isArtifactVerificationAvailable(
  input: ArtifactVerificationAvailabilityInput,
): boolean {
  return input.platformVerification === "signed-manifest-sha512";
}

function manifestFileName(url: string): string | null {
  try {
    const parsed = new URL(url, "https://updates.invalid/");
    return basename(decodeURIComponent(parsed.pathname));
  } catch {
    return null;
  }
}

function hashFileSha512Base64(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha512");
    const stream = createReadStream(path);
    stream.on("error", reject);
    stream.on("data", (chunk) => {
      hash.update(chunk);
    });
    stream.on("end", () => resolve(hash.digest("base64")));
  });
}

async function verifyManifestSha512(
  manifest: UpdateManifestInfo,
  downloadedFiles: readonly string[],
): Promise<ArtifactVerificationResult> {
  if (downloadedFiles.length === 0) {
    return { verified: false, reason: "no downloaded update files were reported" };
  }
  for (const file of downloadedFiles) {
    const name = basename(file);
    const entry = manifest.files.find((candidate) => manifestFileName(candidate.url) === name);
    if (entry === undefined) {
      return {
        verified: false,
        reason: `downloaded artifact ${name} is not in the signed manifest`,
      };
    }
    let actualSize: number;
    try {
      actualSize = statSync(file).size;
    } catch {
      return { verified: false, reason: `downloaded artifact ${name} could not be read` };
    }
    if (typeof entry.size === "number" && actualSize !== entry.size) {
      return {
        verified: false,
        reason: `downloaded artifact ${name} failed its signed size check`,
      };
    }
    let actual: string;
    try {
      actual = await hashFileSha512Base64(file);
    } catch {
      return { verified: false, reason: `downloaded artifact ${name} could not be read` };
    }
    const expected = entry.sha512.trim();
    const actualBuffer = Buffer.from(actual, "utf8");
    const expectedBuffer = Buffer.from(expected, "utf8");
    if (
      expected === "" ||
      actualBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(actualBuffer, expectedBuffer)
    ) {
      return {
        verified: false,
        reason: `downloaded artifact ${name} failed its signed SHA-512 check`,
      };
    }
  }
  return { verified: true };
}

async function verifyArtifact(
  input: ArtifactVerificationInput,
): Promise<ArtifactVerificationResult> {
  if (validateSignedManifestShape(input.manifest) !== null) {
    return { verified: false, reason: "update manifest is not valid" };
  }
  if (input.platformVerification !== "signed-manifest-sha512") {
    return { verified: false, reason: "signed-manifest SHA-512 verification is not configured" };
  }
  return await verifyManifestSha512(input.manifest, input.downloadedFiles);
}

export const defaultUpdateArtifactVerification: UpdateArtifactVerification = {
  isAvailable: isArtifactVerificationAvailable,
  verify: verifyArtifact,
};
