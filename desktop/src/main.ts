import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  shell,
  utilityProcess,
  type MenuItemConstructorOptions,
  type UtilityProcess,
} from "electron";
import { DesktopArgsError, parseDesktopArgs } from "./args.ts";
import { createJsonlRecorder } from "./jsonl-recorder.ts";
import {
  parseServerToMainMessage,
  type ServerStartupErrorMessage,
  type StartServerMessage,
  type ShutdownServerMessage,
} from "./ipc.ts";
import { attachWindowSecurity, isAllowedExternalUrl } from "./security.ts";
import { UpdateController, type UpdateLogEvent, type UpdateProvider } from "./update-controller.ts";
import { autoUpdater } from "electron-updater";
import { ElectronUpdateProvider, type ElectronUpdaterLike } from "./update-electron.ts";
import {
  DisabledUpdateProvider,
  FakeUpdateProvider,
  loadFakeUpdateConfig,
  type FakeUpdateConfig,
} from "./update-fake.ts";
import { desktopUserDataPath } from "./profile.ts";
import { resolveUpdateMode, sanitizeUpdateErrorMessage, type UpdateMode } from "./update-policy.ts";
import {
  loadUpdatePreferences,
  preferencesFilePath,
  saveUpdatePreferences,
  type UpdatePreferences,
} from "./update-preferences.ts";

const NO_DIALOG_ENV = "STEAM_CAT_DESKTOP_TEST_NO_DIALOG";
const EXTERNAL_OPEN_LOG_ENV = "STEAM_CAT_DESKTOP_TEST_EXTERNAL_OPEN_LOG";
const READY_LOG_ENV = "STEAM_CAT_DESKTOP_TEST_READY_LOG";
const DISABLE_UPDATE_ENV = "STEAM_CAT_DESKTOP_TEST_DISABLE_UPDATE";
const FAKE_UPDATE_ENV = "STEAM_CAT_DESKTOP_TEST_UPDATE_FAKE";
const SHUTDOWN_GRACE_MS = 15_000;
const EXIT_WAIT_MS = 2_000;

interface StartupFailure {
  code: string;
  message: string;
  exitCode: number;
  details?: Record<string, unknown>;
}

class ServerStartupFailure extends Error implements StartupFailure {
  readonly code: string;
  readonly exitCode: number;
  readonly details: Record<string, unknown> | undefined;

  constructor(failure: StartupFailure) {
    super(failure.message);
    this.name = "ServerStartupFailure";
    this.code = failure.code;
    this.exitCode = failure.exitCode;
    this.details = failure.details;
  }
}

function toStartupFailure(error: unknown): StartupFailure {
  if (error instanceof ServerStartupFailure) {
    return {
      code: error.code,
      message: error.message,
      exitCode: error.exitCode,
      ...(error.details === undefined ? {} : { details: error.details }),
    };
  }
  if (error instanceof DesktopArgsError) {
    return { code: error.code, message: error.message, exitCode: error.exitCode };
  }
  return {
    code: "INTERNAL_STARTUP",
    message: error instanceof Error ? error.message : String(error),
    exitCode: 1,
  };
}

async function waitWithTimeout(promise: Promise<unknown>, milliseconds: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), milliseconds);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function failureFromMessage(message: ServerStartupErrorMessage): StartupFailure {
  return {
    code: message.code,
    message: message.message,
    exitCode: message.exitCode === 0 ? 1 : message.exitCode,
    ...(message.details === undefined ? {} : { details: message.details }),
  };
}

/**
 * Owns the Electron utility process that runs the v1 server library entry.
 * Readiness and shutdown are structured IPC messages, never stdout scraping.
 */
class ServerProcess {
  private readonly child: UtilityProcess;
  private readySettled = false;
  private readyResolve: ((info: { url: string; port: number }) => void) | null = null;
  private readyReject: ((failure: ServerStartupFailure) => void) | null = null;
  private readonly closedPromise: Promise<void>;
  private resolveClosed: (() => void) | null = null;
  private readonly exitPromise: Promise<number>;
  private resolveExit: ((code: number) => void) | null = null;
  private stopPromise: Promise<void> | null = null;
  private exited = false;

  constructor() {
    this.closedPromise = new Promise<void>((resolve) => {
      this.resolveClosed = resolve;
    });
    this.exitPromise = new Promise<number>((resolve) => {
      this.resolveExit = resolve;
    });

    this.child = utilityProcess.fork(join(__dirname, "server-entry.cjs"), [], {
      stdio: "pipe",
      env: { ...process.env },
      serviceName: "steam-cat-server",
    });
    // Preserve the server's log stream unchanged; createServer redacts secrets.
    this.child.stdout?.on("data", (chunk: Buffer | string) => {
      process.stdout.write(chunk);
    });
    this.child.stderr?.on("data", (chunk: Buffer | string) => {
      process.stderr.write(chunk);
    });
    this.child.on("message", (raw: unknown) => {
      this.handleMessage(raw);
    });
    this.child.on("exit", (code: number) => {
      this.handleExit(code);
    });
    this.child.on("error", (type: string, location: string) => {
      process.stderr.write(`[desktop] steam-cat server process error (${type}) at ${location}\n`);
    });
  }

