import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { UpdateProvider, UpdateProviderEvent } from "./update-controller.ts";
import {
  collectManifestSignatures,
  normalizePublicKeyList,
  verifyManifestSignatures,
  type UpdateManifestInfo,
} from "./update-manifest.ts";
import {
  parseEmbeddedUpdatePolicy,
  sanitizeUpdateErrorMessage,
  validateAppUpdateFeedUrl,
  type EmbeddedUpdatePolicy,
  type UpdateFeedUrlValidation,
  type UpdateVerificationEvidence,
} from "./update-policy.ts";
import {
  defaultUpdateArtifactVerification,
  type UpdateArtifactVerification,
} from "./update-verify.ts";

interface UpdaterCheckResult {
  readonly isUpdateAvailable: boolean;
  readonly updateInfo: unknown;
  readonly cancellationToken?: unknown;
}

export interface ElectronUpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit?: boolean;
  autoInstallEvent?: string;
  disableWebInstaller: boolean;
  requestHeaders: Record<string, string> | null;
  logger: unknown;
  /** NSIS exposes the Authenticode verifier as a getter/setter pair. */
  verifyUpdateCodeSignature?: (
    publisherNames: string[],
    filePath: string,
  ) => Promise<string | null>;
  checkForUpdates(): Promise<UpdaterCheckResult | null>;
  downloadUpdate(cancellationToken?: unknown): Promise<string[]>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface ElectronUpdateProviderOptions {
  readonly policyPath?: string;
  readonly appUpdateConfigPath?: string;
  readonly platform?: NodeJS.Platform;
  /** The real `electron-updater` instance in Electron; tests inject a double. */
  readonly updater: ElectronUpdaterLike;
  /** Test seam replacing the fail-closed platform artifact verifier. */
  readonly artifactVerification?: UpdateArtifactVerification;
}

function electronResourcesPath(): string {
  const value = (process as unknown as { resourcesPath?: unknown }).resourcesPath;
  return typeof value === "string" ? value : "";
}

export function loadEmbeddedUpdatePolicy(path: string): {
  policy: EmbeddedUpdatePolicy | null;
  error?: string;
} {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { policy: null, error: "embedded update policy is missing" };
    }
    return { policy: null, error: "embedded update policy could not be read" };
  }
  try {
    const parsed = parseEmbeddedUpdatePolicy(JSON.parse(text) as unknown);
    return parsed === null
      ? { policy: null, error: "embedded update policy is invalid" }
      : { policy: parsed };
  } catch {
    return { policy: null, error: "embedded update policy is invalid" };
  }
}

/**
 * Production update-provider adapter over electron-updater.
 *
 * The upstream updater only performs generic-feed GETs; we disable automatic
 * install-on-quit, remove the staging-id header, verify the signed EBUM1
 * manifest before any download, verify the downloaded artifact fail-closed,
 * and expose the usual event stream to the pure update controller so consent
 * and graceful shutdown stay testable.
 */
export class ElectronUpdateProvider implements UpdateProvider {
  private readonly updater: ElectronUpdaterLike;
  private readonly policy: EmbeddedUpdatePolicy | null;
  private readonly policyError: string | undefined;
  private readonly platform: NodeJS.Platform;
  private readonly appUpdateConfigText: string;
  private readonly feedUrlValidation: UpdateFeedUrlValidation;
  private readonly artifactVerification: UpdateArtifactVerification;
  private readonly listeners = new Set<(event: UpdateProviderEvent) => void>();
  private readonly downloadedEventFiles: string[] = [];
  private updaterSupportsWindowsCodeSignature = false;
  private windowsCodeSignatureVerified = false;
  private pending: {
    readonly version: string;
    readonly cancellationToken: unknown;
    readonly manifest: UpdateManifestInfo;
    readonly evidence: UpdateVerificationEvidence;
  } | null = null;
  private lastHandledError: unknown = null;

