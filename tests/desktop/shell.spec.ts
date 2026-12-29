import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DESKTOP_APP_DIR,
  desktopEnv,
  electronExecutable,
  makeDesktopFixture,
  packageVersion,
  ROOT,
} from "./fixture.ts";

async function waitForPidExit(pid: number, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") {
        return true;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

test("desktop shell opens the Library from a Steam fixture and quits cleanly", async () => {
  const fixture = makeDesktopFixture();
  let electronApp: ElectronApplication | undefined;
  try {
    electronApp = await electron.launch({
      executablePath: electronExecutable(),
      args: [DESKTOP_APP_DIR, "--data-dir", fixture.dataDir],
      env: desktopEnv(fixture.steam.root, {
        XDG_CONFIG_HOME: fixture.profileDir,
        STEAM_CAT_DESKTOP_TEST_EXTERNAL_OPEN_LOG: fixture.externalOpenLog,
      }),
    });

    const externalRequests: string[] = [];
    await electronApp.context().route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === "127.0.0.1") {
        await route.continue();
        return;
      }
      externalRequests.push(route.request().url());
      await route.abort();
    });

    const page = await electronApp.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    const appUrl = new URL(page.url());
    expect(appUrl.protocol).toBe("http:");
    expect(appUrl.hostname).toBe("127.0.0.1");
    expect(appUrl.port).not.toBe("");
    expect(appUrl.port).not.toBe("4780");
    const origin = appUrl.origin;

    const statusResponse = await fetch(`${origin}/api/status`);
    expect(statusResponse.status).toBe(200);
    const status = (await statusResponse.json()) as {
      data: { app: { version: string }; steam: { root: string | null } };
    };
    expect(status.data.app.version).toBe(packageVersion());
    expect(status.data.steam.root).toBe(fixture.steam.root);

    // Scan the synthetic Steam fixture through the desktop server's own
    // loopback API, then render the existing Library and Game detail.
    const scan = await fetch(`${origin}/api/refresh`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scope: "library" }),
    });
    expect(scan.status).toBe(202);
    await expect
      .poll(
        async () => {
          const response = await fetch(`${origin}/api/games?search=Portal%202`);
          const body = (await response.json()) as { data: unknown[] };
          return body.data.length;
        },
        { timeout: 15_000 },
      )
      .toBe(1);

    await page.reload();
    const card = page.locator(".game-card").filter({ hasText: "Portal 2" });
    await expect(card).toBeVisible();

    const rendererGlobals = await page.evaluate(async () => {
      const candidate = window as unknown as Record<string, unknown>;
      let fileFetchBlocked = false;
      try {
        const response = await fetch("file:///etc/passwd");
        fileFetchBlocked = !response.ok;
      } catch {
        fileFetchBlocked = true;
      }
      return {
        require: typeof candidate.require,
        process: typeof candidate.process,
        module: typeof candidate.module,
        exports: typeof candidate.exports,
        Buffer: typeof candidate.Buffer,
        global: typeof candidate.global,
        __dirname: typeof candidate.__dirname,
        __filename: typeof candidate.__filename,
        electron: typeof candidate.electron,
        fileFetchBlocked,
        origin: window.location.origin,
      };
    });
    expect(rendererGlobals).toEqual({
      require: "undefined",
      process: "undefined",
      module: "undefined",
      exports: "undefined",
      Buffer: "undefined",
      global: "undefined",
      __dirname: "undefined",
      __filename: "undefined",
      electron: "undefined",
      fileFetchBlocked: true,
      origin,
    });

    const webPreferences = await electronApp.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      if (window === undefined) {
        return null;
      }
      const contents = window.webContents as unknown as {
        getLastWebPreferences: () => Record<string, unknown>;
      };
      const preferences = contents.getLastWebPreferences();
      return {
        contextIsolation: preferences.contextIsolation,
        sandbox: preferences.sandbox,
        nodeIntegration: preferences.nodeIntegration,
        nodeIntegrationInSubFrames: preferences.nodeIntegrationInSubFrames,
        nodeIntegrationInWorker: preferences.nodeIntegrationInWorker,
        preload: preferences.preload ?? null,
        webviewTag: preferences.webviewTag,
      };
    });
    expect(webPreferences).toEqual({
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      preload: null,
      webviewTag: false,
    });

    await card.locator("a.card-open").click();
    const detail = page.locator('[role="dialog"].detail-dialog');
    await expect(detail).toBeVisible();
    await expect(detail.getByRole("heading", { name: "Portal 2" })).toBeVisible();
    await expect(detail.getByText("Installed", { exact: true })).toBeVisible();
    await expect(detail.getByText("10 h 12 m")).toBeVisible();
    await expect(detail.getByText("612 minutes")).toBeVisible();

    const lockPath = join(fixture.dataDir, "steam-cat.lock");
    expect(existsSync(lockPath)).toBe(true);
    const lock = JSON.parse(readFileSync(lockPath, "utf8")) as { pid: number };
    expect(lock.pid).toBeGreaterThan(0);
    // The lock belongs to the utility process, not to the Electron main process.
    expect(lock.pid).not.toBe(electronApp.process().pid);

    const mainProcess = electronApp.process();
    const mainExit = new Promise<number | null>((resolve) => {
      mainProcess.once("exit", (code) => resolve(code));
    });
    await electronApp.close();
    electronApp = undefined;
    expect(await mainExit).toBe(0);
    expect(await waitForPidExit(lock.pid)).toBe(true);
    expect(existsSync(lockPath)).toBe(false);

    const log = readFileSync(join(fixture.dataDir, "logs", "steam-cat.log"), "utf8");
    expect(log).toContain("shutdown complete");
    expect(log).not.toContain("desktop-e2e-key");
    expect(log).not.toContain("account-under-test");
    expect(existsSync(join(fixture.dataDir, "steam-cat.sqlite"))).toBe(true);
    // Every non-loopback request (Library cover art only) was aborted at the
    // Electron context boundary; no metadata or update host was contacted.
    expect(externalRequests.length).toBeGreaterThan(0);
    expect(
      externalRequests.every((url) => new URL(url).hostname === "cdn.akamai.steamstatic.com"),
    ).toBe(true);
  } finally {
    if (electronApp !== undefined) {
      await electronApp.close().catch(() => {});
    }
    fixture.dispose();
  }
});

