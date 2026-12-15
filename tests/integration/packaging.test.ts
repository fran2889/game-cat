import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..", "..");
const PACKAGE = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
  bin: Record<string, string>;
  files: string[];
  engines: { node: string };
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  exports?: Record<string, string>;
  main?: string;
};
const DESKTOP_PACKAGE = JSON.parse(readFileSync(join(ROOT, "desktop/package.json"), "utf8")) as {
  devDependencies: Record<string, string>;
};

describe("desktop packaging layout", () => {
  it("keeps Electron and packaging tooling out of the CLI package graph", () => {
    const rootDeps = { ...PACKAGE.dependencies, ...PACKAGE.devDependencies };
    expect(Object.keys(rootDeps).filter((name) => /electron/.test(name))).toEqual([]);
    expect(PACKAGE.files).not.toContain("desktop");
    expect(DESKTOP_PACKAGE.devDependencies.electron).toBe("45.7.0");
    expect(DESKTOP_PACKAGE.devDependencies["electron-builder"]).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("configures one Linux pipeline for unsigned AppImage and deb artifacts", () => {
    const require = createRequire(import.meta.url);
    const configPath = join(ROOT, "desktop/electron-builder.config.cjs");
    expect(existsSync(configPath)).toBe(true);
    const config = require(configPath) as {
      electronVersion?: string;
      npmRebuild?: boolean;
      asarUnpack?: string[];
      linux?: { target?: unknown; executableName?: string };
      extraResources?: unknown[];
    };
    expect(config.electronVersion).toBe("45.7.0");
    expect(config.npmRebuild).toBe(false);
    expect(config.asarUnpack).toEqual(
      expect.arrayContaining([expect.stringMatching(/better-sqlite3/)]),
    );
    expect(config.linux?.target).toEqual(expect.arrayContaining(["AppImage", "deb"]));
    expect(config.linux?.executableName).toBe("game-cat");
    expect(config.extraResources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ to: "GPL-NOTICE.txt" }),
        expect.objectContaining({ to: "THIRD-PARTY-NOTICES.txt" }),
        expect.objectContaining({ to: "LICENSE" }),
      ]),
    );
  });

  it("ships GPL, corresponding-source, and third-party notices", () => {
    const gpl = readFileSync(join(ROOT, "desktop/resources/GPL-NOTICE.txt"), "utf8");
    expect(gpl).toContain("GPL-3.0-only");
    expect(gpl).toContain("@APP_VERSION@");
    expect(gpl).toContain("@SOURCE_URL@");
    expect(gpl).toContain("LICENSE");
    const thirdParty = readFileSync(
      join(ROOT, "desktop/resources/THIRD-PARTY-NOTICES.txt"),
      "utf8",
    );
    expect(thirdParty).toContain("Electron");
    expect(thirdParty).toContain("@RUNTIME_DEPENDENCIES@");
    expect(thirdParty).toContain("HLTB");
  });
});

describe("publish-ready package", () => {
  it("declares the bin, files whitelist, prepare build, and Node floor", () => {
    expect(PACKAGE.bin["game-cat"]).toBe("dist/server/cli.js");
    expect(PACKAGE.files).toContain("dist");
    expect(PACKAGE.files).toContain("migrations");
    expect(PACKAGE.engines.node).toBe(">=24");
    expect(PACKAGE.scripts.prepare).toBe("npm run build");
    expect(PACKAGE.main).toBe("./dist/server/index.js");
    expect(PACKAGE.exports?.["."]).toBe("./dist/server/index.js");
  });

  it("includes migrations in the packed file list", () => {
    const result = spawnSync(
      process.platform === "win32" ? "npm.cmd" : "npm",
      ["pack", "--dry-run", "--json", "--ignore-scripts"],
      { cwd: ROOT, encoding: "utf8", timeout: 60_000 },
    );
    expect(result.status).toBe(0);
    const packed = JSON.parse(result.stdout.trim()) as Array<{
      files: Array<{ path: string }>;
    }>;
    const paths = packed[0]?.files.map((file) => file.path) ?? [];
    expect(paths).toContain("migrations/0001_initial.sql");
    expect(paths).toContain("README.md");
    expect(paths).toContain("LICENSE");
  });
});
