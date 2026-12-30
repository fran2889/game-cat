// Pure build configuration helpers for the staged desktop app.
//
// `scripts/package-desktop.mjs` consumes the staged payload in
// `desktop/build/app` (root dist, compiled shell, migrations, resources,
// production node_modules, notices, and the Electron-ABI better-sqlite3
// addon) and runs electron-builder once for the selected platform targets.
// Desktop artifacts are unsigned non-release builds; OS code signing and
// notarization are intentionally not configured.
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const desktopDir = __dirname;
const stageDir = join(desktopDir, "build", "app");
const electronDist = join(desktopDir, "node_modules", "electron", "dist");
const resourcesDir = join(desktopDir, "resources");

const ELECTRON_VERSION = "45.8.2";
const DEFAULT_UPDATE_FEED_URL = "https://github.com/fran2889/steam-cat/releases/latest/download";

const SUPPORTED_ARCHITECTURES = Object.freeze({
  linux: Object.freeze(["x64"]),
  mac: Object.freeze(["x64", "arm64"]),
  win: Object.freeze(["x64"]),
});

const DEFAULT_TARGETS = Object.freeze({
  linux: Object.freeze(["AppImage", "deb"]),
  mac: Object.freeze(["dmg", "zip"]),
  win: Object.freeze(["nsis"]),
});

const PLATFORM_LABELS = Object.freeze({
  linux: "Linux",
  mac: "macOS",
  win: "Windows",
});

const HOST_PLATFORM_MAP = Object.freeze({
  linux: "linux",
  darwin: "mac",
  win32: "win",
});

function readEnv(env, name) {
  const value = env?.[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function platformForHost(hostPlatform) {
  const platform = HOST_PLATFORM_MAP[hostPlatform] ?? hostPlatform;
  if (!Object.prototype.hasOwnProperty.call(DEFAULT_TARGETS, platform)) {
    throw new Error(`unsupported desktop packaging host platform: ${hostPlatform}`);
  }
  return platform;
}

function parsePackageArgs(argv, { hostPlatform = process.platform, hostArch = process.arch } = {}) {
  let platform;
  let arch;
  let targets;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--platform" || arg === "--arch" || arg === "--target") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--") || value === "") {
        throw new Error(`${arg} requires a value`);
      }
      index += 1;
      if (arg === "--platform") {
        platform = value;
      } else if (arg === "--arch") {
        arch = value;
      } else {
        targets = value
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item !== "");
        if (targets.length === 0) {
          throw new Error("--target requires at least one target name");
        }
      }
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }

  const host = platformForHost(hostPlatform);
  platform ??= host;
  if (!Object.prototype.hasOwnProperty.call(DEFAULT_TARGETS, platform)) {
    throw new Error(`unknown desktop packaging platform: ${platform}`);
  }
  if (platform !== host) {
    throw new Error(
      `packaging ${PLATFORM_LABELS[platform]} targets must run on ${PLATFORM_LABELS[platform]}; host is ${PLATFORM_LABELS[host]}`,
    );
  }

  arch ??= hostArch;
  const supportedArchitectures = SUPPORTED_ARCHITECTURES[platform];
  if (!supportedArchitectures.includes(arch)) {
    throw new Error(
      `unsupported architecture "${arch}" for ${PLATFORM_LABELS[platform]} packaging (supported: ${supportedArchitectures.join(", ")})`,
    );
  }
  if (arch !== hostArch) {
    throw new Error(
      `packaging ${PLATFORM_LABELS[platform]} ${arch} must run on a matching ${arch} host; host architecture is ${hostArch}`,
    );
  }

  const allowedTargets = DEFAULT_TARGETS[platform];
  const selectedTargets = targets ?? [...allowedTargets];
  if (selectedTargets.length === 0) {
    throw new Error("at least one desktop packaging target is required");
  }
  const dedupedTargets = [...new Set(selectedTargets)];
  for (const target of dedupedTargets) {
    if (!allowedTargets.includes(target)) {
      throw new Error(
        `unsupported ${PLATFORM_LABELS[platform]} target "${target}" (supported: ${allowedTargets.join(", ")})`,
      );
    }
  }

  return { platform, targets: dedupedTargets, arch };
}

