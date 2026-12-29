import { createHash, generateKeyPairSync } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import http from "node:http";
import https from "node:https";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { UpdateController, type UpdateLogEvent } from "../src/update-controller.ts";
import { ElectronUpdateProvider, type ElectronUpdaterLike } from "../src/update-electron.ts";
import { signUpdateManifestInfo, type UpdateManifestInfo } from "../src/update-manifest.ts";

const requireDesktop = createRequire(join(import.meta.dirname, "..", "package.json"));
const { AppImageUpdater } = requireDesktop("electron-updater/out/AppImageUpdater.js") as {
  AppImageUpdater: new (options: unknown, app: unknown) => RealElectronUpdater;
};
const { HttpExecutor, configureRequestOptions, configureRequestUrl } = requireDesktop(
  "builder-util-runtime",
) as {
  HttpExecutor: new () => HttpExecutorLike;
  configureRequestOptions: (options: Record<string, unknown>) => unknown;
  configureRequestUrl: (url: URL, options: Record<string, unknown>) => void;
};
const yaml = requireDesktop("js-yaml") as {
  load(text: string): unknown;
  dump(value: unknown): string;
};

interface RealElectronUpdater extends ElectronUpdaterLike {
  httpExecutor: HttpExecutorLike | null;
  disableDifferentialDownload: boolean;
  forceDevUpdateConfig: boolean;
  computeFinalHeaders(headers: Record<string, unknown>): Record<string, string>;
  getOrCreateStagingUserId(): Promise<string>;
}

interface CancellationTokenLike {
  createPromise<T>(
    executor: (
      resolve: (value: T) => void,
      reject: (error: unknown) => void,
      onCancel: (handler: () => void) => void,
    ) => void,
  ): Promise<T>;
}

interface HttpExecutorLike {
  createRequest(
    options: Record<string, unknown>,
    callback: (response: IncomingMessage) => void,
  ): unknown;
  doDownload(
    requestOptions: Record<string, unknown>,
    options: {
      destination: string | null;
      options: unknown;
      onCancel: (handler: () => void) => void;
      callback: (error: Error | null) => void;
      responseHandler: null;
    },
    redirectCount: number,
  ): void;
}

const tempDirs: string[] = [];
const servers: Array<{ close(callback?: () => void): void }> = [];
const previousAppImage = process.env.APPIMAGE;

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  if (previousAppImage === undefined) {
    delete process.env.APPIMAGE;
  } else {
    process.env.APPIMAGE = previousAppImage;
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "steam-cat-real-updater-"));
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

