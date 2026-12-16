import { appendFileSync, readFileSync } from "node:fs";
import {
  createGenericUpdateRequest,
  type UpdateProvider,
  type UpdateProviderEvent,
} from "./update-controller.ts";

export type FakeUpdateKind =
  | "downloaded"
  | "not-available"
  | "offline"
  | "unsigned-manifest"
  | "unverified-manifest"
  | "unverified-artifact";

export interface FakeUpdateConfig {
  readonly kind: FakeUpdateKind;
  readonly version: string;
  readonly manifestSigned: boolean;
  readonly signatureVerified: boolean;
  readonly artifactSignatureVerified: boolean;
  readonly platformVerificationAvailable: boolean;
  readonly dialogChoice: "restart" | "later";
  readonly feedUrl: string;
  readonly recorder?: string;
  readonly checkDelayMs: number;
  readonly errorCode: string;
  readonly errorMessage: string;
}

const FAKE_KINDS: readonly FakeUpdateKind[] = [
  "downloaded",
  "not-available",
  "offline",
  "unsigned-manifest",
  "unverified-manifest",
  "unverified-artifact",
];

const DEFAULT_FAKE_FEED_URL = "https://updates.example.invalid/game-cat";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function booleanField(raw: Record<string, unknown>, name: string, fallback: boolean): boolean {
  return typeof raw[name] === "boolean" ? (raw[name] as boolean) : fallback;
}

/**
 * Test-only deterministic provider configuration. Production never sets the
 * fake-provider environment variable; malformed configs are rejected and the
 * main process disables updates instead of falling back to a real feed.
 */
export function parseFakeUpdateConfig(raw: unknown): FakeUpdateConfig | null {
  if (!isRecord(raw)) {
    return null;
  }
  const kind = raw.kind;
  if (typeof kind !== "string" || !FAKE_KINDS.includes(kind as FakeUpdateKind)) {
    return null;
  }
  const preset = kind as FakeUpdateKind;
  const defaults = {
    manifestSigned: preset !== "unsigned-manifest",
    signatureVerified: preset !== "unsigned-manifest" && preset !== "unverified-manifest",
    artifactSignatureVerified:
      preset !== "unsigned-manifest" &&
      preset !== "unverified-manifest" &&
      preset !== "unverified-artifact",
    platformVerificationAvailable: true,
  };
  const version =
    typeof raw.version === "string" && raw.version.trim() !== "" ? raw.version.trim() : "2.0.0";
  const feedUrl =
    typeof raw.feedUrl === "string" && raw.feedUrl.trim() !== ""
      ? raw.feedUrl.trim()
      : DEFAULT_FAKE_FEED_URL;
  const recorder =
    typeof raw.recorder === "string" && raw.recorder.trim() !== ""
      ? raw.recorder.trim()
      : undefined;
  const dialogChoice = raw.dialogChoice === "restart" ? "restart" : "later";
  const checkDelayMs =
    typeof raw.checkDelayMs === "number" &&
    Number.isFinite(raw.checkDelayMs) &&
    raw.checkDelayMs >= 0
      ? Math.floor(raw.checkDelayMs)
      : 0;
  const errorCode =
    typeof raw.errorCode === "string" && raw.errorCode.trim() !== ""
      ? raw.errorCode.trim()
      : "ENOTFOUND";
  const errorMessage =
    typeof raw.errorMessage === "string" && raw.errorMessage.trim() !== ""
      ? raw.errorMessage.trim()
      : "getaddrinfo ENOTFOUND updates.example.invalid";
  return {
    kind: preset,
    version,
    manifestSigned: booleanField(raw, "manifestSigned", defaults.manifestSigned),
    signatureVerified: booleanField(raw, "signatureVerified", defaults.signatureVerified),
    artifactSignatureVerified: booleanField(
      raw,
      "artifactSignatureVerified",
      defaults.artifactSignatureVerified,
    ),
    platformVerificationAvailable: booleanField(
      raw,
      "platformVerificationAvailable",
      defaults.platformVerificationAvailable,
    ),
    dialogChoice,
    feedUrl,
    ...(recorder === undefined ? {} : { recorder }),
    checkDelayMs,
    errorCode,
    errorMessage,
  };
}

export function loadFakeUpdateConfig(path: string): FakeUpdateConfig {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  const config = parseFakeUpdateConfig(parsed);
  if (config === null) {
    throw new Error("invalid fake update provider configuration");
  }
  return config;
}

function record(recorderPath: string | undefined, event: Record<string, unknown>): void {
  if (recorderPath === undefined) {
    return;
  }
  try {
    appendFileSync(recorderPath, `${JSON.stringify(event)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  } catch {
    // Test recording must never affect the app lifecycle.
  }
}

export interface FakeUpdateProviderOptions {
  readonly config: FakeUpdateConfig;
  readonly recorderPath?: string;
  readonly onQuitAndInstall?: () => void;
}

export class FakeUpdateProvider implements UpdateProvider {
  private readonly config: FakeUpdateConfig;
  private readonly recorderPath: string | undefined;
  private readonly onQuitAndInstall: (() => void) | undefined;
  private readonly listeners = new Set<(event: UpdateProviderEvent) => void>();
  private updateAvailable = false;

  constructor(options: FakeUpdateProviderOptions) {
    this.config = options.config;
    this.recorderPath = options.recorderPath ?? options.config.recorder;
    this.onQuitAndInstall = options.onQuitAndInstall;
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

  async checkForUpdates(options: { automatic: boolean }): Promise<void> {
    record(this.recorderPath, {
      type: "check",
      automatic: options.automatic,
      request: createGenericUpdateRequest(this.config.feedUrl),
    });
    if (this.config.checkDelayMs > 0) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, this.config.checkDelayMs);
      });
    }
    switch (this.config.kind) {
      case "offline":
        this.updateAvailable = false;
        this.emit({
          type: "error",
          code: this.config.errorCode,
          message: this.config.errorMessage,
        });
        return;
      case "not-available":
        this.updateAvailable = false;
        this.emit({ type: "not-available" });
        return;
      default:
        this.updateAvailable = true;
        this.emit({
          type: "update-available",
          version: this.config.version,
          manifestSigned: this.config.manifestSigned,
          manifestSignatureVerified: this.config.signatureVerified,
          platformVerificationAvailable: this.config.platformVerificationAvailable,
        });
    }
  }

  async downloadUpdate(): Promise<void> {
    if (!this.updateAvailable) {
      this.emit({
        type: "error",
        code: "ERR_UPDATER_NOT_CHECKED",
        message: "No update is available to download.",
      });
      return;
    }
    record(this.recorderPath, { type: "download", version: this.config.version });
    this.emit({
      type: "update-downloaded",
      version: this.config.version,
      manifestSigned: this.config.manifestSigned,
      manifestSignatureVerified: this.config.signatureVerified,
      platformVerificationAvailable: this.config.platformVerificationAvailable,
      artifactSignatureVerified: this.config.artifactSignatureVerified,
    });
  }

  quitAndInstall(): void {
    record(this.recorderPath, { type: "quit-and-install", version: this.config.version });
    this.onQuitAndInstall?.();
  }
}

export class DisabledUpdateProvider implements UpdateProvider {
  onEvent(): () => void {
    return () => {};
  }

  async checkForUpdates(): Promise<void> {}

  async downloadUpdate(): Promise<void> {}

  quitAndInstall(): void {}
}
