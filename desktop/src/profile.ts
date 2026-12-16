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

export type DefaultPlatform = "linux" | "darwin" | "win32";

export interface DefaultDataDirInput {
  readonly platform: DefaultPlatform;
  readonly homedir: string;
  readonly env: NodeJS.ProcessEnv;
}

/** Mirrors the v1 default data directory for path-separation tests and docs. */
export function v1DefaultDataDir(input: DefaultDataDirInput): string {
  if (input.platform === "win32") {
    const localAppData = input.env.LOCALAPPDATA?.trim();
    return win32.join(
      localAppData !== undefined && localAppData !== "" ? localAppData : input.homedir,
      "game-cat",
    );
  }
  if (input.platform === "darwin") {
    return posix.join(input.homedir, "Library", "Application Support", "game-cat");
  }
  const xdgDataHome = input.env.XDG_DATA_HOME?.trim();
  if (xdgDataHome !== undefined && xdgDataHome !== "") {
    return posix.join(xdgDataHome, "game-cat");
  }
  return posix.join(input.homedir, ".local", "share", "game-cat");
}

/** Mirrors Electron's per-platform appData base used for userData placement. */
export function electronAppDataPath(input: DefaultDataDirInput): string {
  if (input.platform === "win32") {
    const appData = input.env.APPDATA?.trim();
    return appData !== undefined && appData !== ""
      ? appData
      : win32.join(input.homedir, "AppData", "Roaming");
  }
  if (input.platform === "darwin") {
    return posix.join(input.homedir, "Library", "Application Support");
  }
  const xdgConfigHome = input.env.XDG_CONFIG_HOME?.trim();
  if (xdgConfigHome !== undefined && xdgConfigHome !== "") {
    return xdgConfigHome;
  }
  return posix.join(input.homedir, ".config");
}
