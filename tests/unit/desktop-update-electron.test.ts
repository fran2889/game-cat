import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ElectronUpdateProvider,
  loadEmbeddedUpdatePolicy,
} from "../../desktop/src/update-electron.ts";
import type { UpdateProviderEvent } from "../../desktop/src/update-controller.ts";
import {
  signUpdateManifestInfo,
  type UpdateManifestInfo,
} from "../../desktop/src/update-manifest.ts";
import type { UpdateArtifactVerification } from "../../desktop/src/update-verify.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "steam-cat-electron-update-"));
  tempDirs.push(dir);
  return dir;
}

function makeKeyPair() {
  return generateKeyPairSync("ed25519", {
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
}

class FakeElectronUpdater {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  autoInstallEvent?: string;
  disableWebInstaller = false;
  requestHeaders: Record<string, string> | null = { authorization: "unexpected" };
  logger: unknown = console;
  checkResult: {
    isUpdateAvailable: boolean;
    updateInfo: unknown;
    cancellationToken?: unknown;
  } | null = null;
  checkCalls = 0;
  downloadCalls = 0;
  quitCalls = 0;
  checkError: unknown = null;
  downloadError: unknown = null;
  downloadResult: string[] = [];
  private listeners = new Map<string, Array<(...args: unknown[]) => void>>();

  computeFinalHeaders(headers: Record<string, unknown>): Record<string, unknown> {
    return headers;
  }

  async getOrCreateStagingUserId(): Promise<string> {
    return "original-staging-id";
  }

  on(event: string, listener: (...args: unknown[]) => void): this {
    const existing = this.listeners.get(event) ?? [];
    existing.push(listener);
    this.listeners.set(event, existing);
    return this;
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener(...args);
    }
  }

  async checkForUpdates() {
    this.checkCalls += 1;
    if (this.checkError !== null) {
      this.emit("error", this.checkError);
      throw this.checkError;
    }
    return this.checkResult;
  }

  async downloadUpdate() {
    this.downloadCalls += 1;
    if (this.downloadError !== null) {
      this.emit("error", this.downloadError);
      throw this.downloadError;
    }
    return this.downloadResult;
  }

  quitAndInstall(): void {
    this.quitCalls += 1;
  }
}

function signedManifest(
  keys: ReturnType<typeof makeKeyPair>,
  options: { artifactName?: string; bytes?: Buffer } = {},
): UpdateManifestInfo {
  const artifactName = options.artifactName ?? "steam-cat-2.0.0.AppImage";
  const bytes = options.bytes ?? Buffer.from("verified-update-binary");
  const sha512 = createHash("sha512").update(bytes).digest("base64");
  return signUpdateManifestInfo(
    {
      version: "2.0.0",
      files: [{ url: artifactName, sha512, size: bytes.byteLength }],
    },
    keys.privateKey,
  );
}

function writePolicy(
  dir: string,
  policy: {
    updateManifestSigned: boolean;
    updateManifestPublicKey: string | null;
    platformVerification: string;
  },
): string {
  const path = join(dir, "update-policy.json");
  writeFileSync(path, JSON.stringify({ schemaVersion: 1, ...policy }), { mode: 0o600 });
  return path;
}

function writeAppConfig(
  dir: string,
  options: { url?: string; publisherName?: string; fileName?: string } = {},
): string {
  const path = join(dir, options.fileName ?? "app-update.yml");
  const lines = [
    "provider: generic",
    `url: ${options.url ?? "https://updates.example.test/steam-cat"}`,
    ...(options.publisherName === undefined ? [] : [`publisherName: ${options.publisherName}`]),
  ];
  writeFileSync(path, `${lines.join("\n")}\n`, { mode: 0o600 });
  return path;
}

describe("electron-updater production adapter", () => {
  it("loads embedded policy fail-closed", () => {
    const dir = tempDir();
    const missing = loadEmbeddedUpdatePolicy(join(dir, "missing.json"));
    expect(missing.policy).toBeNull();
    expect(missing.error).toMatch(/missing/);
    const path = writePolicy(dir, {
      updateManifestSigned: false,
      updateManifestPublicKey: null,
      platformVerification: "none",
    });
    expect(loadEmbeddedUpdatePolicy(path).policy).toMatchObject({
      schemaVersion: 1,
      updateManifestSigned: false,
      platformVerification: "none",
    });
  });

  it("disables auto-download/auto-install-on-quit and strips staging headers", () => {
    const dir = tempDir();
    const policyPath = writePolicy(dir, {
      updateManifestSigned: false,
      updateManifestPublicKey: null,
      platformVerification: "none",
    });
    const updater = new FakeElectronUpdater();
    new ElectronUpdateProvider({
      policyPath,
      appUpdateConfigPath: join(dir, "app-update.yml"),
      updater: updater as never,
    });
    expect(updater.autoDownload).toBe(false);
    expect(updater.autoInstallOnAppQuit).toBe(false);
    expect(updater.disableWebInstaller).toBe(true);
    expect(updater.logger).toBeNull();
    expect(updater.requestHeaders).toBeNull();
    const updated = updater as unknown as {
      computeFinalHeaders: (headers: Record<string, unknown>) => Record<string, string>;
      getOrCreateStagingUserId: () => Promise<string>;
    };
    expect(updated.computeFinalHeaders({ "x-user-staging-id": "id", accept: "*/*" })).toEqual({
      accept: "*/*",
    });
    return expect(updated.getOrCreateStagingUserId()).resolves.toBe(
      "00000000-0000-4000-8000-000000000000",
    );
  });

  it("sets autoInstallEvent manual when the installed updater uses it", () => {
    const dir = tempDir();
    const policyPath = writePolicy(dir, {
      updateManifestSigned: false,
      updateManifestPublicKey: null,
      platformVerification: "none",
    });
    const updater = new FakeElectronUpdater();
    updater.autoInstallEvent = "onQuit";
    new ElectronUpdateProvider({
      policyPath,
      appUpdateConfigPath: join(dir, "app-update.yml"),
      updater: updater as never,
    });
    expect(updater.autoInstallEvent).toBe("manual");
  });

  it("refuses to check when the embedded policy has no signed-manifest key", async () => {
    const dir = tempDir();
    const policyPath = writePolicy(dir, {
      updateManifestSigned: false,
      updateManifestPublicKey: null,
      platformVerification: "none",
    });
    const updater = new FakeElectronUpdater();
    const provider = new ElectronUpdateProvider({
      policyPath,
      appUpdateConfigPath: join(dir, "app-update.yml"),
      updater: updater as never,
    });
    const events: UpdateProviderEvent[] = [];
    provider.onEvent((event) => events.push(event));
    await provider.checkForUpdates({ automatic: true });
    expect(updater.checkCalls).toBe(0);
    expect(events).toEqual([
      expect.objectContaining({ type: "error", code: "ERR_UPDATER_MANIFEST_NOT_SIGNED" }),
    ]);
  });

  it("rejects plaintext HTTP update feeds before contacting the updater", async () => {
    const dir = tempDir();
    const keys = makeKeyPair();
    const policyPath = writePolicy(dir, {
      updateManifestSigned: true,
      updateManifestPublicKey: keys.publicKey,
      platformVerification: "signed-manifest-sha512",
    });
    const updater = new FakeElectronUpdater();
    updater.checkResult = {
      isUpdateAvailable: true,
      updateInfo: signedManifest(keys),
    };
    const provider = new ElectronUpdateProvider({
      policyPath,
      appUpdateConfigPath: writeAppConfig(dir, { url: "http://127.0.0.1:8080/steam-cat" }),
      updater: updater as never,
    });
    const events: UpdateProviderEvent[] = [];
    provider.onEvent((event) => events.push(event));
    await provider.checkForUpdates({ automatic: true });
    expect(updater.checkCalls).toBe(0);
    expect(events).toEqual([
      expect.objectContaining({ type: "error", code: "ERR_UPDATER_FEED_URL_INVALID" }),
    ]);
  });

  it("verifies a signed manifest and the downloaded artifact digest", async () => {
    const dir = tempDir();
    const keys = makeKeyPair();
    const policyPath = writePolicy(dir, {
      updateManifestSigned: true,
      updateManifestPublicKey: keys.publicKey,
      platformVerification: "signed-manifest-sha512",
    });
    const artifactName = "steam-cat-2.0.0.AppImage";
    const artifactPath = join(dir, artifactName);
    const bytes = Buffer.from("verified-update-binary");
    writeFileSync(artifactPath, bytes);
    const updater = new FakeElectronUpdater();
    updater.checkResult = {
      isUpdateAvailable: true,
      updateInfo: signedManifest(keys, { artifactName, bytes }),
      cancellationToken: "token",
    };
    updater.downloadResult = [artifactPath];
    const provider = new ElectronUpdateProvider({
      policyPath,
      appUpdateConfigPath: writeAppConfig(dir),
      updater: updater as never,
    });
    const events: UpdateProviderEvent[] = [];
    provider.onEvent((event) => events.push(event));
    await provider.checkForUpdates({ automatic: true });
    expect(updater.checkCalls).toBe(1);
    expect(events).toEqual([
      {
        type: "update-available",
        version: "2.0.0",
        manifestSigned: true,
        manifestSignatureVerified: true,
        platformVerificationAvailable: true,
      },
    ]);
    await provider.downloadUpdate();
    expect(updater.downloadCalls).toBe(1);
    expect(events[1]).toEqual({
      type: "update-downloaded",
      version: "2.0.0",
      manifestSigned: true,
      manifestSignatureVerified: true,
      platformVerificationAvailable: true,
      artifactSignatureVerified: true,
    });
  });

  it("refuses a downloaded artifact whose SHA-512 does not match the signed manifest", async () => {
    const dir = tempDir();
    const keys = makeKeyPair();
    const policyPath = writePolicy(dir, {
      updateManifestSigned: true,
      updateManifestPublicKey: keys.publicKey,
      platformVerification: "signed-manifest-sha512",
    });
    const artifactName = "steam-cat-2.0.0.AppImage";
    const artifactPath = join(dir, artifactName);
    writeFileSync(artifactPath, "tampered-update-binary");
    const updater = new FakeElectronUpdater();
    updater.checkResult = {
      isUpdateAvailable: true,
      updateInfo: signedManifest(keys, { artifactName }),
    };
    updater.downloadResult = [artifactPath];
    const provider = new ElectronUpdateProvider({
      policyPath,
      appUpdateConfigPath: writeAppConfig(dir),
      updater: updater as never,
    });
    const events: UpdateProviderEvent[] = [];
    provider.onEvent((event) => events.push(event));
    await provider.checkForUpdates({ automatic: true });
    await provider.downloadUpdate();
    expect(events[1]).toMatchObject({
      type: "update-downloaded",
      artifactSignatureVerified: false,
    });
  });

  it("marks platform verification unavailable when the configured verifier cannot run", async () => {
    const dir = tempDir();
    const keys = makeKeyPair();
    const policyPath = writePolicy(dir, {
      updateManifestSigned: true,
      updateManifestPublicKey: keys.publicKey,
      platformVerification: "signed-manifest-sha512",
    });
    const artifactVerification: UpdateArtifactVerification = {
      isAvailable: () => false,
      verify: async () => ({ verified: false }),
    };
    const updater = new FakeElectronUpdater();
    updater.checkResult = {
      isUpdateAvailable: true,
      updateInfo: signedManifest(keys),
    };
    const provider = new ElectronUpdateProvider({
      policyPath,
      appUpdateConfigPath: writeAppConfig(dir),
      updater: updater as never,
      artifactVerification,
    });
    const events: UpdateProviderEvent[] = [];
    provider.onEvent((event) => events.push(event));
    await provider.checkForUpdates({ automatic: true });
    expect(events).toEqual([
      expect.objectContaining({
        type: "update-available",
        platformVerificationAvailable: false,
      }),
    ]);
  });

  it("marks a tampered manifest as unverified and hides errors safely", async () => {
    const dir = tempDir();
    const keys = makeKeyPair();
    const policyPath = writePolicy(dir, {
      updateManifestSigned: true,
      updateManifestPublicKey: keys.publicKey,
      platformVerification: "signed-manifest-sha512",
    });
    const appConfigPath = writeAppConfig(dir);
    const updater = new FakeElectronUpdater();
    const tampered = { ...signedManifest(keys), version: "9.9.9" };
    updater.checkResult = {
      isUpdateAvailable: true,
      updateInfo: tampered,
    };
    const provider = new ElectronUpdateProvider({
      policyPath,
      appUpdateConfigPath: appConfigPath,
      updater: updater as never,
    });
    const events: UpdateProviderEvent[] = [];
    provider.onEvent((event) => events.push(event));
    await provider.checkForUpdates({ automatic: true });
    expect(events).toEqual([
      expect.objectContaining({
        type: "update-available",
        manifestSigned: true,
        manifestSignatureVerified: false,
      }),
    ]);

    const offlineUpdater = new FakeElectronUpdater();
    offlineUpdater.checkError = Object.assign(new Error("offline\nstack details"), {
      code: "ENOTFOUND",
    });
    const offlineProvider = new ElectronUpdateProvider({
      policyPath,
      appUpdateConfigPath: appConfigPath,
      updater: offlineUpdater as never,
    });
    const offlineEvents: UpdateProviderEvent[] = [];
    offlineProvider.onEvent((event) => offlineEvents.push(event));
    await offlineProvider.checkForUpdates({ automatic: true });
    expect(offlineEvents).toEqual([{ type: "error", code: "ENOTFOUND", message: "offline" }]);
  });
});