test("a structured startup failure exits non-zero without opening a window", async () => {
  const fixture = makeDesktopFixture();
  try {
    // Invalid config.json makes the v1 server throw CONFIG_INVALID before ready.
    const invalidDataDir = fixture.dataDir;
    writeFileSync(join(invalidDataDir, "config.json"), '{"unknownKey": true}\n', {
      mode: 0o600,
    });

    const result = await new Promise<{ code: number | null; output: string }>((resolve) => {
      const sandboxFlag = process.platform === "linux" ? ["--no-sandbox"] : [];
      const child = spawn(
        electronExecutable(),
        [...sandboxFlag, DESKTOP_APP_DIR, "--data-dir", invalidDataDir],
        {
          env: desktopEnv(fixture.steam.root, {
            XDG_CONFIG_HOME: fixture.profileDir,
            STEAM_CAT_DESKTOP_TEST_NO_DIALOG: "1",
            STEAM_CAT_DESKTOP_TEST_EXTERNAL_OPEN_LOG: fixture.externalOpenLog,
          }),
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let output = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        output += chunk.toString();
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        output += chunk.toString();
      });
      child.once("exit", (code) => resolve({ code, output }));
    });

    expect(result.code).not.toBe(0);
    expect(result.output).toContain("CONFIG_INVALID");
    expect(result.output).toContain("unknownKey");
    expect(existsSync(join(invalidDataDir, "steam-cat.lock"))).toBe(false);
    expect(existsSync(join(ROOT, "desktop", "build", "app", "package.json"))).toBe(true);
  } finally {
    fixture.dispose();
  }
});
