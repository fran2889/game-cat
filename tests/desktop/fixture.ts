import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { SteamFixture } from "../helpers/steam-fixture.ts";

export const ROOT = resolve(import.meta.dirname, "../..");
export const DESKTOP_APP_DIR = join(ROOT, "desktop", "build", "app");

const requireDesktop = createRequire(join(ROOT, "desktop", "package.json"));

/** The Electron executable installed for the desktop toolchain only. */
export function electronExecutable(): string {
  return requireDesktop("electron") as string;
}

export function packageVersion(): string {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string };
  return pkg.version;
}

export interface DesktopFixtureOptions {
  /** Set to false to omit the Steam Web API key and route to onboarding. */
  apiKey?: boolean;
}

export interface DesktopFixture {
  steam: SteamFixture;
  dataDir: string;
  /** Test-double file that records every URL handed to OS external-open. */
  externalOpenLog: string;
  /** Isolated Electron profile directory passed as `XDG_CONFIG_HOME`. */
  profileDir: string;
  dispose(): void;
}

/**
 * A synthetic Steam tree plus a v1 data directory with a configured key so the
 * UI opens on the Library instead of onboarding. The caller passes the data
 * directory explicitly to the desktop shell.
 */
export function makeDesktopFixture(options: DesktopFixtureOptions = {}): DesktopFixture {
  const steam = new SteamFixture();
  steam.writeLoginUsers();
  steam.writeLocalConfig({
    "620": { playtime: 612, lastPlayed: 1_712_200_000 },
    "570": { playtime: 0, lastPlayed: null },
  });
  steam.writeManifest(steam.root, 620, {
    name: "Portal 2",
    stateFlags: 4,
    sizeOnDisk: 13_200_000_000,
    lastPlayed: 1_712_200_000,
  });
  steam.writeManifest(steam.root, 570, {
    name: "Dota 2",
    stateFlags: 0,
    sizeOnDisk: 1_000_000,
  });

  const dataDir = mkdtempSync(join(tmpdir(), "steam-cat-desktop-data-"));
  const config = options.apiKey === false ? {} : { steamApiKey: "desktop-e2e-key" };
  writeFileSync(join(dataDir, "config.json"), `${JSON.stringify(config)}\n`, { mode: 0o600 });
  const profileDir = mkdtempSync(join(tmpdir(), "steam-cat-desktop-profile-"));

  return {
    steam,
    dataDir,
    externalOpenLog: join(dataDir, "desktop-external-open.log"),
    profileDir,
    dispose() {
      steam.dispose();
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(profileDir, { recursive: true, force: true });
    },
  };
}

/** URLs recorded by the desktop main-process external-open test double. */
export function readOpenedUrls(logPath: string): string[] {
  if (!existsSync(logPath)) {
    return [];
  }
  return readFileSync(logPath, "utf8")
    .split("\n")
    .filter((line) => line !== "");
}

export interface DirectorySnapshotEntry {
  path: string;
  type: "file" | "directory";
  size: number;
  sha256: string | null;
}

/**
 * Content and shape snapshot of a directory tree, used to prove that desktop
 * link handoff never writes inside the synthetic Steam root.
 */
export function snapshotDirectory(root: string): DirectorySnapshotEntry[] {
  const entries: DirectorySnapshotEntry[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name);
      const path = relative(root, absolute);
      if (entry.isDirectory()) {
        entries.push({ path, type: "directory", size: 0, sha256: null });
        walk(absolute);
      } else if (entry.isFile()) {
        const content = readFileSync(absolute);
        entries.push({
          path,
          type: "file",
          size: content.byteLength,
          sha256: createHash("sha256").update(content).digest("hex"),
        });
      } else {
        entries.push({ path, type: "file", size: 0, sha256: "non-regular" });
      }
    }
  };
  walk(root);
  return entries.sort((left, right) => left.path.localeCompare(right.path));
}

export function desktopEnv(
  steamRoot: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  const base: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith("STEAM_CAT_") && key !== "ELECTRON_RUN_AS_NODE") {
      base[key] = value;
    }
  }
  return {
    ...base,
    STEAM_CAT_STEAM_ROOT: steamRoot,
    // Desktop smoke and lifecycle runs are offline: no startup all+Fetch work.
    STEAM_CAT_DESKTOP_TEST_DISABLE_STARTUP_REFRESH: "1",
    ...extra,
  };
}
