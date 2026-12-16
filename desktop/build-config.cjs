// Pure build configuration helpers for the staged desktop app.
//
// `scripts/package-desktop.mjs` consumes the staged payload in
// `desktop/build/app` (root dist, compiled shell, migrations, resources,
// production node_modules, notices, and the Electron-ABI better-sqlite3
// addon) and runs electron-builder once for the selected platform targets.
// Signing and notarization are driven only by release environment variables;
// absent credentials produce explicitly unsigned, non-release artifacts.
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const desktopDir = __dirname;
const stageDir = join(desktopDir, "build", "app");
const electronDist = join(desktopDir, "node_modules", "electron", "dist");
const resourcesDir = join(desktopDir, "resources");

const ELECTRON_VERSION = "45.7.0";
const DEFAULT_UPDATE_FEED_URL = "https://github.com/fran2889/game-cat/releases/latest/download";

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

function credentialGroup(env, names) {
  const missing = names.filter((name) => readEnv(env, name) === undefined);
  const present = names.filter((name) => readEnv(env, name) !== undefined);
  return { any: present.length > 0, complete: missing.length === 0, missing };
}

function resolveMacSigning(env = process.env) {
  const cscLink = readEnv(env, "CSC_LINK");
  const appleId = credentialGroup(env, [
    "APPLE_ID",
    "APPLE_APP_SPECIFIC_PASSWORD",
    "APPLE_TEAM_ID",
  ]);
  const apiKey = credentialGroup(env, ["APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"]);
  const keychain = readEnv(env, "APPLE_KEYCHAIN");
  const keychainProfile = readEnv(env, "APPLE_KEYCHAIN_PROFILE");

  if (appleId.any && !appleId.complete) {
    throw new Error(
      `macOS notarization credentials are incomplete: set ${appleId.missing.join(", ")}`,
    );
  }
  if (apiKey.any && !apiKey.complete) {
    throw new Error(
      `macOS notarization credentials are incomplete: set ${apiKey.missing.join(", ")}`,
    );
  }
  if (keychain !== undefined && keychainProfile === undefined) {
    throw new Error("macOS notarization credentials are incomplete: set APPLE_KEYCHAIN_PROFILE");
  }

  let notarization = null;
  if (appleId.complete) {
    notarization = "apple-id";
  } else if (apiKey.complete) {
    notarization = "api-key";
  } else if (keychainProfile !== undefined) {
    notarization = "keychain";
  }

  if (cscLink === undefined && notarization !== null) {
    throw new Error("macOS notarization credentials require CSC_LINK and CSC_KEY_PASSWORD");
  }

  return {
    signed: cscLink !== undefined && notarization !== null,
    // CSC_LINK is also the documented Windows fallback, so a certificate
    // without notarization credentials is not a global config error. macOS
    // packaging validates it as an incomplete release configuration.
    incomplete: cscLink !== undefined && notarization === null,
    notarization,
    passwordConfigured: readEnv(env, "CSC_KEY_PASSWORD") !== undefined,
  };
}

function resolveWindowsSigning(env = process.env) {
  const winLink = readEnv(env, "WIN_CSC_LINK");
  const cscLink = readEnv(env, "CSC_LINK");
  const linkSource =
    winLink !== undefined ? "WIN_CSC_LINK" : cscLink !== undefined ? "CSC_LINK" : null;
  const winPassword = readEnv(env, "WIN_CSC_KEY_PASSWORD");
  const cscPassword = readEnv(env, "CSC_KEY_PASSWORD");

  if (linkSource === null) {
    if (winPassword !== undefined || cscPassword !== undefined) {
      throw new Error("Windows code signing password is set without WIN_CSC_LINK or CSC_LINK");
    }
    return { signed: false, linkSource: null, publisherName: null };
  }

  return {
    signed: true,
    linkSource,
    publisherName: readEnv(env, "WIN_PUBLISHER_NAME") ?? null,
  };
}

