import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

export interface DesktopFixture {
  steam: SteamFixture;
  dataDir: string;
  /** Isolated Electron profile directory passed as `XDG_CONFIG_HOME`. */
  profileDir: string;
  dispose(): void;
}

/**
 * A synthetic Steam tree plus a v1 data directory with a configured key so the
 * UI opens on the Library instead of onboarding. The caller passes the data
 * directory explicitly to the desktop shell.
 */
export function makeDesktopFixture(): DesktopFixture {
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

  const dataDir = mkdtempSync(join(tmpdir(), "game-cat-desktop-data-"));
  writeFileSync(
    join(dataDir, "config.json"),
    `${JSON.stringify({ steamApiKey: "desktop-e2e-key" })}\n`,
    { mode: 0o600 },
  );
  const profileDir = mkdtempSync(join(tmpdir(), "game-cat-desktop-profile-"));

  return {
    steam,
    dataDir,
    profileDir,
    dispose() {
      steam.dispose();
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(profileDir, { recursive: true, force: true });
    },
  };
}

export function desktopEnv(
  steamRoot: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  const base: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith("GAME_CAT_")) {
      base[key] = value;
    }
  }
  return {
    ...base,
    GAME_CAT_STEAM_ROOT: steamRoot,
    // Desktop smoke and lifecycle runs are offline: no startup all+Fetch work.
    GAME_CAT_DESKTOP_TEST_DISABLE_STARTUP_REFRESH: "1",
    ...extra,
  };
}