  constructor(options: ElectronUpdateProviderOptions) {
    this.platform = options.platform ?? process.platform;
    this.updater = options.updater;
    this.artifactVerification = options.artifactVerification ?? defaultUpdateArtifactVerification;
    const resourcesPath = electronResourcesPath();
    const policyPath = options.policyPath ?? join(resourcesPath, "update-policy.json");
    const appUpdateConfigPath =
      options.appUpdateConfigPath ?? join(resourcesPath, "app-update.yml");
    const loadedPolicy = loadEmbeddedUpdatePolicy(policyPath);
    this.policy = loadedPolicy.policy;
    this.policyError = loadedPolicy.error;
    try {
      this.appUpdateConfigText = readFileSync(appUpdateConfigPath, "utf8");
    } catch {
      this.appUpdateConfigText = "";
    }
    this.feedUrlValidation = validateAppUpdateFeedUrl(this.appUpdateConfigText);
    this.configureUpdater();
  }

  private configureUpdater(): void {
    const updater = this.updater;
    updater.autoDownload = false;
    if (typeof updater.autoInstallEvent === "string") {
      updater.autoInstallEvent = "manual";
    } else {
      updater.autoInstallOnAppQuit = false;
    }
    updater.disableWebInstaller = true;
    updater.requestHeaders = null;
    updater.logger = null;
    const privateUpdater = updater as unknown as {
      computeFinalHeaders?: (headers: Record<string, unknown>) => Record<string, unknown>;
      getOrCreateStagingUserId?: () => Promise<string>;
    };
    if (typeof privateUpdater.computeFinalHeaders === "function") {
      privateUpdater.computeFinalHeaders = (headers) => {
        const cleaned: Record<string, string> = {};
        for (const [key, value] of Object.entries(headers ?? {})) {
          if (key.toLowerCase() === "x-user-staging-id") {
            continue;
          }
          if (typeof value === "string") {
            cleaned[key] = value;
          }
        }
        return cleaned;
      };
    }
    if (typeof privateUpdater.getOrCreateStagingUserId === "function") {
      privateUpdater.getOrCreateStagingUserId = () =>
        Promise.resolve("00000000-0000-4000-8000-000000000000");
    }
    if (typeof updater.verifyUpdateCodeSignature === "function") {
      const originalVerifier = updater.verifyUpdateCodeSignature;
      this.updaterSupportsWindowsCodeSignature = true;
      updater.verifyUpdateCodeSignature = async (publisherNames, filePath) => {
        const result = await originalVerifier.call(updater, publisherNames, filePath);
        if (result === null) {
          this.windowsCodeSignatureVerified = true;
        }
        return result;
      };
    }
    updater.on("update-downloaded", (event: unknown) => {
      if (typeof event !== "object" || event === null) {
        return;
      }
      const downloadedFile = (event as { downloadedFile?: unknown }).downloadedFile;
      if (typeof downloadedFile === "string" && downloadedFile !== "") {
        this.downloadedEventFiles.push(downloadedFile);
      }
    });
    updater.on("error", (error: unknown) => {
      this.handleUpdaterError(error);
    });
  }

