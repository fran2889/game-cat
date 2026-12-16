import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { UpdateController, type UpdateLogEvent } from "../../desktop/src/update-controller.ts";
import { ElectronUpdateProvider } from "../../desktop/src/update-electron.ts";
import {
  signUpdateManifestInfo,
  type UpdateManifestInfo,
} from "../../desktop/src/update-manifest.ts";

const ROOT = resolve(import.meta.dirname, "..", "..");
const requireDesktop = createRequire(join(ROOT, "desktop", "package.json"));
const yaml = requireDesktop("js-yaml") as {
  load(text: string): unknown;
  dump(value: unknown): string;
};

const tempDirs: string[] = [];
const servers: Array<{ close(callback?: () => void): void }> = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "game-cat-update-feed-"));
  tempDirs.push(dir);
  return dir;
}

function makeKeyPair() {
  return generateKeyPairSync("ed25519", {
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
}

interface RecordedRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
}

interface LoopbackFeed {
  readonly baseUrl: string;
  readonly requests: RecordedRequest[];
  setArtifact(bytes: Buffer): void;
  setManifest(info: UpdateManifestInfo): void;
}

async function startFeed(
  artifactName: string,
  manifest: UpdateManifestInfo,
  artifact: Buffer,
): Promise<LoopbackFeed> {
  let currentManifest = manifest;
  let currentArtifact = artifact;
  const requests: RecordedRequest[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const requestUrl = request.url ?? "/";
    requests.push({
      method: request.method ?? "GET",
      url: requestUrl,
      headers: request.headers,
    });
    if (requestUrl === "/latest-linux.yml") {
      response.writeHead(200, { "content-type": "text/yaml" });
      response.end(yaml.dump(currentManifest));
      return;
    }
    if (requestUrl === `/${artifactName}`) {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(currentArtifact);
      return;
    }
    response.writeHead(404);
    response.end("not found");
  });
  servers.push(server);
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("loopback feed server did not expose a port");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    setArtifact(bytes) {
      currentArtifact = bytes;
    },
    setManifest(info) {
      currentManifest = info;
    },
  };
}

interface FeedUpdater {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  disableWebInstaller: boolean;
  requestHeaders: Record<string, string> | null;
  logger: unknown;
  downloadCalls: number;
  quitCalls: number;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  checkForUpdates(): Promise<{
    isUpdateAvailable: boolean;
    updateInfo: unknown;
  }>;
  downloadUpdate(): Promise<string[]>;
  quitAndInstall(): void;
}

function createFeedUpdater(feed: LoopbackFeed, artifactDir: string): FeedUpdater {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    disableWebInstaller: false,
    requestHeaders: { authorization: "unexpected" },
    logger: console,
    downloadCalls: 0,
    quitCalls: 0,
    on(event, listener) {
      const handlers = listeners.get(event) ?? [];
      handlers.push(listener);
      listeners.set(event, handlers);
      return this;
    },
    async checkForUpdates() {
      const response = await fetch(`${feed.baseUrl}/latest-linux.yml`);
      const info = yaml.load(await response.text()) as UpdateManifestInfo;
      return { isUpdateAvailable: true, updateInfo: info };
    },
    async downloadUpdate() {
      this.downloadCalls += 1;
      const infoResponse = await fetch(`${feed.baseUrl}/latest-linux.yml`);
      const info = yaml.load(await infoResponse.text()) as UpdateManifestInfo;
      const file = info.files[0]!;
      const artifactResponse = await fetch(`${feed.baseUrl}/${file.url}`);
      const bytes = Buffer.from(await artifactResponse.arrayBuffer());
      const path = join(artifactDir, basename(file.url));
      writeFileSync(path, bytes);
      return [path];
    },
    quitAndInstall() {
      this.quitCalls += 1;
    },
  };
}

async function waitFor<T>(
  condition: () => T | undefined,
  timeoutMs: number,
  label: string,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = condition();
    if (result !== undefined) {
      return result as NonNullable<T>;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 20));
  }
  throw new Error(`timed out waiting for ${label}`);
}

function setupScenario(feed: LoopbackFeed, manifest: UpdateManifestInfo, publicKey: string) {
  const dir = tempDir();
  const policyPath = join(dir, "update-policy.json");
  writeFileSync(
    policyPath,
    JSON.stringify({
      schemaVersion: 1,
      updateManifestSigned: true,
      updateManifestPublicKey: publicKey,
      platformVerification: "linux-signed-manifest-sha512",
    }),
    { mode: 0o600 },
  );
  const configPath = join(dir, "app-update.yml");
  writeFileSync(configPath, "provider: generic\nurl: https://updates.example.test/game-cat\n", {
    mode: 0o600,
  });
  const updater = createFeedUpdater(feed, dir);
  const provider = new ElectronUpdateProvider({
    policyPath,
    appUpdateConfigPath: configPath,
    platform: "linux",
    updater: updater as never,
  });
  const logs: UpdateLogEvent[] = [];
  let promptCount = 0;
  const controller = new UpdateController({
    mode: "real",
    provider,
    preferences: { automaticUpdateChecks: true },
    savePreferences: () => {},
    presentPrompt: async () => {
      promptCount += 1;
      return "later";
    },
    prepareRestart: async () => {},
    log: (event) => logs.push(event),
  });
  return { updater, controller, logs, promptCount: () => promptCount };
}

