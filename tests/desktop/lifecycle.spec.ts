import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";
import BetterSqlite3 from "better-sqlite3";
import { spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  DESKTOP_APP_DIR,
  desktopEnv,
  electronExecutable,
  makeDesktopFixture,
  ROOT,
  type DesktopFixture,
} from "./fixture.ts";

interface RefreshRunLike {
  id: string;
  status: string;
  scope: string;
  mode: string | null;
  error: { code: string; message: string } | null;
}

interface LockInfo {
  pid: number;
  startedAt: string;
  dataDir?: string;
}

const tempDirs: string[] = [];
const children: ChildProcess[] = [];

test.afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function lockPath(dataDir: string): string {
  return join(dataDir, "steam-cat.lock");
}

function readLock(dataDir: string): { path: string; text: string; info: LockInfo } {
  const path = lockPath(dataDir);
  const text = readFileSync(path, "utf8");
  return { path, text, info: JSON.parse(text) as LockInfo };
}

function queryRows<T>(dataDir: string, sql: string, ...params: unknown[]): T[] {
  const database = new BetterSqlite3(join(dataDir, "steam-cat.sqlite"), { readonly: true });
  try {
    return database.prepare(sql).all(...params) as T[];
  } finally {
    database.close();
  }
}

function waitFor(
  condition: () => boolean | Promise<boolean>,
  timeoutMs: number,
  label: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolveWait, reject) => {
    const check = async (): Promise<void> => {
      try {
        if (await condition()) {
          resolveWait();
          return;
        }
      } catch {
        // Retry until the deadline: files and endpoints may be mid-write.
      }
      if (Date.now() >= deadline) {
        reject(new Error(`timed out waiting for ${label}`));
        return;
      }
      setTimeout(() => void check(), 50);
    };
    void check();
  });
}

function waitForPidExit(pid: number, timeoutMs = 10_000): Promise<boolean> {
  return new Promise((resolveExit) => {
    const deadline = Date.now() + timeoutMs;
    const check = (): void => {
      try {
        process.kill(pid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") {
          resolveExit(true);
          return;
        }
      }
      if (Date.now() >= deadline) {
        resolveExit(false);
        return;
      }
      setTimeout(check, 50);
    };
    check();
  });
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: () => string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message())), timeoutMs);
    }),
  ]).finally(() => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  });
}

async function apiJson<T>(
  url: string,
  init?: RequestInit,
): Promise<{ response: Response; body: T; text: string }> {
  const response = await fetch(url, init);
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`request to ${url} failed with ${response.status}: ${text}`);
  }
  return { response, body: JSON.parse(text) as T, text };
}

async function startRefresh(
  origin: string,
  body: { scope: string; mode?: string; appIds?: number[] },
): Promise<RefreshRunLike> {
  const { body: payload } = await apiJson<{ data: RefreshRunLike }>(`${origin}/api/refresh`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return payload.data;
}

async function waitForRunTerminal(
  origin: string,
  runId: string,
  timeoutMs = 15_000,
): Promise<RefreshRunLike> {
  let last: RefreshRunLike | undefined;
  await waitFor(
    async () => {
      const { body } = await apiJson<{ data: RefreshRunLike }>(`${origin}/api/refresh/${runId}`);
      last = body.data;
      return last.status !== "queued" && last.status !== "running";
    },
    timeoutMs,
    `refresh run ${runId} to finish`,
  );
  if (last === undefined) {
    throw new Error(`refresh run ${runId} did not resolve`);
  }
  return last;
}

function launchDesktop(
  args: readonly string[],
  env: Record<string, string>,
): Promise<ElectronApplication> {
  return electron.launch({
    executablePath: electronExecutable(),
    args: [DESKTOP_APP_DIR, ...args],
    env,
  });
}

async function blockExternal(app: ElectronApplication): Promise<string[]> {
  const externalRequests: string[] = [];
  await app.context().route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1") {
      await route.continue();
      return;
    }
    externalRequests.push(route.request().url());
    await route.abort();
  });
  return externalRequests;
}

function mainExit(app: ElectronApplication): Promise<number | null> {
  const mainProcess = app.process();
  if (mainProcess.exitCode !== null) {
    return Promise.resolve(mainProcess.exitCode);
  }
  return new Promise((resolveExit) => {
    mainProcess.once("exit", (code) => resolveExit(code));
  });
}

function findNamedFiles(root: string, names: readonly string[]): string[] {
  const result: string[] = [];
  if (!existsSync(root)) {
    return result;
  }
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (names.includes(entry.name)) {
        result.push(full);
      }
    }
  }
  return result;
}

interface CliServer {
  child: ChildProcess;
  url: Promise<string>;
  exit: Promise<number | null>;
  stop(): Promise<number | null>;
  stdout: () => string;
  stderr: () => string;
}