  onEvent(listener: (event: UpdateProviderEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: UpdateProviderEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  private handleUpdaterError(error: unknown): void {
    if (error === this.lastHandledError) {
      return;
    }
    this.lastHandledError = error;
    const safe = sanitizeUpdateErrorMessage(error);
    this.emit({
      type: "error",
      ...(safe.code === undefined ? {} : { code: safe.code }),
      message: safe.message,
    });
  }

  /** One fail-closed guard for the embedded policy and its manifest public key. */
  private trustedPublicKeys(): string[] | null {
    const policy = this.policy;
    if (policy === null || !policy.updateManifestSigned) {
      return null;
    }
    const publicKeys = normalizePublicKeyList(policy.updateManifestPublicKey);
    return publicKeys.length === 0 ? null : publicKeys;
  }

  private isPlatformVerificationAvailable(): boolean {
    const policy = this.policy;
    if (policy === null || this.trustedPublicKeys() === null) {
      return false;
    }
    return this.artifactVerification.isAvailable({
      platform: this.platform,
      platformVerification: policy.platformVerification,
      appUpdateConfigText: this.appUpdateConfigText,
      updaterSupportsWindowsCodeSignature: this.updaterSupportsWindowsCodeSignature,
    });
  }

  async checkForUpdates(_options: { automatic: boolean }): Promise<void> {
    const publicKeys = this.trustedPublicKeys();
    if (this.policy === null || publicKeys === null) {
      this.emit({
        type: "error",
        code: "ERR_UPDATER_MANIFEST_NOT_SIGNED",
        message: this.policyError ?? "Update manifest signing is not configured for this build.",
      });
      return;
    }
    if (!this.feedUrlValidation.ok) {
      this.emit({
        type: "error",
        code: "ERR_UPDATER_FEED_URL_INVALID",
        message: this.feedUrlValidation.message,
      });
      return;
    }
    try {
      const result = await this.updater.checkForUpdates();
      if (result === null) {
        this.emit({ type: "disabled", reason: "updater-inactive" });
        return;
      }
      if (!result.isUpdateAvailable) {
        this.emit({ type: "not-available" });
        return;
      }
      const info = result.updateInfo as UpdateManifestInfo;
      const version =
        typeof info?.version === "string" && info.version !== "" ? info.version : "unknown";
      const manifestSigned =
        info !== null && typeof info === "object" && collectManifestSignatures(info).length > 0;
      let manifestSignatureVerified = false;
      if (manifestSigned) {
        try {
          manifestSignatureVerified = verifyManifestSignatures(info, publicKeys).ok;
        } catch {
          manifestSignatureVerified = false;
        }
      }
      const evidence: UpdateVerificationEvidence = {
        manifestSigned,
        manifestSignatureVerified,
        platformVerificationAvailable: this.isPlatformVerificationAvailable(),
      };
      this.pending = {
        version,
        cancellationToken: result.cancellationToken,
        manifest: info,
        evidence,
      };
      this.emit({
        type: "update-available",
        version,
        ...evidence,
      });
    } catch (error) {
      this.handleUpdaterError(error);
    }
  }

  async downloadUpdate(): Promise<void> {
    const pending = this.pending;
    if (pending === null) {
      this.emit({
        type: "error",
        code: "ERR_UPDATER_NOT_CHECKED",
        message: "No verified update is available to download.",
      });
      return;
    }
    this.windowsCodeSignatureVerified = false;
    this.downloadedEventFiles.length = 0;
    try {
      const downloaded = await this.updater.downloadUpdate(pending.cancellationToken);
      const downloadedFiles = [
        ...new Set([
          ...(Array.isArray(downloaded)
            ? downloaded.filter((file): file is string => typeof file === "string" && file !== "")
            : []),
          ...this.downloadedEventFiles,
        ]),
      ];
      let verified = false;
      try {
        const verification = await this.artifactVerification.verify({
          platform: this.platform,
          platformVerification: this.policy?.platformVerification ?? "none",
          manifest: pending.manifest,
          downloadedFiles,
          appUpdateConfigText: this.appUpdateConfigText,
          windowsCodeSignatureVerified: this.windowsCodeSignatureVerified,
        });
        verified = verification.verified;
      } catch {
        verified = false;
      }
      this.pending = null;
      this.emit({
        type: "update-downloaded",
        version: pending.version,
        ...pending.evidence,
        artifactSignatureVerified: verified,
      });
    } catch (error) {
      this.pending = null;
      this.handleUpdaterError(error);
    }
  }

  quitAndInstall(): void {
    try {
      this.updater.quitAndInstall();
    } catch (error) {
      this.handleUpdaterError(error);
    }
  }
}
