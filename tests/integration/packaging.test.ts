import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { collectBundledDependencyLines } from "../../scripts/desktop-notices.ts";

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

const DEFAULT_UPDATE_FEED_URL = "https://github.com/fran2889/steam-cat/releases/latest/download";

describe("desktop packaging layout", () => {
  it("keeps Electron and packaging tooling out of the CLI package graph", () => {
    const rootDeps = { ...PACKAGE.dependencies, ...PACKAGE.devDependencies };
    expect(Object.keys(rootDeps).filter((name) => /electron/.test(name))).toEqual([]);
    expect(PACKAGE.files).not.toContain("desktop");
    expect(DESKTOP_PACKAGE.devDependencies.electron).toBe("45.7.0");
    expect(DESKTOP_PACKAGE.devDependencies["electron-builder"]).toMatch(/^\d+\.\d+\.\d+$/);
    expect(DESKTOP_PACKAGE.devDependencies["electron-updater"]).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("configures one Linux pipeline for unsigned AppImage and deb artifacts", () => {
    const require = createRequire(import.meta.url);
    const configPath = join(ROOT, "desktop/electron-builder.config.cjs");
    expect(existsSync(configPath)).toBe(true);
    const configModule = require(configPath) as {
      createDesktopConfig: (env: Record<string, string>) => {
        electronVersion?: string;
        npmRebuild?: boolean;
        asarUnpack?: string[];
        linux?: { target?: unknown; executableName?: string };
        extraResources?: unknown[];
      };
    };
    const config = configModule.createDesktopConfig({});
    expect(config.electronVersion).toBe("45.7.0");
    expect(config.npmRebuild).toBe(false);
    expect(config.asarUnpack).toEqual(
      expect.arrayContaining([expect.stringMatching(/better-sqlite3/)]),
    );
    expect(config.linux?.target).toEqual(expect.arrayContaining(["AppImage", "deb"]));
    expect(config.linux?.executableName).toBe("steam-cat");
    expect(config.extraResources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ to: "GPL-NOTICE.txt" }),
        expect.objectContaining({ to: "THIRD-PARTY-NOTICES.txt" }),
        expect.objectContaining({ to: "LICENSE" }),
        expect.objectContaining({ to: "update-policy.json" }),
      ]),
    );
  });

  it("configures the generic update feed with env override and fail-closed validation", () => {
    const require = createRequire(import.meta.url);
    const configModule = require(join(ROOT, "desktop/electron-builder.config.cjs")) as {
      createDesktopConfig: (env: Record<string, string>) => {
        publish?: Array<{ provider?: string; url?: string }>;
        updateManifest?: unknown;
      };
      helpers: {
        DEFAULT_UPDATE_FEED_URL: string;
        resolveUpdateFeedUrl: (env: Record<string, string>) => string;
        resolveUpdateManifestSigning: (env: Record<string, string>) => {
          configured: boolean;
          keySource: string | null;
        };
      };
    };
    const config = configModule.createDesktopConfig({});
    expect(configModule.helpers.DEFAULT_UPDATE_FEED_URL).toBe(DEFAULT_UPDATE_FEED_URL);
    expect(config.publish).toEqual([{ provider: "generic", url: DEFAULT_UPDATE_FEED_URL }]);
    expect(config.updateManifest).toBe(false);

    const overridden = configModule.createDesktopConfig({
      STEAM_CAT_UPDATE_FEED_URL: "https://updates.example.test/steam-cat/",
      ELECTRON_BUILDER_UPDATE_SIGN_KEY_FILE: "update-key.pem",
    });
    expect(overridden.publish).toEqual([
      { provider: "generic", url: "https://updates.example.test/steam-cat" },
    ]);
    expect(overridden.updateManifest).toMatchObject({ signingKeyFile: "update-key.pem" });
    expect(configModule.helpers.resolveUpdateManifestSigning({})).toMatchObject({
      configured: false,
      keySource: null,
    });
    expect(() =>
      configModule.helpers.resolveUpdateFeedUrl({ STEAM_CAT_UPDATE_FEED_URL: "not a url" }),
    ).toThrow(/STEAM_CAT_UPDATE_FEED_URL/);
    expect(() =>
      configModule.helpers.resolveUpdateFeedUrl({
        STEAM_CAT_UPDATE_FEED_URL: "http://updates.example.test/steam-cat",
      }),
    ).toThrow(/https/i);
    expect(() =>
      configModule.helpers.resolveUpdateFeedUrl({
        STEAM_CAT_UPDATE_FEED_URL: "https://user:pass@updates.example.test/steam-cat",
      }),
    ).toThrow(/credentials/i);
  });

  it("configures macOS DMG+zip and Windows NSIS targets from the same stage", () => {
    const require = createRequire(import.meta.url);
    const configModule = require(join(ROOT, "desktop/electron-builder.config.cjs")) as {
      createDesktopConfig: (env: Record<string, string>) => {
        mac?: { target?: unknown; artifactName?: string };
        win?: { target?: unknown; artifactName?: string };
        linux?: { artifactName?: string };
      };
    };
    const config = configModule.createDesktopConfig({});
    expect(config.mac?.target).toEqual(expect.arrayContaining(["dmg", "zip"]));
    expect(config.win?.target).toEqual(expect.arrayContaining(["nsis"]));
    expect(config.mac?.artifactName).toBe("${productName}-${version}-mac-${arch}-unsigned.${ext}");
    expect(config.win?.artifactName).toBe("${productName}-${version}-win-${arch}-unsigned.${ext}");
    expect(config.linux?.artifactName).toBe(
      "${productName}-${version}-linux-${arch}-unsigned.${ext}",
    );
  });

  it("ships GPL, corresponding-source, and third-party notices", () => {
    const gpl = readFileSync(join(ROOT, "desktop/resources/GPL-NOTICE.txt"), "utf8");
    expect(gpl).toContain("GPL-3.0-only");
    expect(gpl).toContain("@APP_VERSION@");
    expect(gpl).toContain("@SOURCE_URL@");
    expect(gpl).toContain("LICENSE");
    expect(gpl).toContain("unsigned non-release");
    expect(gpl).not.toContain("This desktop build is unsigned");
    const thirdParty = readFileSync(
      join(ROOT, "desktop/resources/THIRD-PARTY-NOTICES.txt"),
      "utf8",
    );
    expect(thirdParty).toContain("Electron");
    expect(thirdParty).toContain("electron-updater @ELECTRON_UPDATER_VERSION@");
    expect(thirdParty).toContain("@BUNDLED_UPDATER_DEPENDENCIES@");
    expect(thirdParty).toContain("@RUNTIME_DEPENDENCIES@");
    expect(thirdParty).toContain("HLTB");
  });

  it("lists transitive electron-updater dependencies bundled into the desktop main process", () => {
    const desktopLock = JSON.parse(
      readFileSync(join(ROOT, "desktop/package-lock.json"), "utf8"),
    ) as { packages?: unknown };
    const lines = collectBundledDependencyLines(desktopLock, "electron-updater");
    for (const expected of [
      "builder-util-runtime@",
      "fs-extra@",
      "js-yaml@",
      "lazy-val@",
      "lodash.escaperegexp@",
      "lodash.isequal@",
      "semver@7.8.6 (ISC)",
      "tiny-typed-emitter@",
      "argparse@",
      "graceful-fs@",
    ]) {
      expect(lines.some((line) => line.includes(expected))).toBe(true);
    }
    expect(lines.some((line) => line.includes("electron-updater@"))).toBe(false);

    const nested = collectBundledDependencyLines(
      {
        packages: {
          "node_modules/entry": {
            version: "1.0.0",
            license: "MIT",
            dependencies: { a: "1", shared: "1" },
          },
          "node_modules/a": {
            version: "1.0.0",
            license: "MIT",
            dependencies: { shared: "2" },
          },
          "node_modules/a/node_modules/shared": { version: "2.0.0", license: "ISC" },
          "node_modules/shared": { version: "1.0.0", license: "MIT" },
          "node_modules/unrelated": { version: "9.0.0", license: "MIT" },
        },
      },
      "entry",
    );
    expect(nested).toEqual(["  a@1.0.0 (MIT)", "  shared@1.0.0 (MIT)", "  shared@2.0.0 (ISC)"]);
  });

  it("uses the same staged server, client, migrations, resources, and notices on every platform", () => {
    const require = createRequire(import.meta.url);
    const configPath = join(ROOT, "desktop/electron-builder.config.cjs");
    const configModule = require(configPath) as {
      createDesktopConfig: (env: Record<string, string>) => {
        files?: string[];
        extraResources?: Array<{ to?: string }>;
      };
    };
    const config = configModule.createDesktopConfig({});
    for (const required of [
      "package.json",
      "dist/**/*",
      "desktop/dist/**/*",
      "migrations/**/*",
      "resources/**/*",
      "LICENSE",
      "GPL-NOTICE.txt",
      "THIRD-PARTY-NOTICES.txt",
    ]) {
      expect(config.files).toContain(required);
    }
    expect((config.extraResources ?? []).map((entry) => entry.to)).toEqual(
      expect.arrayContaining([
        "LICENSE",
        "GPL-NOTICE.txt",
        "THIRD-PARTY-NOTICES.txt",
        "LICENSE.electron.txt",
        "LICENSES.chromium.html",
      ]),
    );
    const withSigningEnv = configModule.createDesktopConfig({
      CSC_LINK: "test-cert-placeholder",
      APPLE_ID: "release@example.test",
      APPLE_APP_SPECIFIC_PASSWORD: "test-placeholder",
      APPLE_TEAM_ID: "TEAMID1234",
      WIN_CSC_LINK: "test-win-cert-placeholder",
    });
    expect(withSigningEnv.files).toEqual(config.files);
    expect(withSigningEnv.extraResources).toEqual(config.extraResources);
  });
});