  start(dataDir: string | undefined): Promise<{ url: string; port: number }> {
    const ready = new Promise<{ url: string; port: number }>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    const message: StartServerMessage =
      dataDir === undefined ? { type: "start" } : { type: "start", dataDir };
    this.child.postMessage(message);
    return ready;
  }

  stop(): Promise<void> {
    if (this.stopPromise !== null) {
      return this.stopPromise;
    }
    this.stopPromise = (async () => {
      if (this.exited) {
        return;
      }
      try {
        const message: ShutdownServerMessage = { type: "shutdown" };
        this.child.postMessage(message);
      } catch {
        this.child.kill();
      }
      const closed = await waitWithTimeout(this.closedPromise, SHUTDOWN_GRACE_MS);
      if (!closed) {
        process.stderr.write("[desktop] steam-cat server shutdown timed out; terminating\n");
        this.child.kill();
        await waitWithTimeout(this.exitPromise, EXIT_WAIT_MS);
        return;
      }
      const exited = await waitWithTimeout(this.exitPromise, EXIT_WAIT_MS);
      if (!exited) {
        this.child.kill();
        await waitWithTimeout(this.exitPromise, EXIT_WAIT_MS);
      }
    })();
    return this.stopPromise;
  }

  terminate(): void {
    if (!this.exited) {
      this.child.kill();
    }
  }

  private handleMessage(raw: unknown): void {
    const message = parseServerToMainMessage(raw);
    if (message === null) {
      return;
    }
    if (message.type === "ready") {
      if (!this.readySettled) {
        this.readySettled = true;
        this.readyResolve?.({ url: message.url, port: message.port });
      }
      return;
    }
    if (message.type === "startup-error") {
      if (!this.readySettled) {
        this.readySettled = true;
        this.readyReject?.(new ServerStartupFailure(failureFromMessage(message)));
      }
      return;
    }
    this.resolveClosed?.();
    this.resolveClosed = null;
  }

  private handleExit(code: number): void {
    this.exited = true;
    this.resolveExit?.(code);
    this.resolveExit = null;
    if (!this.readySettled) {
      this.readySettled = true;
      this.readyReject?.(
        new ServerStartupFailure({
          code: "INTERNAL_STARTUP",
          message: `steam-cat server exited before it was ready (exit code ${code}).`,
          exitCode: 1,
        }),
      );
    }
    this.resolveClosed?.();
    this.resolveClosed = null;
  }
}

/**
 * Hand an already-allowlisted URL to the OS external-open boundary, unless the
 * desktop E2E test double environment variable points at a recorder file.
 * Production never sets it and always uses `shell.openExternal`.
 */
async function openExternalTarget(target: string): Promise<void> {
  const logPath = process.env[EXTERNAL_OPEN_LOG_ENV];
  if (logPath !== undefined && logPath !== "") {
    await appendFile(logPath, `${target}\n`, "utf8");
    return;
  }
  await shell.openExternal(target);
}

/**
 * Desktop packaged-smoke seam: write the resolved loopback URL after the
 * server is ready so a black-box harness can reach the packaged app's HTTP
 * boundary. Production leaves it unset and writes nothing.
 */
