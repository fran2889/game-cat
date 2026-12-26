import {
  evaluateUpdateDownload,
  evaluateUpdateDownloaded,
  sanitizeUpdateErrorMessage,
  type SafeUpdateError,
  type UpdateMode,
  type UpdatePolicyResult,
  type UpdateVerificationEvidence,
} from "./update-policy.ts";
import type { UpdatePreferences } from "./update-preferences.ts";

export interface GenericUpdateRequest {
  readonly method: "GET";
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: null;
}

/**
 * Descriptor for the only network request the update path may make: a plain
 * generic-feed GET with no Library, Steam account, API key, or custom body.
 */
export function createGenericUpdateRequest(feedUrl: string): GenericUpdateRequest {
  return {
    method: "GET",
    url: feedUrl,
    headers: { accept: "*/*" },
    body: null,
  };
}

export type UpdateProviderEvent =
  | { readonly type: "not-available"; readonly version?: string }
  | { readonly type: "disabled"; readonly reason?: string }
  | ({ readonly type: "update-available"; readonly version: string } & UpdateVerificationEvidence)
  | ({
      readonly type: "update-downloaded";
      readonly version: string;
      readonly artifactSignatureVerified: boolean;
    } & UpdateVerificationEvidence)
  | { readonly type: "error"; readonly code?: string; readonly message: string };

export interface UpdateProvider {
  onEvent(listener: (event: UpdateProviderEvent) => void): () => void;
  checkForUpdates(options: { automatic: boolean }): Promise<void>;
  downloadUpdate(): Promise<void>;
  quitAndInstall(): void;
}

export type UpdateLogEvent =
  | {
      readonly event: "update-check-skipped";
      readonly reason: string;
      readonly automatic?: boolean;
    }
  | { readonly event: "update-check-started"; readonly automatic: boolean }
  | { readonly event: "update-not-available"; readonly automatic?: boolean }
  | { readonly event: "update-available"; readonly version: string }
  | { readonly event: "update-downloaded"; readonly version: string }
  | {
      readonly event: "update-refused";
      readonly code: string;
      readonly message: string;
      readonly version?: string;
    }
  | { readonly event: "update-prompt"; readonly version: string }
  | {
      readonly event: "update-choice";
      readonly version: string;
      readonly choice: "restart" | "later";
    }
  | { readonly event: "update-later"; readonly version: string }
  | { readonly event: "update-restart-requested"; readonly version: string }
  | { readonly event: "update-installing"; readonly version: string }
  | { readonly event: "update-error"; readonly code?: string; readonly message: string }
  | { readonly event: "update-preference"; readonly automaticUpdateChecks: boolean };

export type UpdateCheckOutcome =
  "started" | "disabled-by-mode" | "disabled-by-preference" | "already-checking";

export interface UpdateControllerOptions {
  readonly mode: UpdateMode;
  readonly provider: UpdateProvider;
  readonly preferences: UpdatePreferences;
  readonly savePreferences: (preferences: UpdatePreferences) => void;
  readonly presentPrompt: (info: { version: string }) => Promise<"restart" | "later">;
  readonly prepareRestart: () => Promise<void>;
  readonly onRestartFailure?: (error: SafeUpdateError) => void;
  readonly log: (event: UpdateLogEvent) => void;
}

export class UpdateController {
  readonly mode: UpdateMode;
  private readonly provider: UpdateProvider;
  private readonly savePreferences: (preferences: UpdatePreferences) => void;
  private readonly presentPrompt: (info: { version: string }) => Promise<"restart" | "later">;
  private readonly prepareRestart: () => Promise<void>;
  private readonly onRestartFailure: ((error: SafeUpdateError) => void) | undefined;
  private readonly logEvent: (event: UpdateLogEvent) => void;
  private preferences: UpdatePreferences;
  private checking = false;
  private downloading = false;
  private prompting = false;
  private restartPrepared = false;
  private restartFailureReported = false;
  private readonly unsubscribe: () => void;

  constructor(options: UpdateControllerOptions) {
    this.mode = options.mode;
    this.provider = options.provider;
    this.preferences = options.preferences;
    this.savePreferences = options.savePreferences;
    this.presentPrompt = options.presentPrompt;
    this.prepareRestart = options.prepareRestart;
    this.onRestartFailure = options.onRestartFailure;
    this.logEvent = options.log;
    this.unsubscribe = this.provider.onEvent((event) => {
      this.handleProviderEvent(event);
    });
  }

  get automaticUpdateChecks(): boolean {
    return this.preferences.automaticUpdateChecks;
  }

  dispose(): void {
    this.unsubscribe();
  }

  setAutomaticUpdateChecks(enabled: boolean): void {
    const next: UpdatePreferences = { automaticUpdateChecks: enabled };
    this.preferences = next;
    try {
      this.savePreferences(next);
    } catch (error) {
      this.logError(error);
    }
    this.logEvent({ event: "update-preference", automaticUpdateChecks: enabled });
  }