function resolveUpdateFeedUrl(env = process.env) {
  const override = readEnv(env, "GAME_CAT_UPDATE_FEED_URL");
  const raw = override ?? DEFAULT_UPDATE_FEED_URL;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("GAME_CAT_UPDATE_FEED_URL must be a valid http(s) URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("GAME_CAT_UPDATE_FEED_URL must use http or https");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("GAME_CAT_UPDATE_FEED_URL must not contain credentials");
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

function validateUpdateSigningForPlatform(platform, env = process.env) {
  if (!resolveUpdateManifestSigning(env).configured) {
    return;
  }
  if (platform === "mac" && !resolveMacSigning(env).signed) {
    throw new Error("macOS update manifest signing requires a signed and notarized macOS build");
  }
  if (platform === "win" && !resolveWindowsSigning(env).signed) {
    throw new Error(
      "Windows update manifest signing requires Windows Authenticode signing credentials",
    );
  }
}

function validateSigningForPlatform(platform, env = process.env) {
  if (platform === "mac") {
    const macSigning = resolveMacSigning(env);
    if (macSigning.incomplete) {
      throw new Error(
        "macOS signing requires notarization credentials (APPLE_ID/APPLE_APP_SPECIFIC_PASSWORD/APPLE_TEAM_ID, APPLE_API_KEY/APPLE_API_KEY_ID/APPLE_API_ISSUER, or APPLE_KEYCHAIN_PROFILE)",
      );
    }
  } else if (platform === "win") {
    resolveWindowsSigning(env);
  }
  validateUpdateSigningForPlatform(platform, env);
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
  const macSigning = resolveMacSigning(env);
  const windowsSigning = resolveWindowsSigning(env);
  const updateFeedUrl = resolveUpdateFeedUrl(env);
  const updateSigning = resolveUpdateManifestSigning(env);
  const macUnsignedName = "${productName}-${version}-mac-${arch}-unsigned.${ext}";
  const winUnsignedName = "${productName}-${version}-win-${arch}-unsigned.${ext}";
  const macConfig = {
    target: [...DEFAULT_TARGETS.mac],
    category: "public.app-category.utilities",
    artifactName: macSigning.signed
      ? "${productName}-${version}-mac-${arch}.${ext}"
      : macUnsignedName,
    ...(macSigning.signed
      ? {
          identity: "Developer ID Application",
          hardenedRuntime: true,
          entitlements: join(resourcesDir, "entitlements.mac.plist"),
          entitlementsInherit: join(resourcesDir, "entitlements.mac.inherit.plist"),
          notarize: true,
          forceCodeSigning: true,
        }
      : {
          identity: null,
          hardenedRuntime: false,
          notarize: false,
          forceCodeSigning: false,
        }),
  };
  const winConfig = {
    target: [...DEFAULT_TARGETS.win],
    artifactName: windowsSigning.signed
      ? "${productName}-${version}-win-${arch}.${ext}"
      : winUnsignedName,
    executableName: "game-cat",
    signExecutable: windowsSigning.signed,
    verifyUpdateCodeSignature: windowsSigning.signed,
    forceCodeSigning: windowsSigning.signed,
    ...(windowsSigning.signed && windowsSigning.publisherName !== null
      ? { signtoolOptions: { publisherName: windowsSigning.publisherName } }
      : {}),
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
    "!.game-cat-*",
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
    appId: "io.github.fran2889.game-cat",
    productName: "game-cat",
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
    // Artifact names are per platform so signed release artifacts never carry
    // the unsigned/non-release marker.
    linux: {
      target: [...DEFAULT_TARGETS.linux],
      artifactName: "${productName}-${version}-linux-${arch}-unsigned.${ext}",
      executableName: "game-cat",
      category: "Utility",
      synopsis: "A local, read-first view of a Steam library",
      description:
        "game-cat is a local, read-first view of a Steam library with Smart Collections and metadata.",
      maintainer: "Fran <fran2889@users.noreply.github.com>",
      vendor: "game-cat",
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
  // signing metadata available to game-cat's own packager/scripts without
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
  resolveMacSigning,
  resolveWindowsSigning,
  resolveUpdateFeedUrl,
  resolveUpdateManifestSigning,
  validateUpdateSigningForPlatform,
  validateSigningForPlatform,
  embedUpdateManifestPublicKey,
  createDesktopConfig,
};