async function writeReadyLog(ready: { url: string; port: number }): Promise<void> {
  const logPath = process.env[READY_LOG_ENV];
  if (logPath === undefined || logPath === "") {
    return;
  }
  await writeFile(logPath, `${JSON.stringify({ url: ready.url, port: ready.port })}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
}

function createWindow(serverUrl: string): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 900,
    show: false,
    title: "steam-cat",
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      webviewTag: false,
      // No preload: the loopback HTTP API is the only bridge into Library data.
    },
  });

  const origin = new URL(serverUrl).origin;
  attachWindowSecurity(window.webContents, {
    origin,
    openExternal: async (target) => {
      if (!isAllowedExternalUrl(target)) {
        throw new Error("external target was not allowlisted");
      }
      await openExternalTarget(target);
    },
    onDenied: (description) => {
      console.warn(`[desktop] denied navigation or external target: ${description}`);
    },
  });

  const show = (): void => {
    if (!window.isDestroyed() && !window.isVisible()) {
      window.show();
    }
  };
  window.once("ready-to-show", show);
  window.webContents.once("did-finish-load", show);

  void window.loadURL(serverUrl).catch((error: unknown) => {
    process.stderr.write(`[desktop] could not load steam-cat UI: ${(error as Error).message}\n`);
  });
  return window;
}

function reportStartupFailure(failure: StartupFailure): void {
  process.stderr.write(`steam-cat: ${failure.code}: ${failure.message}\n`);
  if (process.env[NO_DIALOG_ENV] !== "1") {
    dialog.showErrorBox("steam-cat", `${failure.code}: ${failure.message}`);
  }
  app.exit(failure.exitCode === 0 ? 1 : failure.exitCode);
}

async function run(): Promise<void> {
  // Keep the wrapper profile separate from the v1 data directory on every
  // platform; on macOS Electron's default userData is the v1 default path.
  app.setPath("userData", desktopUserDataPath(app.getPath("appData")));
  await app.whenReady();

  let parsedArgs;
  try {
    parsedArgs = parseDesktopArgs(process.argv);
  } catch (error) {
    reportStartupFailure(toStartupFailure(error));
    return;
  }

  const server = new ServerProcess();
  let ready: { url: string; port: number };
  try {
    ready = await server.start(parsedArgs.dataDir);
  } catch (error) {
    server.terminate();
    reportStartupFailure(toStartupFailure(error));
    return;
  }

  let mainWindow: BrowserWindow | null = null;
  let shutdownStarted = false;
  let shutdownComplete = false;
  let allowingUpdateQuit = false;
  let restartFailureHandled = false;
  let serverStopPromise: Promise<void> | null = null;

  const stopServer = (): Promise<void> => {
    if (serverStopPromise === null) {
      serverStopPromise = server.stop();
    }
    return serverStopPromise;
  };

  const beginShutdown = (): void => {
    if (shutdownStarted) {
      return;
    }
    shutdownStarted = true;
    void stopServer().finally(() => {
      shutdownComplete = true;
      app.quit();
    });
  };

  app.on("window-all-closed", () => {
    app.quit();
  });
  app.on("before-quit", (event) => {
    if (shutdownComplete || allowingUpdateQuit) {
      return;
    }
    event.preventDefault();
    beginShutdown();
  });
  const shutdownSignals: readonly NodeJS.Signals[] =
    process.platform === "win32" ? ["SIGINT", "SIGTERM"] : ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const signal of shutdownSignals) {
    process.on(signal, () => {
      app.quit();
    });
  }

  // Wrapper-only update preferences live in Electron's userData profile, never
  // in the steam-cat data directory or config.json.
  const preferencesPath = preferencesFilePath(app.getPath("userData"));
  const loadedPreferences = loadUpdatePreferences(preferencesPath);
  const disableUpdates = process.env[DISABLE_UPDATE_ENV] === "1";
  const rawFakeUpdatePath = process.env[FAKE_UPDATE_ENV]?.trim();
  const fakeUpdatePath =
    rawFakeUpdatePath === undefined || rawFakeUpdatePath === "" ? undefined : rawFakeUpdatePath;
  let mode: UpdateMode = resolveUpdateMode({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    execPath: process.execPath,
    disableForTests: disableUpdates,
    fakeProviderRequested: fakeUpdatePath !== undefined,
  }).mode;
  let fakeConfig: FakeUpdateConfig | undefined;
  let fakeConfigError: string | undefined;
  if (mode === "fake" && fakeUpdatePath !== undefined) {
    try {
      fakeConfig = loadFakeUpdateConfig(fakeUpdatePath);
    } catch (error) {
      fakeConfigError = sanitizeUpdateErrorMessage(error).message;
      fakeConfig = undefined;
      mode = "disabled";
    }
  }
  const recorderPath = fakeConfig?.recorder;
  const recordUpdateEvent = createJsonlRecorder(recorderPath);
  const updateLog = (event: UpdateLogEvent): void => {
    process.stderr.write(`[desktop] update ${JSON.stringify(event)}\n`);
    recordUpdateEvent({ type: "log", event });
  };

  let provider: UpdateProvider;
  if (mode === "fake" && fakeConfig !== undefined) {
    provider = new FakeUpdateProvider({
      config: fakeConfig,
      recorderPath,
      onQuitAndInstall: () => {
        app.quit();
      },
    });
  } else if (mode === "real") {
    provider = new ElectronUpdateProvider({
      updater: autoUpdater as unknown as ElectronUpdaterLike,
    });
  } else {
    provider = new DisabledUpdateProvider();
  }

  const presentUpdatePrompt = async (info: { version: string }): Promise<"restart" | "later"> => {
    const message = `steam-cat ${info.version} is ready to install.`;
    const detail =
      "Restart steam-cat now to finish installing the update. Choosing Later keeps the current version running and will not install the update when you quit.";
    const buttons = ["Restart now", "Later"];
    if (fakeConfig !== undefined) {
      const choice = fakeConfig.dialogChoice;
      recordUpdateEvent({
        type: "dialog",
        title: "Update ready to install",
        message,
        detail,
        buttons,
        defaultId: 1,
        cancelId: 1,
        choice,
      });
      return choice;
    }
    const options = {
      type: "info" as const,
      title: "Update ready to install",
      message,
      detail,
      buttons,
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    };
    const response =
      mainWindow !== null && !mainWindow.isDestroyed()
        ? await dialog.showMessageBox(mainWindow, options)
        : await dialog.showMessageBox(options);
    return response.response === 0 ? "restart" : "later";
  };

  const prepareRestartForUpdate = async (): Promise<void> => {
    recordUpdateEvent({ type: "server-shutdown-start" });
    shutdownStarted = true;
    await stopServer();
    shutdownComplete = true;
    allowingUpdateQuit = true;
    recordUpdateEvent({ type: "server-shutdown-complete" });
  };

  const handleRestartFailure = (): void => {
    if (restartFailureHandled) {
      return;
    }
    restartFailureHandled = true;
    // The server is already shut down, so leaving the window open would strand
    // the user with a dead UI. Exit cleanly so the current version can be
    // relaunched.
    process.stderr.write(
      "[desktop] update could not be installed; closing steam-cat so the current version can be relaunched\n",
    );
    if (process.env[NO_DIALOG_ENV] !== "1") {
      dialog.showErrorBox(
        "steam-cat",
        "The update could not be installed. steam-cat will close; reopen it to continue using the current version.",
      );
    }
    setImmediate(() => {
      app.quit();
    });
  };

  const controller = new UpdateController({
    mode,
    provider,
    preferences: loadedPreferences.preferences,
    savePreferences: (next: UpdatePreferences) => {
      saveUpdatePreferences(preferencesPath, next);
    },
    presentPrompt: presentUpdatePrompt,
    prepareRestart: prepareRestartForUpdate,
    onRestartFailure: handleRestartFailure,
    log: updateLog,
  });

  const buildApplicationMenu = (): void => {
    const checkEnabled = mode !== "disabled" && controller.automaticUpdateChecks;
    const preferencesMenu: MenuItemConstructorOptions = {
      label: "Preferences",
      submenu: [
        {
          id: "toggle-auto-update",
          label: "Automatically Check for Updates",
          type: "checkbox",
          checked: controller.automaticUpdateChecks,
          click: () => {
            controller.setAutomaticUpdateChecks(!controller.automaticUpdateChecks);
            buildApplicationMenu();
          },
        },
        {
          id: "check-for-updates",
          label: "Check for Updates…",
          enabled: checkEnabled,
          click: () => {
            void controller.checkNow({ automatic: false });
          },
        },
      ],
    };
    const template: MenuItemConstructorOptions[] = [
      ...(process.platform === "darwin"
        ? [
            {
              label: app.name,
              submenu: [
                { role: "about" },
                { type: "separator" },
                { role: "hide" },
                { role: "hideOthers" },
                { role: "unhide" },
                { type: "separator" },
                { role: "quit" },
              ],
            } satisfies MenuItemConstructorOptions,
          ]
        : [
            {
              label: "File",
              submenu: [{ role: "quit" }],
            } satisfies MenuItemConstructorOptions,
          ]),
      {
        label: "Edit",
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "selectAll" },
        ],
      },
      { label: "View", submenu: [{ role: "togglefullscreen" }] },
      preferencesMenu,
      { label: "Window", submenu: [{ role: "minimize" }, { role: "close" }] },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  };
  buildApplicationMenu();

  try {
    await writeReadyLog(ready);
  } catch (error) {
    process.stderr.write(`[desktop] could not write ready log: ${(error as Error).message}\n`);
  }

  mainWindow = createWindow(ready.url);
  mainWindow.once("closed", () => {
    mainWindow = null;
  });

  if (loadedPreferences.warning !== undefined) {
    process.stderr.write(`[desktop] update preferences: ${loadedPreferences.warning}\n`);
  }
  if (fakeConfigError !== undefined) {
    updateLog({ event: "update-error", message: fakeConfigError });
  }

  // Never block or delay the window/server: run the automatic check on a later
  // turn after the window has started loading.
  const automaticCheckTimer = setTimeout(() => {
    void controller.checkNow({ automatic: true }).catch((error: unknown) => {
      const safe = sanitizeUpdateErrorMessage(error);
      updateLog({
        event: "update-error",
        ...(safe.code === undefined ? {} : { code: safe.code }),
        message: safe.message,
      });
    });
  }, 0);
  automaticCheckTimer.unref();
}

void run().catch((error: unknown) => {
  reportStartupFailure(toStartupFailure(error));
});