/** Start the built v1 CLI against a data directory; no key means no network work. */
function startCliServer(dataDir: string, steamRoot: string): CliServer {
  const child = spawn(
    process.execPath,
    [
      join(ROOT, "dist", "server", "cli.js"),
      "--data-dir",
      dataDir,
      "--port",
      "0",
      "--no-open",
      "--log-level",
      "error",
    ],
    { env: desktopEnv(steamRoot), stdio: ["ignore", "pipe", "pipe"] },
  );
  children.push(child);

  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  let settled = false;
  const url = new Promise<string>((resolveUrl, rejectUrl) => {
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill("SIGKILL");
        rejectUrl(new Error(`CLI did not print a URL:\n${stdout}\n${stderr}`));
      }
    }, 20_000);
    const check = (): void => {
      if (settled) {
        return;
      }
      const match = /http:\/\/127\.0\.0\.1:\d+\//.exec(stdout);
      if (match !== null) {
        settled = true;
        clearTimeout(timer);
        resolveUrl(match[0]!);
      }
    };
    child.stdout?.on("data", check);
    child.once("exit", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        rejectUrl(new Error(`CLI exited before readiness (${code}):\n${stdout}\n${stderr}`));
      }
    });
  });

  const exit = new Promise<number | null>((resolveExit) => {
    child.once("exit", (code) => resolveExit(code));
  });

  return {
    child,
    url,
    exit,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
      }
      return await exit;
    },
    stdout: () => stdout,
    stderr: () => stderr,
  };
}

async function seedCliLibrary(dataDir: string, steamRoot: string): Promise<void> {
  const cli = startCliServer(dataDir, steamRoot);
  try {
    const origin = new URL(await cli.url).origin;
    const run = await startRefresh(origin, { scope: "library" });
    const finished = await waitForRunTerminal(origin, run.id);
    expect(finished.status).toBe("succeeded");
    expect(await cli.stop()).toBe(0);
  } finally {
    if (cli.child.exitCode === null && cli.child.signalCode === null) {
      cli.child.kill("SIGKILL");
    }
  }
}

interface SpawnedDesktop {
  child: ChildProcess;
  exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  stdout: () => string;
  stderr: () => string;
  output: () => string;
}

function spawnDesktop(args: readonly string[], env: Record<string, string>): SpawnedDesktop {
  const sandboxFlag = process.platform === "linux" ? ["--no-sandbox"] : [];
  const child = spawn(electronExecutable(), [...sandboxFlag, DESKTOP_APP_DIR, ...args], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolveExit) => {
      child.once("exit", (code, signal) => resolveExit({ code, signal }));
    },
  );
  return {
    child,
    exit,
    stdout: () => stdout,
    stderr: () => stderr,
    output: () => `${stdout}${stderr}`,
  };
}

async function waitForSpawnExit(
  spawned: SpawnedDesktop,
  timeoutMs = 20_000,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return await withTimeout(
    spawned.exit,
    timeoutMs,
    () => `desktop did not exit: ${spawned.output()}`,
  );
}

function parseJsonLines(text: string): Array<Record<string, unknown>> {
  const records: Array<Record<string, unknown>> = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) {
      continue;
    }
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        records.push(parsed as Record<string, unknown>);
      }
    } catch {
      // Ignore non-JSON lines from Electron/Chromium stderr.
    }
  }
  return records;
}

function readStrictJsonl(path: string): Array<Record<string, unknown>> {
  const lines = readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "");
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

interface HangingRefreshSetup {
  fixture: DesktopFixture;
  markerPath: string;
  app: ElectronApplication;
  origin: string;
  libraryRunId: string;
  activeRunId: string;
  completedAppId: number;
  hangingAppId: number;
  lockPid: number;
}

/**
 * Launch the real desktop app with the deterministic offline Metadata seam,
 * scan the synthetic Library, and wait until a Metadata Fetch completed one
 * Game and is hanging on the next.
 */
async function startHangingRefresh(): Promise<HangingRefreshSetup> {
  const fixture = makeDesktopFixture();
  const markerPath = join(fixture.dataDir, "hang-marker.json");
  const app = await launchDesktop(["--data-dir", fixture.dataDir], {
    ...desktopEnv(fixture.steam.root, {
      XDG_CONFIG_HOME: fixture.profileDir,
      STEAM_CAT_DESKTOP_TEST_HANG_METADATA: markerPath,
    }),
  });
  try {
    await blockExternal(app);
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    const origin = new URL(page.url()).origin;

    const libraryRun = await startRefresh(origin, { scope: "library" });
    const libraryFinished = await waitForRunTerminal(origin, libraryRun.id);
    expect(libraryFinished.status).toBe("succeeded");
    const { body: games } = await apiJson<{ data: Array<{ appId: number }> }>(
      `${origin}/api/games`,
    );
    expect(games.data.map((game) => game.appId).sort((a, b) => a - b)).toEqual([570, 620]);

    const metadataRun = await startRefresh(origin, { scope: "metadata", mode: "fetch" });
    await waitFor(() => existsSync(markerPath), 15_000, "hanging metadata marker");
    const marker = JSON.parse(readFileSync(markerPath, "utf8")) as {
      completedAppId: number;
      hangingAppId: number;
    };
    expect(marker.completedAppId).not.toBe(marker.hangingAppId);
    expect(marker.completedAppId).toBe(570);
    expect(marker.hangingAppId).toBe(620);

    const { body: activeBody } = await apiJson<{ data: RefreshRunLike }>(
      `${origin}/api/refresh/${metadataRun.id}`,
    );
    expect(activeBody.data.status).toBe("running");

    const lock = readLock(fixture.dataDir);
    expect(lock.info.pid).toBeGreaterThan(0);
    expect(lock.info.pid).not.toBe(app.process().pid);

    return {
      fixture,
      markerPath,
      app,
      origin,
      libraryRunId: libraryRun.id,
      activeRunId: metadataRun.id,
      completedAppId: marker.completedAppId,
      hangingAppId: marker.hangingAppId,
      lockPid: lock.info.pid,
    };
  } catch (error) {
    await app.close().catch(() => {});
    fixture.dispose();
    throw error;
  }
}

