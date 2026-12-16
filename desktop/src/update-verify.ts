import { execFile } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { validateSignedManifestShape, type UpdateManifestInfo } from "./update-manifest.ts";
import { hasWindowsPublisherName, type UpdatePlatformVerification } from "./update-policy.ts";

export interface ArtifactVerificationAvailabilityInput {
  readonly platform: NodeJS.Platform;
  readonly platformVerification: UpdatePlatformVerification;
  readonly appUpdateConfigText: string;
  readonly updaterSupportsWindowsCodeSignature: boolean;
  /** Test seam for the macOS `codesign`/`ditto` host check. */
  readonly codesignAvailable?: boolean;
}

export interface ArtifactVerificationInput {
  readonly platform: NodeJS.Platform;
  readonly platformVerification: UpdatePlatformVerification;
  readonly manifest: UpdateManifestInfo;
  readonly downloadedFiles: readonly string[];
  readonly appUpdateConfigText: string;
  readonly windowsCodeSignatureVerified: boolean;
}

export interface ArtifactVerificationResult {
  readonly verified: boolean;
  readonly reason?: string;
}

export interface UpdateArtifactVerification {
  isAvailable(input: ArtifactVerificationAvailabilityInput): boolean;
  verify(input: ArtifactVerificationInput): Promise<ArtifactVerificationResult>;
}

export function hostHasMacCodeSignTools(): boolean {
  return existsSync("/usr/bin/codesign") && existsSync("/usr/bin/ditto");
}

/** True only when the platform verifier and its configuration are actually usable. */
export function isArtifactVerificationAvailable(
  input: ArtifactVerificationAvailabilityInput,
): boolean {
  switch (input.platformVerification) {
    case "linux-signed-manifest-sha512":
      return input.platform === "linux";
    case "macos-code-signature":
      return input.platform === "darwin" && (input.codesignAvailable ?? hostHasMacCodeSignTools());
    case "windows-authenticode":
      return (
        input.platform === "win32" &&
        hasWindowsPublisherName(input.appUpdateConfigText) &&
        input.updaterSupportsWindowsCodeSignature
      );
    case "none":
    default:
      return false;
  }
}

function runCommand(
  command: string,
  args: readonly string[],
  timeoutMs = 30_000,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      [...args],
      { encoding: "utf8", timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error !== null) {
          reject(new Error(`${command} failed: ${stderr.trim() || error.message}`));
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });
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

function findMacAppBundle(directory: string): string | null {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const full = join(directory, entry.name);
    if (entry.name.endsWith(".app")) {
      return full;
    }
    const nested = findMacAppBundle(full);
    if (nested !== null) {
      return nested;
    }
  }
  return null;
}

async function verifyMacCodeSignature(
  downloadedFiles: readonly string[],
): Promise<ArtifactVerificationResult> {
  const archive = downloadedFiles.find((file) => file.toLowerCase().endsWith(".zip"));
  if (archive === undefined) {
    return { verified: false, reason: "no downloaded macOS updater zip was reported" };
  }
  const work = mkdtempSync(join(tmpdir(), "game-cat-update-verify-"));
  try {
    try {
      await runCommand("/usr/bin/ditto", ["-x", "-k", archive, work]);
    } catch {
      return { verified: false, reason: "downloaded macOS update zip could not be extracted" };
    }
    const appBundle = findMacAppBundle(work);
    if (appBundle === null) {
      return { verified: false, reason: "downloaded macOS update zip has no .app bundle" };
    }
    try {
      const details = await runCommand("/usr/bin/codesign", ["-dv", "--verbose=4", appBundle]);
      const detailText = `${details.stdout}\n${details.stderr}`;
      if (!detailText.includes("Authority=Developer ID Application")) {
        return { verified: false, reason: "downloaded app is not signed with a Developer ID" };
      }
      if (/TeamIdentifier=not set/i.test(detailText)) {
        return { verified: false, reason: "downloaded app has no signing team identifier" };
      }
      await runCommand("/usr/bin/codesign", ["--verify", "--deep", "--strict", appBundle]);
    } catch {
      return { verified: false, reason: "downloaded macOS app failed code-signature verification" };
    }
    return { verified: true };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function verifyArtifact(
  input: ArtifactVerificationInput,
): Promise<ArtifactVerificationResult> {
  if (validateSignedManifestShape(input.manifest) !== null) {
    return { verified: false, reason: "update manifest is not valid" };
  }
  switch (input.platformVerification) {
    case "linux-signed-manifest-sha512":
      if (input.platform !== "linux") {
        return { verified: false, reason: "Linux artifact verification was requested off Linux" };
      }
      return await verifyManifestSha512(input.manifest, input.downloadedFiles);
    case "windows-authenticode":
      if (input.platform !== "win32") {
        return {
          verified: false,
          reason: "Windows artifact verification was requested off Windows",
        };
      }
      if (!hasWindowsPublisherName(input.appUpdateConfigText)) {
        return { verified: false, reason: "app-update.yml has no Windows publisherName" };
      }
      if (input.downloadedFiles.length === 0 || !input.windowsCodeSignatureVerified) {
        return {
          verified: false,
          reason: "no Authenticode verification of the downloaded installer was observed",
        };
      }
      return { verified: true };
    case "macos-code-signature":
      if (input.platform !== "darwin") {
        return { verified: false, reason: "macOS artifact verification was requested off macOS" };
      }
      return await verifyMacCodeSignature(input.downloadedFiles);
    case "none":
    default:
      return { verified: false, reason: "platform update verification is not configured" };
  }
}

export const defaultUpdateArtifactVerification: UpdateArtifactVerification = {
  isAvailable: isArtifactVerificationAvailable,
  verify: verifyArtifact,
};