describe("production ElectronUpdateProvider against a loopback test feed", () => {
  it("fetches a signed manifest, downloads the artifact, verifies its SHA-512, and prompts", async () => {
    const keys = makeKeyPair();
    const artifactName = "game-cat-2.0.0-linux-x64.AppImage";
    const artifact = Buffer.from("loopback-update-artifact");
    const sha512 = createHash("sha512").update(artifact).digest("base64");
    const manifest = signUpdateManifestInfo(
      {
        version: "2.0.0",
        files: [{ url: artifactName, sha512, size: artifact.byteLength }],
      },
      keys.privateKey,
    );
    const feed = await startFeed(artifactName, manifest, artifact);
    const scenario = setupScenario(feed, manifest, keys.publicKey);
    try {
      expect(await scenario.controller.checkNow({ automatic: true })).toBe("started");
      await waitFor(
        () => scenario.logs.find((event) => event.event === "update-prompt"),
        10_000,
        "update prompt after verified download",
      );
      expect(scenario.promptCount()).toBe(1);
      expect(scenario.updater.downloadCalls).toBe(1);
      expect(scenario.updater.quitCalls).toBe(0);
      expect(feed.requests.map((request) => `${request.method} ${request.url}`)).toEqual([
        "GET /latest-linux.yml",
        "GET /latest-linux.yml",
        `GET /${artifactName}`,
      ]);
      for (const request of feed.requests) {
        expect(request.headers.authorization).toBeUndefined();
        expect(request.headers["x-user-staging-id"]).toBeUndefined();
        const serialized = JSON.stringify(request);
        for (const forbidden of [
          "desktop-e2e-key",
          "account-under-test",
          "steamApiKey",
          "smartCollections",
          "Portal 2",
        ]) {
          expect(serialized.toLowerCase()).not.toContain(forbidden.toLowerCase());
        }
      }
      expect(scenario.logs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ event: "update-available", version: "2.0.0" }),
          expect.objectContaining({ event: "update-downloaded", version: "2.0.0" }),
          expect.objectContaining({ event: "update-choice", choice: "later" }),
        ]),
      );
    } finally {
      scenario.controller.dispose();
    }
  });

  it("refuses a downloaded artifact that fails its signed SHA-512 before prompting", async () => {
    const keys = makeKeyPair();
    const artifactName = "game-cat-2.0.0-linux-x64.AppImage";
    const expected = Buffer.from("expected-update-artifact");
    const manifest = signUpdateManifestInfo(
      {
        version: "2.0.0",
        files: [
          {
            url: artifactName,
            sha512: createHash("sha512").update(expected).digest("base64"),
            size: expected.byteLength,
          },
        ],
      },
      keys.privateKey,
    );
    const feed = await startFeed(artifactName, manifest, Buffer.from("tampered-artifact"));
    const scenario = setupScenario(feed, manifest, keys.publicKey);
    try {
      await scenario.controller.checkNow({ automatic: true });
      const refusal = await waitFor(
        () =>
          scenario.logs.find(
            (event) =>
              event.event === "update-refused" &&
              event.code === "ERR_UPDATER_ARTIFACT_SIGNATURE_UNVERIFIED",
          ),
        10_000,
        "artifact refusal",
      );
      expect(refusal).toMatchObject({
        event: "update-refused",
        code: "ERR_UPDATER_ARTIFACT_SIGNATURE_UNVERIFIED",
      });
      expect(scenario.promptCount()).toBe(0);
      expect(scenario.updater.quitCalls).toBe(0);
      expect(feed.requests.map((request) => request.url)).toContain(`/${artifactName}`);
      expect(scenario.logs.some((event) => event.event === "update-prompt")).toBe(false);
    } finally {
      scenario.controller.dispose();
    }
  });

  it("refuses a tampered manifest served by the feed before downloading the artifact", async () => {
    const keys = makeKeyPair();
    const artifactName = "game-cat-2.0.0-linux-x64.AppImage";
    const artifact = Buffer.from("unused-artifact");
    const signed = signUpdateManifestInfo(
      {
        version: "2.0.0",
        files: [
          {
            url: artifactName,
            sha512: createHash("sha512").update(artifact).digest("base64"),
            size: artifact.byteLength,
          },
        ],
      },
      keys.privateKey,
    );
    const feed = await startFeed(artifactName, { ...signed, version: "9.9.9" }, artifact);
    const scenario = setupScenario(feed, signed, keys.publicKey);
    try {
      await scenario.controller.checkNow({ automatic: true });
      const refusal = await waitFor(
        () =>
          scenario.logs.find(
            (event) =>
              event.event === "update-refused" &&
              event.code === "ERR_UPDATER_MANIFEST_SIGNATURE_INVALID",
          ),
        10_000,
        "manifest refusal",
      );
      expect(refusal).toMatchObject({
        event: "update-refused",
        code: "ERR_UPDATER_MANIFEST_SIGNATURE_INVALID",
      });
      expect(scenario.updater.downloadCalls).toBe(0);
      expect(feed.requests.map((request) => request.url)).toEqual(["/latest-linux.yml"]);
      expect(scenario.promptCount()).toBe(0);
    } finally {
      scenario.controller.dispose();
    }
  });
});