test("desktop resolves the v1 OS-default data directory and never uses Electron userData", async () => {
  const fixture = makeDesktopFixture();
  const xdgDataHome = tempDir("steam-cat-xdg-data-");
  let app: ElectronApplication | undefined;
  try {
    app = await launchDesktop(
      [],
      desktopEnv(fixture.steam.root, {
        XDG_DATA_HOME: xdgDataHome,
        XDG_CONFIG_HOME: fixture.profileDir,
      }),
    );
    await blockExternal(app);
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    const origin = new URL(page.url()).origin;

    const { body } = await apiJson<{ data: { dataDir: string } }>(`${origin}/api/config`);
    const expected = join(xdgDataHome, "steam-cat");
    expect(body.data.dataDir).toBe(expected);

    const userData = await app.evaluate(({ app: electronApp }) => electronApp.getPath("userData"));
    expect(resolve(userData)).toBe(join(resolve(fixture.profileDir), "steam-cat-desktop"));
    expect(resolve(userData)).not.toBe(resolve(expected));
    expect(
      findNamedFiles(userData, ["steam-cat.sqlite", "steam-cat.lock", "steam-cat.log"]),
    ).toEqual([]);
    expect(
      findNamedFiles(fixture.profileDir, ["steam-cat.sqlite", "steam-cat.lock", "steam-cat.log"]),
    ).toEqual([]);

    expect(existsSync(join(expected, "config.json"))).toBe(true);
    expect(existsSync(join(expected, "steam-cat.sqlite"))).toBe(true);
    expect(existsSync(join(expected, "steam-cat.lock"))).toBe(true);
    expect(existsSync(join(expected, "logs", "steam-cat.log"))).toBe(true);
    const lock = readLock(expected);
    expect(lock.info.pid).toBeGreaterThan(0);

    const exit = mainExit(app);
    await app.close();
    app = undefined;
    expect(await exit).toBe(0);
    expect(existsSync(lockPath(expected))).toBe(false);
  } finally {
    if (app !== undefined) {
      await app.close().catch(() => {});
    }
    fixture.dispose();
  }
});

test("desktop honors STEAM_CAT_DATA_DIR when --data-dir is absent", async () => {
  const fixture = makeDesktopFixture();
  const envDataDir = tempDir("steam-cat-env-data-");
  const xdgDataHome = tempDir("steam-cat-xdg-unused-");
  let app: ElectronApplication | undefined;
  try {
    app = await launchDesktop(
      [],
      desktopEnv(fixture.steam.root, {
        STEAM_CAT_DATA_DIR: envDataDir,
        XDG_DATA_HOME: xdgDataHome,
        XDG_CONFIG_HOME: fixture.profileDir,
      }),
    );
    await blockExternal(app);
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    const origin = new URL(page.url()).origin;

    const { body } = await apiJson<{ data: { dataDir: string } }>(`${origin}/api/config`);
    expect(body.data.dataDir).toBe(resolve(envDataDir));
    expect(existsSync(join(xdgDataHome, "steam-cat"))).toBe(false);
    expect(existsSync(join(envDataDir, "steam-cat.lock"))).toBe(true);

    const exit = mainExit(app);
    await app.close();
    app = undefined;
    expect(await exit).toBe(0);
    expect(existsSync(lockPath(envDataDir))).toBe(false);
  } finally {
    if (app !== undefined) {
      await app.close().catch(() => {});
    }
    fixture.dispose();
  }
});

test("desktop --data-dir overrides STEAM_CAT_DATA_DIR and the OS default", async () => {
  const fixture = makeDesktopFixture();
  const explicitDir = tempDir("steam-cat-explicit-data-");
  const envDataDir = tempDir("steam-cat-env-unused-");
  const xdgDataHome = tempDir("steam-cat-xdg-unused-");
  let app: ElectronApplication | undefined;
  try {
    app = await launchDesktop(
      ["--data-dir", explicitDir],
      desktopEnv(fixture.steam.root, {
        STEAM_CAT_DATA_DIR: envDataDir,
        XDG_DATA_HOME: xdgDataHome,
        XDG_CONFIG_HOME: fixture.profileDir,
      }),
    );
    await blockExternal(app);
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    const origin = new URL(page.url()).origin;

    const { body } = await apiJson<{ data: { dataDir: string } }>(`${origin}/api/config`);
    expect(body.data.dataDir).toBe(resolve(explicitDir));
    expect(readdirSync(envDataDir)).toEqual([]);
    expect(existsSync(join(xdgDataHome, "steam-cat"))).toBe(false);
    expect(existsSync(join(explicitDir, "steam-cat.lock"))).toBe(true);

    const exit = mainExit(app);
    await app.close();
    app = undefined;
    expect(await exit).toBe(0);
    expect(existsSync(lockPath(explicitDir))).toBe(false);
  } finally {
    if (app !== undefined) {
      await app.close().catch(() => {});
    }
    fixture.dispose();
  }
});