async function startFeed(artifactName: string, manifest: UpdateManifestInfo, artifact: Buffer) {
  const requests: RecordedRequest[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    requests.push({
      method: request.method ?? "GET",
      url: requestUrl,
      headers: request.headers,
    });
    if (requestUrl === "/latest-linux.yml") {
      response.writeHead(200, { "content-type": "text/yaml" });
      response.end(yaml.dump(manifest));
      return;
    }
    if (requestUrl === `/${artifactName}`) {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(artifact);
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
  return { baseUrl: `http://127.0.0.1:${address.port}`, requests };
}

class NodeHttpExecutor extends HttpExecutor {
  override createRequest(
    options: Record<string, unknown>,
    callback: (response: IncomingMessage) => void,
  ) {
    const transport = options.protocol === "http:" ? http : https;
    return transport.request(
      {
        protocol: options.protocol as string,
        hostname: options.hostname as string,
        port: options.port as string | number | undefined,
        path: options.path as string,
        method: (options.method as string | undefined) ?? "GET",
        headers: options.headers as Record<string, string> | undefined,
      },
      callback,
    );
  }

  download(
    url: URL,
    destination: string,
    options: { headers?: Record<string, string>; cancellationToken: CancellationTokenLike },
  ): Promise<string> {
    return options.cancellationToken.createPromise<string>((resolve, reject, onCancel) => {
      const requestOptions: Record<string, unknown> = {
        headers: options.headers,
        redirect: "manual",
      };
      configureRequestUrl(url, requestOptions);
      configureRequestOptions(requestOptions);
      this.doDownload(
        requestOptions,
        {
          destination,
          options,
          onCancel,
          callback: (error) => {
            if (error == null) {
              resolve(destination);
            } else {
              reject(error);
            }
          },
          responseHandler: null,
        },
        0,
      );
    });
  }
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

describe("production ElectronUpdateProvider with the real electron-updater classes", () => {
  it("checks, verifies, downloads, and prompts using the real updater and a loopback feed", async () => {
    const keys = makeKeyPair();
    const artifactName = "steam-cat-2.0.0-linux-x64.AppImage";
    const artifact = Buffer.from("real-updater-loopback-artifact");
    const sha512 = createHash("sha512").update(artifact).digest("base64");
    const manifest = signUpdateManifestInfo(
      {
        version: "2.0.0",
        files: [{ url: artifactName, sha512, size: artifact.byteLength }],
      },
      keys.privateKey,
    );
    const feed = await startFeed(artifactName, manifest, artifact);

    const dir = tempDir();
    const policyPath = join(dir, "update-policy.json");
    writeFileSync(
      policyPath,
      JSON.stringify({
        schemaVersion: 1,
        updateManifestSigned: true,
        updateManifestPublicKey: keys.publicKey,
        platformVerification: "signed-manifest-sha512",
      }),
      { mode: 0o600 },
    );
    // The provider validates this file for HTTPS-only feed URLs; the real
    // updater reads its own loopback feed configuration file below.
    const validatedConfigPath = join(dir, "app-update.yml");
    writeFileSync(validatedConfigPath, "provider: generic\nurl: https://updates.example.test\n", {
      mode: 0o600,
    });
    const updaterConfigPath = join(dir, "updater-feed.yml");
    writeFileSync(
      updaterConfigPath,
      [
        "provider: generic",
        `url: ${feed.baseUrl}`,
        "updaterCacheDirName: steam-cat-real-updater-test",
        "",
      ].join("\n"),
      { mode: 0o600 },
    );
    const userDataPath = join(dir, "user-data");
    const cachePath = join(dir, "cache");
    mkdirSync(userDataPath, { recursive: true });
    mkdirSync(cachePath, { recursive: true });
    const appImagePath = join(dir, "current.AppImage");
    writeFileSync(appImagePath, "current-appimage");
    process.env.APPIMAGE = appImagePath;

    const fakeApp = {
      version: "1.0.0",
      name: "steam-cat",
      isPackaged: true,
      appUpdateConfigPath: updaterConfigPath,
      userDataPath,
      baseCachePath: cachePath,
      whenReady: async () => {},
      quit: () => {},
      relaunch: () => {},
      onQuit: () => {},
    };
    const updater = new AppImageUpdater(undefined, fakeApp);
    updater.httpExecutor = new NodeHttpExecutor();
    updater.disableDifferentialDownload = true;
    updater.forceDevUpdateConfig = true;

    const provider = new ElectronUpdateProvider({
      policyPath,
      appUpdateConfigPath: validatedConfigPath,
      updater,
    });
    const logs: UpdateLogEvent[] = [];
    let prompts = 0;
    const controller = new UpdateController({
      mode: "real",
      provider,
      preferences: { automaticUpdateChecks: true },
      savePreferences: () => {},
      presentPrompt: async () => {
        prompts += 1;
        return "later";
      },
      prepareRestart: async () => {},
      log: (event) => logs.push(event),
    });
    try {
      expect(updater.autoDownload).toBe(false);
      expect(updater.autoInstallOnAppQuit).toBe(false);
      expect(updater.disableWebInstaller).toBe(true);
      expect(updater.requestHeaders).toBeNull();
      expect(updater.logger).not.toBe(console);
      expect(updater.computeFinalHeaders({ "x-user-staging-id": "id", accept: "*/*" })).toEqual({
        accept: "*/*",
      });
      await expect(updater.getOrCreateStagingUserId()).resolves.toBe(
        "00000000-0000-4000-8000-000000000000",
      );

      expect(await controller.checkNow({ automatic: true })).toBe("started");
      await waitFor(
        () => logs.find((event) => event.event === "update-prompt"),
        10_000,
        "update prompt after real updater download",
      );
      expect(prompts).toBe(1);
      expect(feed.requests.map((request) => `${request.method} ${request.url}`)).toEqual([
        "GET /latest-linux.yml",
        `GET /${artifactName}`,
      ]);
      for (const request of feed.requests) {
        expect(request.headers.authorization).toBeUndefined();
        expect(request.headers["x-user-staging-id"]).toBeUndefined();
      }
      expect(logs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ event: "update-available", version: "2.0.0" }),
          expect.objectContaining({ event: "update-downloaded", version: "2.0.0" }),
          expect.objectContaining({ event: "update-choice", choice: "later" }),
        ]),
      );
    } finally {
      controller.dispose();
    }
  });
});