  async checkNow(options: { automatic: boolean }): Promise<UpdateCheckOutcome> {
    if (this.mode === "disabled") {
      this.logEvent({
        event: "update-check-skipped",
        reason: "updates-disabled",
        automatic: options.automatic,
      });
      return "disabled-by-mode";
    }
    if (!this.preferences.automaticUpdateChecks) {
      this.logEvent({
        event: "update-check-skipped",
        reason: "disabled-by-preference",
        automatic: options.automatic,
      });
      return "disabled-by-preference";
    }
    if (this.checking) {
      this.logEvent({
        event: "update-check-skipped",
        reason: "already-checking",
        automatic: options.automatic,
      });
      return "already-checking";
    }
    this.checking = true;
    this.logEvent({ event: "update-check-started", automatic: options.automatic });
    try {
      await this.provider.checkForUpdates({ automatic: options.automatic });
    } catch (error) {
      this.logError(error);
    } finally {
      this.checking = false;
    }
    return "started";
  }

  private handleProviderEvent(event: UpdateProviderEvent): void {
    switch (event.type) {
      case "not-available":
        this.logEvent({ event: "update-not-available" });
        return;
      case "disabled":
        this.logEvent({
          event: "update-check-skipped",
          reason: event.reason ?? "provider-disabled",
        });
        return;
      case "error": {
        const safe = sanitizeUpdateErrorMessage({
          ...(event.code === undefined ? {} : { code: event.code }),
          message: event.message,
        });
        this.logSafeErrorEvent(safe);
        this.reportRestartFailure(safe);
        return;
      }
      case "update-available":
        this.handleUpdateAvailable(event);
        return;
      case "update-downloaded":
        void this.handleUpdateDownloaded(event);
        return;
      default:
        return;
    }
  }

  private allowUpdateEvent(version: string, policy: UpdatePolicyResult): boolean {
    if (!policy.allowed) {
      this.logEvent({
        event: "update-refused",
        code: policy.code,
        message: policy.message,
        version,
      });
      return false;
    }
    if (!this.preferences.automaticUpdateChecks) {
      this.logEvent({
        event: "update-check-skipped",
        reason: "disabled-by-preference",
      });
      return false;
    }
    return true;
  }

  private handleUpdateAvailable(
    event: Extract<UpdateProviderEvent, { type: "update-available" }>,
  ): void {
    if (!this.allowUpdateEvent(event.version, evaluateUpdateDownload(event))) {
      return;
    }
    if (this.downloading || this.prompting) {
      return;
    }
    this.downloading = true;
    this.logEvent({ event: "update-available", version: event.version });
    void this.provider
      .downloadUpdate()
      .catch((error: unknown) => {
        this.logError(error);
      })
      .finally(() => {
        this.downloading = false;
      });
  }

  private async handleUpdateDownloaded(
    event: Extract<UpdateProviderEvent, { type: "update-downloaded" }>,
  ): Promise<void> {
    if (!this.allowUpdateEvent(event.version, evaluateUpdateDownloaded(event))) {
      return;
    }
    if (this.prompting) {
      return;
    }
    this.prompting = true;
    try {
      this.logEvent({ event: "update-downloaded", version: event.version });
      this.logEvent({ event: "update-prompt", version: event.version });
      let choice: "restart" | "later" = "later";
      try {
        choice = await this.presentPrompt({ version: event.version });
      } catch (error) {
        this.logError(error);
        choice = "later";
      }
      this.logEvent({ event: "update-choice", version: event.version, choice });
      if (choice !== "restart") {
        this.logEvent({ event: "update-later", version: event.version });
        return;
      }
      this.logEvent({ event: "update-restart-requested", version: event.version });
      try {
        await this.prepareRestart();
      } catch (error) {
        this.logError(error);
        return;
      }
      this.restartPrepared = true;
      this.logEvent({ event: "update-installing", version: event.version });
      try {
        this.provider.quitAndInstall();
      } catch (error) {
        const safe = sanitizeUpdateErrorMessage(error);
        this.logSafeErrorEvent(safe);
        this.reportRestartFailure(safe);
      }
    } finally {
      this.prompting = false;
    }
  }

  private logSafeErrorEvent(safe: SafeUpdateError): void {
    this.logEvent({
      event: "update-error",
      ...(safe.code === undefined ? {} : { code: safe.code }),
      message: safe.message,
    });
  }

  private reportRestartFailure(safe: SafeUpdateError): void {
    if (!this.restartPrepared || this.restartFailureReported) {
      return;
    }
    this.restartFailureReported = true;
    this.onRestartFailure?.(safe);
  }

  private logError(error: unknown): void {
    this.logSafeErrorEvent(sanitizeUpdateErrorMessage(error));
  }
}