test("CLI-created and desktop-used data directories open interchangeably without rewrite", async () => {
  const fixture = makeDesktopFixture();
  const sharedDataDir = tempDir("steam-cat-shared-data-");
  let app: ElectronApplication | undefined;
  try {
    await seedCliLibrary(sharedDataDir, fixture.steam.root);
    const configPath = join(sharedDataDir, "config.json");
    const beforeConfig = readFileSync(configPath, "utf8");
    const beforeMigrations = queryRows<{ version: number; name: string }>(
      sharedDataDir,
      "SELECT version, name FROM schema_migrations ORDER BY version",
    );
    expect(beforeMigrations.map((row) => row.version)).toEqual([1, 2]);
    expect(readdirSync(join(sharedDataDir, "backups"))).toEqual([]);

    app = await launchDesktop(["--data-dir", sharedDataDir], {
      ...desktopEnv(fixture.steam.root, { XDG_CONFIG_HOME: fixture.profileDir }),
    });
    await blockExternal(app);
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    const origin = new URL(page.url()).origin;

    const { body: configBody } = await apiJson<{
      data: { dataDir: string; steamApiKeySet: boolean; steamApiKeySource: string };
    }>(`${origin}/api/config`);
    expect(configBody.data).toMatchObject({
      dataDir: resolve(sharedDataDir),
      steamApiKeySet: false,
      steamApiKeySource: "none",
    });
    expect(readFileSync(configPath, "utf8")).toBe(beforeConfig);

    const { body: gamesBefore } = await apiJson<{ data: Array<{ name: string }> }>(
      `${origin}/api/games?search=Portal%202`,
    );
    expect(gamesBefore.data.map((game) => game.name)).toEqual(["Portal 2"]);

    const created = await fetch(`${origin}/api/smart-collections`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Desktop Shared", rules: [] }),
    });
    expect(created.status).toBe(201);

    const exit = mainExit(app);
    await app.close();
    app = undefined;
    expect(await exit).toBe(0);

    expect(readFileSync(configPath, "utf8")).toBe(beforeConfig);
    expect(
      queryRows<{ version: number; name: string }>(
        sharedDataDir,
        "SELECT version, name FROM schema_migrations ORDER BY version",
      ),
    ).toEqual(beforeMigrations);
    expect(readdirSync(join(sharedDataDir, "backups"))).toEqual([]);
    expect(existsSync(lockPath(sharedDataDir))).toBe(false);

    const cli = startCliServer(sharedDataDir, fixture.steam.root);
    try {
      const origin = new URL(await cli.url).origin;
      const { body: gamesAfter } = await apiJson<{ data: Array<{ name: string }> }>(
        `${origin}/api/games?search=Portal%202`,
      );
      expect(gamesAfter.data.map((game) => game.name)).toEqual(["Portal 2"]);
      const { body: collections } = await apiJson<{ data: Array<{ name: string }> }>(
        `${origin}/api/smart-collections`,
      );
      expect(collections.data.map((collection) => collection.name)).toContain("Desktop Shared");
      expect(await cli.stop()).toBe(0);
    } finally {
      if (cli.child.exitCode === null && cli.child.signalCode === null) {
        cli.child.kill("SIGKILL");
      }
    }
    expect(readFileSync(configPath, "utf8")).toBe(beforeConfig);
  } finally {
    if (app !== undefined) {
      await app.close().catch(() => {});
    }
    fixture.dispose();
  }
});

test("DATA_DIR_IN_STEAM exits non-zero with the structured code and creates nothing", async () => {
  const fixture = makeDesktopFixture();
  try {
    const dataDirInsideSteam = join(fixture.steam.root, "steam-cat-data");
    const desktop = spawnDesktop(["--data-dir", dataDirInsideSteam], {
      ...desktopEnv(fixture.steam.root, {
        STEAM_CAT_DESKTOP_TEST_NO_DIALOG: "1",
        XDG_CONFIG_HOME: fixture.profileDir,
      }),
    });
    const result = await waitForSpawnExit(desktop);

    expect(result.code).not.toBe(0);
    expect(desktop.output()).toContain("steam-cat: DATA_DIR_IN_STEAM:");
    expect(desktop.output()).toContain(fixture.steam.root);
    expect(existsSync(dataDirInsideSteam)).toBe(false);
    expect(existsSync(lockPath(dataDirInsideSteam))).toBe(false);
  } finally {
    fixture.dispose();
  }
});

