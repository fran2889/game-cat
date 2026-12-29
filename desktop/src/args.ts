export interface DesktopArgs {
  /** Absent when the server should resolve STEAM_CAT_DATA_DIR or the v1 default. */
  dataDir?: string;
}

export class DesktopArgsError extends Error {
  readonly code = "CONFIG_INVALID";
  readonly exitCode = 1;

  constructor(message: string) {
    super(message);
    this.name = "DesktopArgsError";
  }
}

/**
 * Parse the desktop-only flags. Electron/Chromium switches and the app path are
 * ignored; only the documented `--data-dir <path>` override is consumed.
 */
export function parseDesktopArgs(argv: readonly string[]): DesktopArgs {
  let dataDir: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--data-dir") {
      const value = argv[index + 1];
      if (value === undefined || value.trim() === "") {
        throw new DesktopArgsError("--data-dir requires a non-empty path");
      }
      dataDir = value;
      index += 1;
    } else if (arg.startsWith("--data-dir=")) {
      const value = arg.slice("--data-dir=".length);
      if (value.trim() === "") {
        throw new DesktopArgsError("--data-dir requires a non-empty path");
      }
      dataDir = value;
    }
  }
  return dataDir === undefined ? {} : { dataDir };
}
