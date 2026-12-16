import { readFileSync } from "node:fs";
import { join } from "node:path";
import { autoUpdater } from "electron-updater";
import type { UpdateProvider, UpdateProviderEvent } from "./update-controller.ts";
import {
  collectManifestSignatures,
  normalizePublicKeyList,
  verifyManifestSignatures,
  type UpdateManifestInfo,
} from "./update-manifest.ts";
import {
  hasWindowsPublisherName,
  parseEmbeddedUpdatePolicy,
  sanitizeUpdateErrorMessage,
  type EmbeddedUpdatePolicy,
} from "./update-policy.ts";

interface UpdaterCheckResult {
  readonly isUpdateAvailable: boolean;
  readonly updateInfo: unknown;
  readonly cancellationToken?: unknown;
}

interface ElectronUpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit?: boolean;
  autoInstallEvent?: string;
  disableWebInstaller: boolean;
  requestHeaders: Record<string, string> | null;
  logger: unknown;
  checkForUpdates(): Promise<UpdaterCheckResult | null>;
  downloadUpdate(cancellationToken?: unknown): Promise<string[]>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface ElectronUpdateProviderOptions {
  readonly policyPath?: string;
  readonly appUpdateConfigPath?: string;
  readonly platform?: NodeJS.Platform;
  readonly updater?: ElectronUpdaterLike;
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
 * manifest before any download, and expose the usual event stream to the pure
 * update controller so consent and graceful shutdown stay testable.
 */
export class ElectronUpdateProvider implements UpdateProvider {
  private readonly updater: ElectronUpdaterLike;
  private readonly policy: EmbeddedUpdatePolicy | null;
  private readonly policyError: string | undefined;
  private readonly platform: NodeJS.Platform;
  private readonly appUpdateConfigText: string;
  private readonly listeners = new Set<(event: UpdateProviderEvent) => void>();
  private pending: {
    readonly version: string;
    readonly cancellationToken: unknown;
    readonly manifestSigned: boolean;
    readonly manifestSignatureVerified: boolean;
    readonly platformVerificationAvailable: boolean;
  } | null = null;
  private lastHandledError: unknown = null;

  constructor(options: ElectronUpdateProviderOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.updater = options.updater ?? (autoUpdater as unknown as ElectronUpdaterLike);
    const resourcesPath = process.resourcesPath;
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

  private isPlatformVerificationAvailable(): boolean {
    const policy = this.policy;
    if (
      policy === null ||
      !policy.updateManifestSigned ||
      policy.updateManifestPublicKey === null ||
      normalizePublicKeyList(policy.updateManifestPublicKey).length === 0
    ) {
      return false;
    }
    switch (policy.platformVerification) {
      case "linux-signed-manifest-sha512":
        return this.platform === "linux";
      case "macos-code-signature":
        return this.platform === "darwin";
      case "windows-authenticode":
        return this.platform === "win32" && hasWindowsPublisherName(this.appUpdateConfigText);
      case "none":
      default:
        return false;
    }
  }

  async checkForUpdates(_options: { automatic: boolean }): Promise<void> {
    const policy = this.policy;
    if (
      policy === null ||
      !policy.updateManifestSigned ||
      policy.updateManifestPublicKey === null
    ) {
      this.emit({
        type: "error",
        code: "ERR_UPDATER_MANIFEST_NOT_SIGNED",
        message: this.policyError ?? "Update manifest signing is not configured for this build.",
      });
      return;
    }
    const publicKeys = normalizePublicKeyList(policy.updateManifestPublicKey);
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
      const platformVerificationAvailable = this.isPlatformVerificationAvailable();
      this.pending = {
        version,
        cancellationToken: result.cancellationToken,
        manifestSigned,
        manifestSignatureVerified,
        platformVerificationAvailable,
      };
      this.emit({
        type: "update-available",
        version,
        manifestSigned,
        manifestSignatureVerified,
        platformVerificationAvailable,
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
    try {
      await this.updater.downloadUpdate(pending.cancellationToken);
      this.pending = null;
      this.emit({
        type: "update-downloaded",
        version: pending.version,
        manifestSigned: pending.manifestSigned,
        manifestSignatureVerified: pending.manifestSignatureVerified,
        platformVerificationAvailable: pending.platformVerificationAvailable,
        artifactSignatureVerified:
          pending.manifestSigned &&
          pending.manifestSignatureVerified &&
          pending.platformVerificationAvailable,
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