test("DB_ACCOUNT_MISMATCH exits non-zero with the structured code and releases the lock", async () => {
  const fixture = makeDesktopFixture();
  const boundDataDir = tempDir("steam-cat-bound-data-");
  try {
    await seedCliLibrary(boundDataDir, fixture.steam.root);
    const bound = queryRows<{ steam_id64: string }>(
      boundDataDir,
      "SELECT steam_id64 FROM account_state WHERE singleton = 1",
    );
    expect(bound).toEqual([{ steam_id64: "76561198000000000" }]);

    const desktop = spawnDesktop(["--data-dir", boundDataDir], {
      ...desktopEnv(fixture.steam.root, {
        STEAM_CAT_STEAM_ID64: "76561198000000001",
        STEAM_CAT_DESKTOP_TEST_NO_DIALOG: "1",
        XDG_CONFIG_HOME: fixture.profileDir,
      }),
    });
    const result = await waitForSpawnExit(desktop);

    expect(result.code).not.toBe(0);
    expect(desktop.output()).toContain("steam-cat: DB_ACCOUNT_MISMATCH:");
    expect(desktop.output()).toContain("76561198000000000");
    expect(desktop.output()).toContain("76561198000000001");
    expect(existsSync(lockPath(boundDataDir))).toBe(false);
    expect(
      queryRows<{ steam_id64: string }>(
        boundDataDir,
        "SELECT steam_id64 FROM account_state WHERE singleton = 1",
      ),
    ).toEqual(bound);
  } finally {
    fixture.dispose();
  }
});

test("DB_MIGRATION_FAILED exits non-zero with the structured code and keeps the backup", async () => {
  const fixture = makeDesktopFixture();
  const dataDir = tempDir("steam-cat-migration-failed-");
  try {
    mkdirSync(join(dataDir, "backups"), { recursive: true, mode: 0o700 });
    const database = new BetterSqlite3(join(dataDir, "steam-cat.sqlite"));
    try {
      // A v1 database with a conflicting hltb_times table makes migration 2 fail.
      database.exec(`
        CREATE TABLE schema_migrations (
          version    INTEGER PRIMARY KEY,
          name       TEXT    NOT NULL,
          applied_at INTEGER NOT NULL
        );
        INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, 'initial', 1);
        PRAGMA user_version = 1;
        CREATE TABLE hltb_times (id INTEGER);
      `);
    } finally {
      database.close();
    }

    const desktop = spawnDesktop(["--data-dir", dataDir], {
      ...desktopEnv(fixture.steam.root, {
        STEAM_CAT_DESKTOP_TEST_NO_DIALOG: "1",
        XDG_CONFIG_HOME: fixture.profileDir,
      }),
    });
    const result = await waitForSpawnExit(desktop);

    expect(result.code).not.toBe(0);
    expect(desktop.output()).toContain("steam-cat: DB_MIGRATION_FAILED:");
    expect(desktop.output()).toMatch(/Migration 2/);
    expect(existsSync(lockPath(dataDir))).toBe(false);
    expect(
      readdirSync(join(dataDir, "backups")).some((name) =>
        /^steam-cat\.pre-v2-\d+\.sqlite$/.test(name),
      ),
    ).toBe(true);
    expect(
      queryRows<{ user_version: number }>(dataDir, "PRAGMA user_version").map(
        (row) => row.user_version,
      ),
    ).toEqual([1]);
  } finally {
    fixture.dispose();
  }
});

test("a second launch on the same data directory reports ALREADY_RUNNING with the owning PID and leaves the lock untouched", async () => {
  const fixture = makeDesktopFixture();
  let first: ElectronApplication | undefined;
  try {
    first = await launchDesktop(["--data-dir", fixture.dataDir], {
      ...desktopEnv(fixture.steam.root, { XDG_CONFIG_HOME: fixture.profileDir }),
    });
    await blockExternal(first);
    const page = await first.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    const origin = new URL(page.url()).origin;
    expect((await fetch(`${origin}/api/status`)).status).toBe(200);

    const lock = readLock(fixture.dataDir);
    expect(lock.info.pid).toBeGreaterThan(0);
    expect(lock.info.pid).not.toBe(first.process().pid);

    const secondProfile = tempDir("steam-cat-desktop-profile2-");
    const second = spawnDesktop(["--data-dir", fixture.dataDir], {
      ...desktopEnv(fixture.steam.root, {
        XDG_CONFIG_HOME: secondProfile,
        STEAM_CAT_DESKTOP_TEST_NO_DIALOG: "1",
      }),
    });
    const result = await waitForSpawnExit(second);

    expect(result.code).not.toBe(0);
    expect(second.output()).toContain("steam-cat: ALREADY_RUNNING:");
    expect(second.output()).toContain(`PID ${lock.info.pid}`);
    expect(second.output()).toContain(fixture.dataDir);
    expect(readFileSync(lockPath(fixture.dataDir), "utf8")).toBe(lock.text);
    expect((await fetch(`${origin}/api/status`)).status).toBe(200);
    expect(existsSync(lockPath(fixture.dataDir))).toBe(true);

    const exit = mainExit(first);
    await first.close();
    first = undefined;
    expect(await exit).toBe(0);
    expect(await waitForPidExit(lock.info.pid)).toBe(true);
    expect(existsSync(lockPath(fixture.dataDir))).toBe(false);
  } finally {
    if (first !== undefined) {
      await first.close().catch(() => {});
    }
    fixture.dispose();
  }
});