describe("desktop unsigned artifact configuration", () => {
  type DesktopConfig = {
    mac?: {
      identity?: string | null;
      hardenedRuntime?: boolean;
      notarize?: boolean;
      forceCodeSigning?: boolean;
      artifactName?: string;
      entitlements?: string;
      entitlementsInherit?: string;
    };
    win?: {
      signExecutable?: boolean;
      verifyUpdateCodeSignature?: boolean;
      forceCodeSigning?: boolean;
      artifactName?: string;
      signtoolOptions?: { publisherName?: string };
    };
    [key: string]: unknown;
  };

  function configFor(env: Record<string, string>): DesktopConfig {
    const require = createRequire(import.meta.url);
    return (
      require(join(ROOT, "desktop/electron-builder.config.cjs")) as {
        createDesktopConfig: (env: Record<string, string>) => DesktopConfig;
      }
    ).createDesktopConfig(env);
  }

  it("ignores release signing environment and always produces unsigned non-release artifacts", () => {
    const config = configFor({
      CSC_LINK: "test-cert-placeholder",
      CSC_KEY_PASSWORD: "test-password-placeholder",
      APPLE_ID: "release@example.test",
      APPLE_APP_SPECIFIC_PASSWORD: "test-app-password-placeholder",
      APPLE_TEAM_ID: "TEAMID1234",
      WIN_CSC_LINK: "test-win-cert-placeholder",
      WIN_CSC_KEY_PASSWORD: "test-win-password-placeholder",
      WIN_PUBLISHER_NAME: "Example Publisher",
    });
    expect(config.mac).toMatchObject({
      identity: null,
      hardenedRuntime: false,
      notarize: false,
      forceCodeSigning: false,
      artifactName: "${productName}-${version}-mac-${arch}-unsigned.${ext}",
    });
    expect(config.mac?.entitlements).toBeUndefined();
    expect(config.mac?.entitlementsInherit).toBeUndefined();
    expect(config.win).toMatchObject({
      signExecutable: false,
      verifyUpdateCodeSignature: false,
      forceCodeSigning: false,
      artifactName: "${productName}-${version}-win-${arch}-unsigned.${ext}",
    });
    expect(config.win?.signtoolOptions).toBeUndefined();
  });
});

