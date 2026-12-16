export type UpdateMode = "disabled" | "fake" | "real";

export interface UpdateEligibilityInput {
  readonly isPackaged: boolean;
  readonly appPath: string;
  readonly resourcesPath: string;
  readonly execPath: string;
  readonly disableForTests: boolean;
  readonly fakeProviderRequested: boolean;
}

export interface UpdateEligibility {
  readonly mode: UpdateMode;
  readonly reason: string;
}

function normalizePath(value: string): string {
  return value.replaceAll("\\", "/");
}

function isUnpackedOrStagePath(value: string): boolean {
  const normalized = normalizePath(value);
  if (/(?:^|\/)[^/]+-unpacked(?:\/|$)/i.test(normalized)) {
    return true;
  }
  if (/(?:^|\/)desktop\/build\/(?:app|artifacts)(?:\/|$)/i.test(normalized)) {
    return true;
  }
  return false;
}

/**
 * Decides whether this process may contact a real update feed. Only installed,
 * packaged builds outside development/unpacked output and explicit test-disable
 * ever take the real path; the fake test provider is a separate seam that never
 * contacts a network feed.
 */
export function resolveUpdateMode(input: UpdateEligibilityInput): UpdateEligibility {
  if (input.disableForTests) {
    return { mode: "disabled", reason: "test-disable" };
  }
  if (input.fakeProviderRequested) {
    return { mode: "fake", reason: "test-fake-provider" };
  }
  if (!input.isPackaged) {
    return { mode: "disabled", reason: "development-build" };
  }
  if (
    isUnpackedOrStagePath(input.appPath) ||
    isUnpackedOrStagePath(input.resourcesPath) ||
    isUnpackedOrStagePath(input.execPath)
  ) {
    return { mode: "disabled", reason: "unpacked-build" };
  }
  return { mode: "real", reason: "packaged-release" };
}

export type UpdatePlatformVerification =
  "none" | "linux-signed-manifest-sha512" | "macos-code-signature" | "windows-authenticode";

export interface EmbeddedUpdatePolicy {
  readonly schemaVersion: 1;
  readonly updateManifestSigned: boolean;
  readonly updateManifestPublicKey: string | null;
  readonly platformVerification: UpdatePlatformVerification;
}

const PLATFORM_VERIFICATIONS: readonly UpdatePlatformVerification[] = [
  "none",
  "linux-signed-manifest-sha512",
  "macos-code-signature",
  "windows-authenticode",
];

/** Parses the embedded update-policy.json resource; any malformed field fails closed. */
export function parseEmbeddedUpdatePolicy(raw: unknown): EmbeddedUpdatePolicy | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const candidate = raw as Record<string, unknown>;
  if (
    candidate.schemaVersion !== 1 ||
    typeof candidate.updateManifestSigned !== "boolean" ||
    !(
      candidate.updateManifestPublicKey === null ||
      typeof candidate.updateManifestPublicKey === "string"
    ) ||
    typeof candidate.platformVerification !== "string" ||
    !PLATFORM_VERIFICATIONS.includes(candidate.platformVerification as UpdatePlatformVerification)
  ) {
    return null;
  }
  return {
    schemaVersion: 1,
    updateManifestSigned: candidate.updateManifestSigned,
    updateManifestPublicKey: candidate.updateManifestPublicKey,
    platformVerification: candidate.platformVerification as UpdatePlatformVerification,
  };
}

export type UpdateFeedUrlValidation =
  { readonly ok: true; readonly url: string } | { readonly ok: false; readonly message: string };

/** Production update feed validation: HTTPS only, no embedded credentials. */
export function validateUpdateFeedUrl(raw: string): UpdateFeedUrlValidation {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, message: "Update feed URL must be a valid https URL." };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, message: "Update feed URL must use https." };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, message: "Update feed URL must not contain credentials." };
  }
  return { ok: true, url: raw.replace(/\/+$/, "") };
}

/** Extracts and validates the generic feed URL from app-update.yml text. */
export function validateAppUpdateFeedUrl(configText: string): UpdateFeedUrlValidation {
  const match = /^url:[ \t]*(.+?)[ \t]*$/m.exec(configText);
  if (match?.[1] === undefined) {
    return { ok: false, message: "Update feed URL is missing from app-update.yml." };
  }
  let value = match[1];
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }
  return validateUpdateFeedUrl(value);
}