test("two launches with different data directories run concurrently on separate loopback ports", async () => {
  const fixture = makeDesktopFixture();
  const secondDataDir = tempDir("steam-cat-concurrent-data-");
  writeFileSync(
    join(secondDataDir, "config.json"),
    `${JSON.stringify({ steamApiKey: "desktop-e2e-key" })}\n`,
    { mode: 0o600 },
  );
  const secondProfile = tempDir("steam-cat-concurrent-profile-");
  const apps: ElectronApplication[] = [];
  try {
    const [first, second] = await Promise.all([
      launchDesktop(["--data-dir", fixture.dataDir], {
        ...desktopEnv(fixture.steam.root, { XDG_CONFIG_HOME: fixture.profileDir }),
      }),
      launchDesktop(["--data-dir", secondDataDir], {
        ...desktopEnv(fixture.steam.root, { XDG_CONFIG_HOME: secondProfile }),
      }),
    ]);
    apps.push(first, second);
    await Promise.all([blockExternal(first), blockExternal(second)]);
    const [firstPage, secondPage] = await Promise.all([first.firstWindow(), second.firstWindow()]);
    await Promise.all([
      firstPage.waitForLoadState("domcontentloaded"),
      secondPage.waitForLoadState("domcontentloaded"),
    ]);
    const firstUrl = new URL(firstPage.url());
    const secondUrl = new URL(secondPage.url());
    expect(firstUrl.hostname).toBe("127.0.0.1");
    expect(secondUrl.hostname).toBe("127.0.0.1");
    expect(firstUrl.port).not.toBe("");
    expect(secondUrl.port).not.toBe("");
    expect(firstUrl.port).not.toBe(secondUrl.port);

    expect((await fetch(`${firstUrl.origin}/api/status`)).status).toBe(200);
    expect((await fetch(`${secondUrl.origin}/api/status`)).status).toBe(200);
    const firstLock = readLock(fixture.dataDir);
    const secondLock = readLock(secondDataDir);
    expect(firstLock.info.pid).toBeGreaterThan(0);
    expect(secondLock.info.pid).toBeGreaterThan(0);
    expect(firstLock.info.pid).not.toBe(secondLock.info.pid);
    expect(firstLock.info.pid).not.toBe(first.process().pid);
    expect(secondLock.info.pid).not.toBe(second.process().pid);

    const firstExit = mainExit(first);
    const secondExit = mainExit(second);
    await Promise.all([first.close(), second.close()]);
    apps.length = 0;
    expect(await firstExit).toBe(0);
    expect(await secondExit).toBe(0);
    expect(await waitForPidExit(firstLock.info.pid)).toBe(true);
    expect(await waitForPidExit(secondLock.info.pid)).toBe(true);
    expect(existsSync(lockPath(fixture.dataDir))).toBe(false);
    expect(existsSync(lockPath(secondDataDir))).toBe(false);
  } finally {
    for (const app of apps) {
      await app.close().catch(() => {});
    }
    fixture.dispose();
  }
});

test("logs stay in the data-directory JSONL file, rotate, and wrapper capture redacts secrets", async () => {
  const fixture = makeDesktopFixture();
  const logDir = join(fixture.dataDir, "logs");
  const logPath = join(logDir, "steam-cat.log");
  const initialLogSize = 10 * 1024 * 1024 + 1;
  let desktop: SpawnedDesktop | undefined;
  try {
    mkdirSync(logDir, { recursive: true, mode: 0o700 });
    writeFileSync(`${logPath}.1`, "older-one\n");
    writeFileSync(`${logPath}.2`, "older-two\n");
    writeFileSync(logPath, "");
    truncateSync(logPath, initialLogSize);

    desktop = spawnDesktop(["--data-dir", fixture.dataDir], {
      ...desktopEnv(fixture.steam.root, { XDG_CONFIG_HOME: fixture.profileDir }),
    });

    await waitFor(
      () => {
        if (!existsSync(`${logPath}.1`)) {
          return false;
        }
        try {
          return readStrictJsonl(logPath).some((record) => record.msg === "ready");
        } catch {
          return false;
        }
      },
      20_000,
      "desktop ready log after rotation",
    );

    const initialRecords = readStrictJsonl(logPath);
    const readyRecord = initialRecords.find((record) => record.msg === "ready");
    expect(readyRecord).toMatchObject({
      msg: "ready",
      dataDir: fixture.dataDir,
      logFile: logPath,
      logLevel: "info",
    });
    expect(typeof readyRecord?.url).toBe("string");
    const url = readyRecord?.url as string;

    const lock = readLock(fixture.dataDir);
    expect(lock.info.pid).toBeGreaterThan(0);
    expect(lock.info.pid).not.toBe(desktop.child.pid);

    const response = await fetch(`${url}api/status?key=fixture-query-secret&verbose=1`);
    expect(response.status).toBe(200);
    await waitFor(
      () =>
        readStrictJsonl(logPath).some(
          (record) =>
            record.msg === "request" && record.path === "/api/status" && record.status === 200,
        ),
      10_000,
      "access log for /api/status",
    );

    desktop.child.kill("SIGTERM");
    const result = await waitForSpawnExit(desktop);
    expect(result.code).toBe(0);
    expect(await waitForPidExit(lock.info.pid)).toBe(true);
    expect(existsSync(lockPath(fixture.dataDir))).toBe(false);

    const rotatedPath = `${logPath}.1`;
    expect(existsSync(rotatedPath)).toBe(true);
    expect(statSync(rotatedPath).size).toBe(initialLogSize);
    expect(readFileSync(`${logPath}.2`, "utf8")).toBe("older-one\n");
    expect(statSync(logPath).size).toBeLessThan(initialLogSize);

    const fileRecords = readStrictJsonl(logPath);
    expect(fileRecords.some((record) => record.msg === "ready")).toBe(true);
    expect(
      fileRecords.some((record) => record.msg === "request" && record.path === "/api/status"),
    ).toBe(true);
    expect(fileRecords.some((record) => record.msg === "shutdown complete")).toBe(true);
    const fileText = readFileSync(logPath, "utf8");
    expect(fileText).not.toContain("desktop-e2e-key");
    expect(fileText).not.toContain("account-under-test");
    expect(fileText).not.toContain("fixture-query-secret");
    expect(fileText).not.toContain("verbose=1");

    const capturedText = desktop.output();
    const capturedRecords = parseJsonLines(capturedText);
    const capturedReady = capturedRecords.find((record) => record.msg === "ready");
    expect(capturedReady).toEqual(readyRecord);
    expect(capturedRecords.some((record) => record.msg === "shutdown complete")).toBe(true);
    expect(capturedText).not.toContain("desktop-e2e-key");
    expect(capturedText).not.toContain("account-under-test");
    expect(capturedText).not.toContain("fixture-query-secret");
    expect(capturedText).not.toContain("verbose=1");
  } finally {
    if (
      desktop !== undefined &&
      desktop.child.exitCode === null &&
      desktop.child.signalCode === null
    ) {
      desktop.child.kill("SIGKILL");
    }
    fixture.dispose();
  }
});