describe("desktop packaging CLI selection", () => {
  function helpers() {
    const require = createRequire(import.meta.url);
    return require(join(ROOT, "desktop/build-config.cjs")) as {
      SUPPORTED_ARCHITECTURES: Record<string, string[]>;
      parsePackageArgs: (
        argv: string[],
        context: { hostPlatform: string; hostArch: string },
      ) => { platform: string; targets: string[]; arch: string };
    };
  }

  it("documents the supported per-platform architectures and defaults to Linux", () => {
    expect(helpers().SUPPORTED_ARCHITECTURES).toEqual({
      linux: ["x64"],
      mac: ["x64", "arm64"],
      win: ["x64"],
    });
    expect(helpers().parsePackageArgs([], { hostPlatform: "linux", hostArch: "x64" })).toEqual({
      platform: "linux",
      targets: ["AppImage", "deb"],
      arch: "x64",
    });
  });

  it("selects macOS DMG+zip and Windows NSIS targets with explicit targets and arches", () => {
    expect(
      helpers().parsePackageArgs(["--platform", "mac", "--arch", "arm64"], {
        hostPlatform: "darwin",
        hostArch: "arm64",
      }),
    ).toEqual({ platform: "mac", targets: ["dmg", "zip"], arch: "arm64" });
    expect(
      helpers().parsePackageArgs(["--platform", "win", "--target", "nsis"], {
        hostPlatform: "win32",
        hostArch: "x64",
      }),
    ).toEqual({ platform: "win", targets: ["nsis"], arch: "x64" });
    expect(
      helpers().parsePackageArgs(["--target", "AppImage"], {
        hostPlatform: "linux",
        hostArch: "x64",
      }),
    ).toEqual({ platform: "linux", targets: ["AppImage"], arch: "x64" });
  });

  it.each([
    ["macOS packaging on Linux", ["--platform", "mac"], { hostPlatform: "linux", hostArch: "x64" }],
    [
      "Windows packaging on Linux",
      ["--platform", "win"],
      { hostPlatform: "linux", hostArch: "x64" },
    ],
    ["unsupported Linux arch", ["--arch", "arm64"], { hostPlatform: "linux", hostArch: "x64" }],
    [
      "macOS arm64 packaging on an x64 host",
      ["--platform", "mac", "--arch", "arm64"],
      { hostPlatform: "darwin", hostArch: "x64" },
    ],
    ["unknown platform", ["--platform", "solaris"], { hostPlatform: "linux", hostArch: "x64" }],
    ["unknown target", ["--target", "msi"], { hostPlatform: "linux", hostArch: "x64" }],
    ["unknown flag", ["--publish"], { hostPlatform: "linux", hostArch: "x64" }],
  ])("rejects invalid selection: %s", (_label, argv, context) => {
    expect(() => helpers().parsePackageArgs(argv, context)).toThrow();
  });
});

describe("publish-ready package", () => {
  it("declares the bin, files whitelist, prepare build, and Node floor", () => {
    expect(PACKAGE.bin["steam-cat"]).toBe("dist/server/cli.js");
    expect(PACKAGE.files).toContain("dist");
    expect(PACKAGE.files).toContain("migrations");
    expect(PACKAGE.engines.node).toBe("24.x");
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
