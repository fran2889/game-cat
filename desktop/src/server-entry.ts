import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { RunningServer, ServerOptions } from "../../src/server/index.ts";
import type { MetadataSource, MetadataSourceOutcome } from "../../src/server/refresh/sources.ts";
import {
  parseMainToServerMessage,
  type ServerStartupErrorMessage,
  type ServerToMainMessage,
} from "./ipc.ts";

const DISABLE_STARTUP_REFRESH_ENV = "GAME_CAT_DESKTOP_TEST_DISABLE_STARTUP_REFRESH";
const HANG_METADATA_ENV = "GAME_CAT_DESKTOP_TEST_HANG_METADATA";
const ORPHAN_SHUTDOWN_FORCE_MS = 10_000;

function postToMain(message: ServerToMainMessage): void {
  process.parentPort?.postMessage(message);
}

/**
 * Test-only deterministic Metadata source: one Game completes with a settled
 * miss, then the next writes the marker file and waits for the shutdown abort.
 * Keeps interruption/recovery E2E offline with the real Refresh engine.
 */
function createHangingMetadataSource(markerPath: string): MetadataSource {
  let completedAppId: number | null = null;
  return {
    name: "steamspy",
    async fetch(context): Promise<MetadataSourceOutcome> {
      if (completedAppId === null) {
        completedAppId = context.game.appId;
        context.db
          .prepare(
            `INSERT OR REPLACE INTO steamspy_appdetails
               (app_id, tags_status, tags_fetched_at, updated_at)
             VALUES (?, 'missing', ?, ?)`,
          )
          .run(context.game.appId, context.now, context.now);
        return { kind: "missing" };
      }
      writeFileSync(
        markerPath,
        `${JSON.stringify({ completedAppId, hangingAppId: context.game.appId })}\n`,
        { mode: 0o600 },
      );
      if (context.signal?.aborted === true) {
        return { kind: "error", message: "interrupted by desktop test seam" };
      }
      return await new Promise<MetadataSourceOutcome>((resolveOutcome) => {
        const finish = (): void =>
          resolveOutcome({ kind: "error", message: "interrupted by desktop test seam" });
        context.signal?.addEventListener("abort", finish, { once: true });
      });
    },
  };
}

function toStartupFailure(error: unknown): ServerStartupErrorMessage {
  if (typeof error === "object" && error !== null) {
    const candidate = error as {
      code?: unknown;
      message?: unknown;
      exitCode?: unknown;
      details?: unknown;
    };
    if (
      typeof candidate.code === "string" &&
      typeof candidate.message === "string" &&
      typeof candidate.exitCode === "number" &&
      Number.isInteger(candidate.exitCode)
    ) {
      return {
        type: "startup-error",
        code: candidate.code,
        message: candidate.message,
        exitCode: candidate.exitCode,
        ...(typeof candidate.details === "object" &&
        candidate.details !== null &&
        !Array.isArray(candidate.details)
          ? { details: candidate.details as Record<string, unknown> }
          : {}),
      };
    }
  }
  return {
    type: "startup-error",
    code: "INTERNAL_STARTUP",
    message: error instanceof Error ? error.message : String(error),
    exitCode: 1,
  };
}

async function loadServerLibrary(): Promise<(options: ServerOptions) => Promise<RunningServer>> {
  // Compiled next to desktop/dist and run against the one root build payload.
  const libraryUrl = pathToFileURL(resolve(__dirname, "../../dist/server/index.js")).href;
  const serverModule = (await import(libraryUrl)) as typeof import("../../src/server/index.ts");
  return serverModule.createServer;
}

async function main(): Promise<void> {
  const parentPort = process.parentPort;
  if (parentPort === undefined || parentPort === null) {
    console.error("game-cat: desktop server entry must run as an Electron utility process");
    process.exitCode = 1;
    return;
  }

  let running: RunningServer | null = null;
  let started = false;
  let shutdownPromise: Promise<void> | null = null;

  const shutdown = (): Promise<void> => {
    if (shutdownPromise !== null) {
      return shutdownPromise;
    }
    shutdownPromise = (async () => {
      let exitCode = 0;
      if (running !== null) {
        try {
          await running.close();
        } catch (error) {
          console.error(`game-cat: shutdown failed: ${(error as Error).message}`);
          exitCode = 1;
        }
        running = null;
      }
      try {
        postToMain({ type: "closed" });
      } catch {
        // The parent may already be gone; exit either way.
      }
      // Give the message port a turn to flush before the utility exits.
      setTimeout(() => process.exit(exitCode), 25);
    })();
    return shutdownPromise;
  };

  parentPort.on("message", (event) => {
    const message = parseMainToServerMessage(event.data);
    if (message === null) {
      return;
    }
    if (message.type === "shutdown") {
      void shutdown();
      return;
    }
    if (started) {
      return;
    }
    started = true;
    void (async () => {
      try {
        const createServer = await loadServerLibrary();
        const hangMarker = process.env[HANG_METADATA_ENV];
        const metadataSources =
          hangMarker === undefined || hangMarker.trim() === ""
            ? undefined
            : [createHangingMetadataSource(hangMarker)];
        const options: ServerOptions = {
          port: 0,
          openBrowser: false,
          ...(message.dataDir === undefined ? {} : { dataDir: message.dataDir }),
          ...(process.env[DISABLE_STARTUP_REFRESH_ENV] === "1" ? { startupRefresh: false } : {}),
          ...(metadataSources === undefined ? {} : { metadataSources }),
        };
        running = await createServer(options);
        postToMain({ type: "ready", url: running.url, port: running.port });
      } catch (error) {
        const failure = toStartupFailure(error);
        postToMain(failure);
        setTimeout(() => process.exit(failure.exitCode), 50);
      }
    })();
  });

  // A killed main process must not leave an orphaned server holding the lock.
  let orphanShutdownStarted = false;
  const shutdownAfterParentGone = (): void => {
    if (orphanShutdownStarted) {
      return;
    }
    orphanShutdownStarted = true;
    void shutdown();
    // Even an adapter that ignores the abort signal cannot leave an orphan
    // holding the data-directory lock.
    const forceExit = setTimeout(() => process.exit(1), ORPHAN_SHUTDOWN_FORCE_MS);
    forceExit.unref();
  };
  const initialParentPid = process.ppid;
  const parentWatch = setInterval(() => {
    if (process.ppid !== initialParentPid) {
      shutdownAfterParentGone();
    }
  }, 500);
  parentWatch.unref();
  const closeAwarePort = parentPort as unknown as NodeJS.EventEmitter;
  closeAwarePort.on("close", shutdownAfterParentGone);
}

void main();