test("closing the desktop window interrupts an active Refresh, closes SQLite, preserves completed work, and releases the lock", async () => {
  const setup = await startHangingRefresh();
  let app: ElectronApplication | undefined = setup.app;
  try {
    const exit = mainExit(app);
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.close();
      }
    });
    expect(
      await withTimeout(exit, 15_000, () => "desktop did not exit after closing the window"),
    ).toBe(0);
    app = undefined;

    expect(await waitForPidExit(setup.lockPid)).toBe(true);
    expect(existsSync(lockPath(setup.fixture.dataDir))).toBe(false);
    expect(existsSync(join(setup.fixture.dataDir, "steam-cat.sqlite-wal"))).toBe(false);
    expect(existsSync(join(setup.fixture.dataDir, "steam-cat.sqlite-shm"))).toBe(false);

    const runs = queryRows<{
      id: number;
      scope: string;
      status: string;
      error_code: string | null;
    }>(setup.fixture.dataDir, "SELECT id, scope, status, error_code FROM refresh_runs ORDER BY id");
    expect(runs.find((run) => String(run.id) === setup.libraryRunId)).toMatchObject({
      scope: "library",
      status: "succeeded",
    });
    expect(runs.find((run) => String(run.id) === setup.activeRunId)).toMatchObject({
      scope: "metadata",
      status: "failed",
      error_code: "INTERRUPTED",
    });

    const completedRows = queryRows<{
      app_id: number;
      tags_status: string;
      tags_fetched_at: number | null;
    }>(
      setup.fixture.dataDir,
      "SELECT app_id, tags_status, tags_fetched_at FROM steamspy_appdetails WHERE app_id = ?",
      setup.completedAppId,
    );
    expect(completedRows).toHaveLength(1);
    expect(completedRows[0]).toMatchObject({
      app_id: setup.completedAppId,
      tags_status: "missing",
    });
    expect(completedRows[0]?.tags_fetched_at).not.toBeNull();
    expect(
      queryRows<{ app_id: number }>(
        setup.fixture.dataDir,
        "SELECT app_id FROM steamspy_appdetails WHERE app_id = ?",
        setup.hangingAppId,
      ),
    ).toEqual([]);
    expect(
      queryRows<{ count: number }>(setup.fixture.dataDir, "SELECT COUNT(*) AS count FROM games"),
    ).toEqual([{ count: 2 }]);

    const logRecords = readStrictJsonl(join(setup.fixture.dataDir, "logs", "steam-cat.log"));
    expect(logRecords.some((record) => record.msg === "shutdown complete")).toBe(true);
  } finally {
    if (app !== undefined) {
      await app.close().catch(() => {});
    }
    setup.fixture.dispose();
  }
});

