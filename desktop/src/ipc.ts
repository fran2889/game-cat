/**
 * Private Electron main <-> utilityProcess protocol. The server never exposes
 * this handshake over HTTP; the loopback API remains the only renderer bridge.
 */

export interface StartServerMessage {
  type: "start";
  /** Present only when the user supplied the desktop `--data-dir` option. */
  dataDir?: string;
}

export interface ShutdownServerMessage {
  type: "shutdown";
}

export type MainToServerMessage = StartServerMessage | ShutdownServerMessage;

export interface ServerReadyMessage {
  type: "ready";
  url: string;
  port: number;
}

export interface ServerStartupErrorMessage {
  type: "startup-error";
  code: string;
  message: string;
  exitCode: number;
  details?: Record<string, unknown>;
}

export interface ServerClosedMessage {
  type: "closed";
}

export type ServerToMainMessage =
  ServerReadyMessage | ServerStartupErrorMessage | ServerClosedMessage;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseMainToServerMessage(value: unknown): MainToServerMessage | null {
  if (!isRecord(value)) {
    return null;
  }
  if (value.type === "shutdown") {
    return { type: "shutdown" };
  }
  if (value.type === "start") {
    if (value.dataDir !== undefined && typeof value.dataDir !== "string") {
      return null;
    }
    return value.dataDir === undefined
      ? { type: "start" }
      : { type: "start", dataDir: value.dataDir };
  }
  return null;
}

export function parseServerToMainMessage(value: unknown): ServerToMainMessage | null {
  if (!isRecord(value)) {
    return null;
  }
  switch (value.type) {
    case "ready":
      if (
        typeof value.url !== "string" ||
        typeof value.port !== "number" ||
        !Number.isInteger(value.port) ||
        value.port <= 0 ||
        value.port > 65535
      ) {
        return null;
      }
      return { type: "ready", url: value.url, port: value.port };
    case "startup-error":
      if (
        typeof value.code !== "string" ||
        typeof value.message !== "string" ||
        typeof value.exitCode !== "number" ||
        !Number.isInteger(value.exitCode)
      ) {
        return null;
      }
      return {
        type: "startup-error",
        code: value.code,
        message: value.message,
        exitCode: value.exitCode,
        ...(isRecord(value.details) ? { details: value.details } : {}),
      };
    case "closed":
      return { type: "closed" };
    default:
      return null;
  }
}
