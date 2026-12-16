import { posix, win32 } from "node:path";

/**
 * Wrapper-only Electron profile directory. It must never equal the v1
 * game-cat data directory default (`game-cat`); macOS in particular puts both
 * Electron's default userData and the v1 data directory under
 * `~/Library/Application Support/game-cat`.
 */
export function desktopUserDataPath(appDataPath: string): string {
  const joiner = appDataPath.includes("\\") ? win32.join : posix.join;
  return joiner(appDataPath, "game-cat-desktop");
}