/** Confirms electron-updater has a Windows publisher to verify NSIS signatures against. */
export function hasWindowsPublisherName(configText: string): boolean {
  if (/^publisherName:\s*[^\s[\]]/m.test(configText)) {
    return true;
  }
  if (/^publisherName:\s*\[[^\]]+\]/m.test(configText)) {
    return true;
  }
  const block = /^publisherName:\s*$\r?\n((?:[ \t]+-[ \t]+[^\r\n]+(?:\r?\n|$))+)/m.exec(configText);
  return block !== null && block[1] !== undefined && block[1].trim() !== "";
}

export type UpdateRefusalCode =
  | "ERR_UPDATER_MANIFEST_NOT_SIGNED"
  | "ERR_UPDATER_MANIFEST_SIGNATURE_INVALID"
  | "ERR_UPDATER_PLATFORM_VERIFICATION_UNAVAILABLE"
  | "ERR_UPDATER_ARTIFACT_SIGNATURE_UNVERIFIED";

export type UpdatePolicyResult =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly code: UpdateRefusalCode; readonly message: string };

/** Shared verification evidence carried from the provider to the policy. */
export interface UpdateVerificationEvidence {
  readonly manifestSigned: boolean;
  readonly manifestSignatureVerified: boolean;
  readonly platformVerificationAvailable: boolean;
}

export type UpdateDownloadEvidence = UpdateVerificationEvidence;

export interface UpdateDownloadedEvidence extends UpdateVerificationEvidence {
  readonly artifactSignatureVerified: boolean;
}

function evaluate(
  evidence: UpdateDownloadEvidence,
  artifactSignatureVerified: boolean | null,
): UpdatePolicyResult {
  if (!evidence.manifestSigned) {
    return {
      allowed: false,
      code: "ERR_UPDATER_MANIFEST_NOT_SIGNED",
      message: "Update manifest is not signed; refusing update.",
    };
  }
  if (!evidence.manifestSignatureVerified) {
    return {
      allowed: false,
      code: "ERR_UPDATER_MANIFEST_SIGNATURE_INVALID",
      message: "Update manifest signature is missing or invalid; refusing update.",
    };
  }
  if (!evidence.platformVerificationAvailable) {
    return {
      allowed: false,
      code: "ERR_UPDATER_PLATFORM_VERIFICATION_UNAVAILABLE",
      message: "Platform update signature verification is unavailable; refusing update.",
    };
  }
  if (artifactSignatureVerified === false) {
    return {
      allowed: false,
      code: "ERR_UPDATER_ARTIFACT_SIGNATURE_UNVERIFIED",
      message: "Downloaded update artifact signature could not be verified; refusing update.",
    };
  }
  return { allowed: true };
}

export function evaluateUpdateDownload(evidence: UpdateDownloadEvidence): UpdatePolicyResult {
  return evaluate(evidence, null);
}

export function evaluateUpdateDownloaded(evidence: UpdateDownloadedEvidence): UpdatePolicyResult {
  return evaluate(evidence, evidence.artifactSignatureVerified);
}

function safeSingleLine(value: string): string {
  let result = "";
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (character === "\n" || character === "\r") {
      break;
    }
    result += code < 0x20 || code === 0x7f ? " " : character;
  }
  return result.trim().slice(0, 200);
}

export interface SafeUpdateError {
  readonly code?: string;
  readonly message: string;
}

/** Logs only a bounded single-line message and code, never stacks or payloads. */
export function sanitizeUpdateErrorMessage(error: unknown): SafeUpdateError {
  const codeCandidate =
    typeof error === "object" &&
    error !== null &&
    typeof (error as { code?: unknown }).code === "string" &&
    /^[A-Za-z0-9_.:-]{1,80}$/.test((error as { code: string }).code)
      ? (error as { code: string }).code
      : undefined;
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : typeof error === "object" &&
            error !== null &&
            typeof (error as { message?: unknown }).message === "string"
          ? (error as { message: string }).message
          : "update error";
  const message = safeSingleLine(rawMessage) || "update error";
  return codeCandidate === undefined ? { message } : { code: codeCandidate, message };
}