test("SIGKILL of the Electron main leaves no live server or lock holder and the next launch recovers the stale run", async () => {
  const setup = await startHangingRefresh();
  let app: ElectronApplication | undefined = setup.app;
  let nextApp: ElectronApplication | undefined;
  try {
    const mainProcess = app.process();
    const killedExit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolveExit) => {
        mainProcess.once("exit", (code, signal) => resolveExit({ code, signal }));
      },
    );
    process.kill(mainProcess.pid!, "SIGKILL");
    const result = await withTimeout(killedExit, 10_000, () => "Electron main did not die");
    expect(result.signal).toBe("SIGKILL");
    app = undefined;

    // The utility process must not survive the killed main. Whatever lock file
    // remains is stale (its owner is gone) and must never block recovery.
    expect(await waitForPidExit(setup.lockPid)).toBe(true);
    if (existsSync(lockPath(setup.fixture.dataDir))) {
      expect(readLock(setup.fixture.dataDir).info.pid).toBe(setup.lockPid);
    }
    const beforeRelaunch = queryRows<{ status: string; error_code: string | null }>(
      setup.fixture.dataDir,
      "SELECT status, error_code FROM refresh_runs WHERE id = ?",
      setup.activeRunId,
    );
    expect([
      { status: "running", error_code: null },
      { status: "failed", error_code: "INTERRUPTED" },
    ]).toContainEqual(beforeRelaunch[0]);
    expect(
      queryRows<{ app_id: number }>(
        setup.fixture.dataDir,
        "SELECT app_id FROM steamspy_appdetails WHERE app_id = ?",
        setup.completedAppId,
      ),
    ).toHaveLength(1);

    const nextProfile = tempDir("steam-cat-desktop-next-profile-");
    nextApp = await launchDesktop(["--data-dir", setup.fixture.dataDir], {
      ...desktopEnv(setup.fixture.steam.root, { XDG_CONFIG_HOME: nextProfile }),
    });
    await blockExternal(nextApp);
    const page = await nextApp.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    const origin = new URL(page.url()).origin;
    expect((await fetch(`${origin}/api/status`)).status).toBe(200);

    const nextLock = readLock(setup.fixture.dataDir);
    expect(nextLock.info.pid).toBeGreaterThan(0);
    expect(nextLock.info.pid).not.toBe(setup.lockPid);
    expect(
      queryRows<{ status: string; error_code: string | null }>(
        setup.fixture.dataDir,
        "SELECT status, error_code FROM refresh_runs WHERE id = ?",
        setup.activeRunId,
      ),
    ).toEqual([{ status: "failed", error_code: "INTERRUPTED" }]);
    expect(
      queryRows<{ app_id: number }>(
        setup.fixture.dataDir,
        "SELECT app_id FROM steamspy_appdetails WHERE app_id = ?",
        setup.completedAppId,
      ),
    ).toHaveLength(1);

    const nextExit = mainExit(nextApp);
    await nextApp.close();
    nextApp = undefined;
    expect(await nextExit).toBe(0);
    expect(await waitForPidExit(nextLock.info.pid)).toBe(true);
    expect(existsSync(lockPath(setup.fixture.dataDir))).toBe(false);
  } finally {
    if (app !== undefined) {
      await app.close().catch(() => {});
    }
    if (nextApp !== undefined) {
      await nextApp.close().catch(() => {});
    }
    setup.fixture.dispose();
  }
});

test("quitting the desktop app interrupts an active Refresh as INTERRUPTED and preserves completed work", async () => {
  const setup = await startHangingRefresh();
  let app: ElectronApplication | undefined = setup.app;
  try {
    const exit = mainExit(app);
    await app.evaluate(({ app: electronApp }) => {
      electronApp.quit();
    });
    expect(await withTimeout(exit, 15_000, () => "desktop did not exit after app.quit()")).toBe(0);
    app = undefined;

    expect(await waitForPidExit(setup.lockPid)).toBe(true);
    expect(existsSync(lockPath(setup.fixture.dataDir))).toBe(false);
    expect(existsSync(join(setup.fixture.dataDir, "steam-cat.sqlite-wal"))).toBe(false);
    expect(existsSync(join(setup.fixture.dataDir, "steam-cat.sqlite-shm"))).toBe(false);

    const runs = queryRows<{
      id: number;
      scope: string;
      status: string;
      error_code: string | null;
    }>(setup.fixture.dataDir, "SELECT id, scope, status, error_code FROM refresh_runs ORDER BY id");
    expect(runs.find((run) => String(run.id) === setup.libraryRunId)).toMatchObject({
      scope: "library",
      status: "succeeded",
    });
    expect(runs.find((run) => String(run.id) === setup.activeRunId)).toMatchObject({
      scope: "metadata",
      status: "failed",
      error_code: "INTERRUPTED",
    });
    expect(
      queryRows<{ app_id: number; tags_status: string }>(
        setup.fixture.dataDir,
        "SELECT app_id, tags_status FROM steamspy_appdetails WHERE app_id = ?",
        setup.completedAppId,
      ),
    ).toEqual([{ app_id: setup.completedAppId, tags_status: "missing" }]);
    expect(
      queryRows<{ app_id: number }>(
        setup.fixture.dataDir,
        "SELECT app_id FROM steamspy_appdetails WHERE app_id = ?",
        setup.hangingAppId,
      ),
    ).toEqual([]);
    const logRecords = readStrictJsonl(join(setup.fixture.dataDir, "logs", "steam-cat.log"));
    expect(logRecords.some((record) => record.msg === "shutdown complete")).toBe(true);
  } finally {
    if (app !== undefined) {
      await app.close().catch(() => {});
    }
    setup.fixture.dispose();
  }
});
