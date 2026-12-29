import { describe, expect, it } from "vitest";
import {
  UpdateController,
  createGenericUpdateRequest,
  type UpdateLogEvent,
  type UpdateProvider,
  type UpdateProviderEvent,
} from "../../desktop/src/update-controller.ts";

class FakeProvider implements UpdateProvider {
  readonly events: UpdateProviderEvent[] = [];
  readonly checkCalls: Array<{ automatic: boolean }> = [];
  readonly downloadCalls: number[] = [];
  readonly quitCalls: number[] = [];
  checkImpl: () => Promise<void> = async () => {};
  private listeners = new Set<(event: UpdateProviderEvent) => void>();

  onEvent(listener: (event: UpdateProviderEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event: UpdateProviderEvent): void {
    this.events.push(event);
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  async checkForUpdates(options: { automatic: boolean }): Promise<void> {
    this.checkCalls.push(options);
    await this.checkImpl();
  }

  async downloadUpdate(): Promise<void> {
    this.downloadCalls.push(Date.now());
  }

  quitAndInstall(): void {
    this.quitCalls.push(Date.now());
  }
}

async function flush(): Promise<void> {
  for (let index = 0; index < 6; index += 1) {
    await Promise.resolve();
  }
}

function setup(
  options: {
    mode?: "disabled" | "fake" | "real";
    automaticUpdateChecks?: boolean;
    promptChoice?: "restart" | "later";
    prepareRestart?: () => Promise<void>;
  } = {},
) {
  const provider = new FakeProvider();
  const logs: UpdateLogEvent[] = [];
  const saved: boolean[] = [];
  const promptCalls: string[] = [];
  const restartFailures: Array<{ code?: string; message: string }> = [];
  const order: string[] = [];
  const controller = new UpdateController({
    mode: options.mode ?? "fake",
    provider,
    preferences: { automaticUpdateChecks: options.automaticUpdateChecks ?? true },
    savePreferences: (preferences) => {
      saved.push(preferences.automaticUpdateChecks);
    },
    presentPrompt: async ({ version }) => {
      promptCalls.push(version);
      order.push("prompt");
      return options.promptChoice ?? "later";
    },
    prepareRestart: async () => {
      order.push("prepareRestart:start");
      if (options.prepareRestart !== undefined) {
        await options.prepareRestart();
      }
      order.push("prepareRestart:end");
    },
    onRestartFailure: (error) => {
      restartFailures.push(error);
    },
    log: (event) => logs.push(event),
  });
  return { provider, logs, saved, promptCalls, restartFailures, order, controller };
}

describe("desktop update controller", () => {
  it("respects disabled preferences for automatic and manual checks", async () => {
    const { controller, provider, logs } = setup({ automaticUpdateChecks: false });
    expect(await controller.checkNow({ automatic: true })).toBe("disabled-by-preference");
    expect(await controller.checkNow({ automatic: false })).toBe("disabled-by-preference");
    expect(provider.checkCalls).toEqual([]);
    expect(logs.filter((entry) => entry.event === "update-check-skipped")).toHaveLength(2);
  });

  it("performs no provider checks when the build mode is disabled", async () => {
    const { controller, provider, logs } = setup({ mode: "disabled" });
    expect(await controller.checkNow({ automatic: true })).toBe("disabled-by-mode");
    expect(await controller.checkNow({ automatic: false })).toBe("disabled-by-mode");
    expect(provider.checkCalls).toEqual([]);
    expect(logs.some((entry) => entry.event === "update-check-skipped")).toBe(true);
  });

  it("downloads an available signed update and leaves the app untouched when Later is chosen", async () => {
    const { controller, provider, logs, promptCalls, order } = setup({ promptChoice: "later" });
    expect(await controller.checkNow({ automatic: true })).toBe("started");
    expect(provider.checkCalls).toEqual([{ automatic: true }]);

    provider.emit({
      type: "update-available",
      version: "2.0.0",
      manifestSigned: true,
      manifestSignatureVerified: true,
      platformVerificationAvailable: true,
    });
    await flush();
    expect(provider.downloadCalls).toHaveLength(1);

    provider.emit({
      type: "update-downloaded",
      version: "2.0.0",
      manifestSigned: true,
      manifestSignatureVerified: true,
      platformVerificationAvailable: true,
      artifactSignatureVerified: true,
    });
    await flush();
    expect(promptCalls).toEqual(["2.0.0"]);
    expect(order).toEqual(["prompt"]);
    expect(provider.quitCalls).toEqual([]);
    expect(logs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ event: "update-check-started", automatic: true }),
        expect.objectContaining({ event: "update-available", version: "2.0.0" }),
        expect.objectContaining({ event: "update-downloaded", version: "2.0.0" }),
        expect.objectContaining({ event: "update-choice", version: "2.0.0", choice: "later" }),
        expect.objectContaining({ event: "update-later", version: "2.0.0" }),
      ]),
    );
  });

  it("gracefully prepares shutdown before quitAndInstall when Restart now is chosen", async () => {
    const { controller, provider, order, promptCalls } = setup({ promptChoice: "restart" });
    provider.quitAndInstall = () => {
      order.push("quitAndInstall");
    };
    await controller.checkNow({ automatic: true });
    provider.emit({
      type: "update-available",
      version: "2.0.0",
      manifestSigned: true,
      manifestSignatureVerified: true,
      platformVerificationAvailable: true,
    });
    provider.emit({
      type: "update-downloaded",
      version: "2.0.0",
      manifestSigned: true,
      manifestSignatureVerified: true,
      platformVerificationAvailable: true,
      artifactSignatureVerified: true,
    });
    await flush();
    expect(promptCalls).toEqual(["2.0.0"]);
    expect(order).toEqual([
      "prompt",
      "prepareRestart:start",
      "prepareRestart:end",
      "quitAndInstall",
    ]);
  });

  it("reports an install failure after restart preparation exactly once", async () => {
    const { controller, provider, restartFailures, order } = setup({ promptChoice: "restart" });
    provider.quitAndInstall = () => {
      order.push("quitAndInstall:failed");
      provider.emit({
        type: "error",
        code: "ERR_UPDATER_INSTALL_FAILED",
        message: "simulated install failure",
      });
    };
    await controller.checkNow({ automatic: true });
    provider.emit({
      type: "update-available",
      version: "2.0.0",
      manifestSigned: true,
      manifestSignatureVerified: true,
      platformVerificationAvailable: true,
    });
    provider.emit({
      type: "update-downloaded",
      version: "2.0.0",
      manifestSigned: true,
      manifestSignatureVerified: true,
      platformVerificationAvailable: true,
      artifactSignatureVerified: true,
    });
    await flush();
    expect(order).toEqual([
      "prompt",
      "prepareRestart:start",
      "prepareRestart:end",
      "quitAndInstall:failed",
    ]);
    expect(restartFailures).toEqual([
      { code: "ERR_UPDATER_INSTALL_FAILED", message: "simulated install failure" },
    ]);
    provider.emit({
      type: "error",
      code: "ERR_UPDATER_INSTALL_FAILED",
      message: "second error after failure",
    });
    expect(restartFailures).toEqual([
      { code: "ERR_UPDATER_INSTALL_FAILED", message: "simulated install failure" },
    ]);
  });

  it("does not report pre-restart check errors as restart failures", async () => {
    const { controller, provider, restartFailures } = setup();
    await controller.checkNow({ automatic: true });
    provider.emit({ type: "error", code: "ENOTFOUND", message: "offline before restart" });
    expect(restartFailures).toEqual([]);
  });

  it.each([
    [
      "unsigned manifest",
      {
        manifestSigned: false,
        manifestSignatureVerified: false,
        platformVerificationAvailable: true,
      },
      "ERR_UPDATER_MANIFEST_NOT_SIGNED",
    ],
    [
      "unverified manifest signature",
      {
        manifestSigned: true,
        manifestSignatureVerified: false,
        platformVerificationAvailable: true,
      },
      "ERR_UPDATER_MANIFEST_SIGNATURE_INVALID",
    ],
    [
      "unavailable platform verification",
      {
        manifestSigned: true,
        manifestSignatureVerified: true,
        platformVerificationAvailable: false,
      },
      "ERR_UPDATER_PLATFORM_VERIFICATION_UNAVAILABLE",
    ],
  ])("refuses %s before downloading anything", async (_label, evidence, code) => {
    const { controller, provider, logs, promptCalls } = setup();
    await controller.checkNow({ automatic: true });
    provider.emit({ type: "update-available", version: "2.0.0", ...evidence });
    await flush();
    expect(provider.downloadCalls).toEqual([]);
    expect(promptCalls).toEqual([]);
    expect(logs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ event: "update-refused", code, version: "2.0.0" }),
      ]),
    );
  });

  it("refuses a downloaded artifact whose signature is unverified", async () => {
    const { controller, provider, logs, promptCalls, order } = setup({ promptChoice: "restart" });
    await controller.checkNow({ automatic: true });
    provider.emit({
      type: "update-available",
      version: "2.0.0",
      manifestSigned: true,
      manifestSignatureVerified: true,
      platformVerificationAvailable: true,
    });
    await flush();
    provider.emit({
      type: "update-downloaded",
      version: "2.0.0",
      manifestSigned: true,
      manifestSignatureVerified: true,
      platformVerificationAvailable: true,
      artifactSignatureVerified: false,
    });
    await flush();
    expect(promptCalls).toEqual([]);
    expect(order).toEqual([]);
    expect(provider.quitCalls).toEqual([]);
    expect(logs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event: "update-refused",
          code: "ERR_UPDATER_ARTIFACT_SIGNATURE_UNVERIFIED",
          version: "2.0.0",
        }),
      ]),
    );
  });

  it("logs offline and provider errors safely without throwing or prompting", async () => {
    const offline = setup();
    await offline.controller.checkNow({ automatic: true });
    offline.provider.emit({
      type: "error",
      code: "ENOTFOUND",
      message: "getaddrinfo ENOTFOUND updates.example.test",
    });
    await flush();
    expect(offline.promptCalls).toEqual([]);
    expect(offline.provider.downloadCalls).toEqual([]);
    expect(offline.logs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event: "update-error",
          code: "ENOTFOUND",
          message: "getaddrinfo ENOTFOUND updates.example.test",
        }),
      ]),
    );

    const rejected = setup();
    rejected.provider.checkImpl = async () => {
      throw Object.assign(new Error("network unavailable\nwith details"), { code: "ECONNREFUSED" });
    };
    expect(await rejected.controller.checkNow({ automatic: true })).toBe("started");
    await flush();
    expect(rejected.logs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event: "update-error",
          code: "ECONNREFUSED",
          message: "network unavailable",
        }),
      ]),
    );
  });

  it("persists preference toggles and exposes the current value", () => {
    const { controller, saved } = setup({ automaticUpdateChecks: true });
    expect(controller.automaticUpdateChecks).toBe(true);
    controller.setAutomaticUpdateChecks(false);
    expect(controller.automaticUpdateChecks).toBe(false);
    expect(saved).toEqual([false]);
    controller.setAutomaticUpdateChecks(true);
    expect(controller.automaticUpdateChecks).toBe(true);
    expect(saved).toEqual([false, true]);
  });

  it("passes manual checks through and prevents overlapping checks", async () => {
    const { controller, provider } = setup();
    let release: (() => void) | undefined;
    provider.checkImpl = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    const first = controller.checkNow({ automatic: false });
    expect(await controller.checkNow({ automatic: true })).toBe("already-checking");
    release?.();
    expect(await first).toBe("started");
    expect(provider.checkCalls).toEqual([{ automatic: false }]);
  });

  it("builds a generic feed GET request descriptor with no user data, headers, or body", () => {
    const request = createGenericUpdateRequest("https://updates.example.test/steam-cat");
    expect(request).toEqual({
      method: "GET",
      url: "https://updates.example.test/steam-cat",
      headers: { accept: "*/*" },
      body: null,
    });
    expect(Object.keys(request).sort()).toEqual(["body", "headers", "method", "url"]);
  });
});