function resolveUpdateFeedUrl(env = process.env) {
  const override = readEnv(env, "STEAM_CAT_UPDATE_FEED_URL");
  const raw = override ?? DEFAULT_UPDATE_FEED_URL;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("STEAM_CAT_UPDATE_FEED_URL must be a valid https URL");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("STEAM_CAT_UPDATE_FEED_URL must use https");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("STEAM_CAT_UPDATE_FEED_URL must not contain credentials");
  }
  return raw.replace(/\/+$/, "");
}

function resolveUpdateManifestSigning(env = process.env) {
  const signingKey = readEnv(env, "ELECTRON_BUILDER_UPDATE_SIGN_KEY");
  const signingKeyFile = readEnv(env, "ELECTRON_BUILDER_UPDATE_SIGN_KEY_FILE");
  if (signingKey !== undefined) {
    return {
      configured: true,
      keySource: "ELECTRON_BUILDER_UPDATE_SIGN_KEY",
      signingKey,
      signingKeyFile: null,
    };
  }
  if (signingKeyFile !== undefined) {
    return {
      configured: true,
      keySource: "ELECTRON_BUILDER_UPDATE_SIGN_KEY_FILE",
      signingKey: null,
      signingKeyFile,
    };
  }
  return {
    configured: false,
    keySource: null,
    signingKey: null,
    signingKeyFile: null,
  };
}

function embedUpdateManifestPublicKey(context) {
  const policyPath = join(stageDir, "update-policy.json");
  if (!existsSync(policyPath)) {
    return;
  }
  let policy;
  try {
    policy = JSON.parse(readFileSync(policyPath, "utf8"));
  } catch {
    throw new Error("staged update-policy.json is invalid");
  }
  if (
    policy.updateManifestSigned !== true ||
    typeof policy.updateManifestPublicKey !== "string" ||
    policy.updateManifestPublicKey.trim() === ""
  ) {
    return;
  }
  // electron-builder 26 writes app-update.yml from the publish config again
  // inside each target (AppImage/deb/mac/NSIS); add the public key to the
  // already schema-validated publish entries so those writes embed it too.
  const publish = context.packager.config.publish;
  const publishEntries = Array.isArray(publish) ? publish : publish == null ? [] : [publish];
  for (const entry of publishEntries) {
    if (typeof entry === "object" && entry !== null && !Array.isArray(entry)) {
      entry.updateManifestPublicKey = policy.updateManifestPublicKey;
    }
  }
  const resourcesDir = context.packager.getResourcesDir(context.appOutDir);
  const appUpdatePath = join(resourcesDir, "app-update.yml");
  if (!existsSync(appUpdatePath)) {
    return;
  }
  const current = readFileSync(appUpdatePath, "utf8");
  if (/^updateManifestPublicKey:/m.test(current)) {
    return;
  }
  const line = `updateManifestPublicKey: ${JSON.stringify(policy.updateManifestPublicKey)}\n`;
  writeFileSync(appUpdatePath, `${current}${current.endsWith("\n") ? "" : "\n"}${line}`, {
    encoding: "utf8",
  });
}

