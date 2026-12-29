import { posix, win32 } from "node:path";

/**
 * Wrapper-only Electron profile directory. It must never equal the v1
 * steam-cat data directory default (`steam-cat`); macOS in particular puts both
 * Electron's default userData and the v1 data directory under
 * `~/Library/Application Support/steam-cat`.
 */
export function desktopUserDataPath(appDataPath: string): string {
  const joiner = appDataPath.includes("\\") ? win32.join : posix.join;
  return joiner(appDataPath, "steam-cat-desktop");
}
