import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface UpdatePreferences {
  readonly automaticUpdateChecks: boolean;
}

export const DEFAULT_UPDATE_PREFERENCES: UpdatePreferences = Object.freeze({
  automaticUpdateChecks: true,
});

export interface LoadedUpdatePreferences {
  readonly preferences: UpdatePreferences;
  readonly warning?: string;
}

/** Wrapper-only Electron userData preference file; never the v1 data directory. */
export function preferencesFilePath(userDataPath: string): string {
  return join(userDataPath, "preferences.json");
}

export function parseUpdatePreferences(raw: unknown): UpdatePreferences {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return DEFAULT_UPDATE_PREFERENCES;
  }
  const candidate = raw as { automaticUpdateChecks?: unknown };
  if (typeof candidate.automaticUpdateChecks !== "boolean") {
    return DEFAULT_UPDATE_PREFERENCES;
  }
  return { automaticUpdateChecks: candidate.automaticUpdateChecks };
}

export function loadUpdatePreferences(filePath: string): LoadedUpdatePreferences {
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { preferences: DEFAULT_UPDATE_PREFERENCES };
    }
    return {
      preferences: DEFAULT_UPDATE_PREFERENCES,
      warning: "could not read update preferences; using defaults",
    };
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    return { preferences: parseUpdatePreferences(parsed) };
  } catch {
    return {
      preferences: DEFAULT_UPDATE_PREFERENCES,
      warning: "update preferences file is invalid; using defaults",
    };
  }
}

export function saveUpdatePreferences(filePath: string, preferences: UpdatePreferences): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const temporaryPath = `${filePath}.tmp-${process.pid}`;
  try {
    writeFileSync(
      temporaryPath,
      `${JSON.stringify({ automaticUpdateChecks: preferences.automaticUpdateChecks }, null, 2)}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
    chmodSync(temporaryPath, 0o600);
    renameSync(temporaryPath, filePath);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    throw error;
  }
}