function createDesktopConfig(env = process.env) {
  const updateFeedUrl = resolveUpdateFeedUrl(env);
  const updateSigning = resolveUpdateManifestSigning(env);
  const macConfig = {
    target: [...DEFAULT_TARGETS.mac],
    category: "public.app-category.utilities",
    artifactName: "${productName}-${version}-mac-${arch}-unsigned.${ext}",
    identity: null,
    hardenedRuntime: false,
    notarize: false,
    forceCodeSigning: false,
  };
  const winConfig = {
    target: [...DEFAULT_TARGETS.win],
    artifactName: "${productName}-${version}-win-${arch}-unsigned.${ext}",
    executableName: "steam-cat",
    signExecutable: false,
    verifyUpdateCodeSignature: false,
    forceCodeSigning: false,
  };
  const sharedFiles = [
    "package.json",
    "dist/**/*",
    "desktop/dist/**/*",
    "migrations/**/*",
    "resources/**/*",
    "LICENSE",
    "GPL-NOTICE.txt",
    "THIRD-PARTY-NOTICES.txt",
    "node_modules/**/*",
    "!node_modules/.cache/**/*",
    "!.steam-cat-*",
  ];
  const extraResources = [
    { from: join(stageDir, "LICENSE"), to: "LICENSE" },
    { from: join(stageDir, "GPL-NOTICE.txt"), to: "GPL-NOTICE.txt" },
    { from: join(stageDir, "THIRD-PARTY-NOTICES.txt"), to: "THIRD-PARTY-NOTICES.txt" },
    { from: join(stageDir, "update-policy.json"), to: "update-policy.json" },
    { from: join(electronDist, "LICENSE"), to: "LICENSE.electron.txt" },
    { from: join(electronDist, "LICENSES.chromium.html"), to: "LICENSES.chromium.html" },
  ];

  const config = {
    appId: "io.github.fran2889.steam-cat",
    productName: "steam-cat",
    copyright: "Copyright (C) 2026 Fran",
    electronVersion: ELECTRON_VERSION,
    // The stage's better-sqlite3 is already rebuilt for Electron's ABI by
    // scripts/build-desktop.mjs; never let electron-builder rebuild or replace it.
    npmRebuild: false,
    asar: true,
    asarUnpack: ["node_modules/better-sqlite3/**"],
    directories: {
      buildResources: resourcesDir,
      output: join(desktopDir, "build", "artifacts"),
    },
    files: sharedFiles,
    extraResources,
    // Generic update feed written into resources/app-update.yml. Local builds
    // still pass publish:"never"; metadata is signed locally after packaging.
    publish: [{ provider: "generic", url: updateFeedUrl }],
    // Runs after electron-builder writes app-update.yml and before targets are
    // assembled, so signed builds embed the update-manifest public key in every
    // artifact (including AppImage/DMG/NSIS payloads).
    afterPack: embedUpdateManifestPublicKey,
    // All artifact names carry the unsigned/non-release marker because OS
    // code signing is not configured by this pipeline.
    linux: {
      target: [...DEFAULT_TARGETS.linux],
      artifactName: "${productName}-${version}-linux-${arch}-unsigned.${ext}",
      executableName: "steam-cat",
      category: "Utility",
      synopsis: "A local, read-first view of a Steam library",
      description:
        "steam-cat is a local, read-first view of a Steam library with Smart Collections and metadata.",
      maintainer: "Fran <fran2889@users.noreply.github.com>",
      vendor: "steam-cat",
    },
    deb: {
      priority: "optional",
      packageCategory: "utils",
    },
    mac: macConfig,
    win: winConfig,
    nsis: {
      deleteAppDataOnUninstall: false,
      license: join(stageDir, "LICENSE"),
    },
  };
  // electron-builder 26.18.0's config schema predates updateManifest; keep the
  // signing metadata available to steam-cat's own packager/scripts without
  // tripping the pinned builder's strict schema validation.
  Object.defineProperty(config, "updateManifest", {
    value: updateSigning.configured
      ? {
          ...(updateSigning.signingKey === null ? {} : { signingKey: updateSigning.signingKey }),
          ...(updateSigning.signingKeyFile === null
            ? {}
            : { signingKeyFile: updateSigning.signingKeyFile }),
          publicKey: null,
        }
      : false,
    enumerable: false,
    configurable: true,
  });
  return config;
}

module.exports = {
  ELECTRON_VERSION,
  DEFAULT_UPDATE_FEED_URL,
  SUPPORTED_ARCHITECTURES,
  DEFAULT_TARGETS,
  PLATFORM_LABELS,
  platformForHost,
  parsePackageArgs,
  readEnv,
  resolveUpdateFeedUrl,
  resolveUpdateManifestSigning,
  embedUpdateManifestPublicKey,
  createDesktopConfig,
};
