// One desktop packaging pipeline: build the root server/client once (through
// build-desktop.mjs), stage the app with the Electron-ABI addon for the target
// architecture, then invoke electron-builder for the selected platform
// targets: Linux AppImage+deb, macOS DMG+zip (updater zip), or Windows NSIS.
// electron-builder also leaves an unpacked directory in the output for the
// Linux packaged-app smoke test.
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadUpdateSigningKey } from "../desktop/src/update-manifest.ts";
import { findUpdateManifestFiles, signUpdateManifestFiles } from "./desktop-update-manifests.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const desktopDir = join(root, "desktop");
const artifactsDir = join(desktopDir, "build", "artifacts");
const requireDesktop = createRequire(join(desktopDir, "package.json"));
// Electron's package downloads its binary lazily on first require. Packaging
// needs the Electron license files next to that binary even when no test has
// launched Electron yet, so resolve it explicitly before electron-builder runs.
requireDesktop("electron");
const {
  createDesktopConfig,
  parsePackageArgs,
  resolveMacSigning,
  resolveWindowsSigning,
  resolveUpdateManifestSigning,
  validateSigningForPlatform,
  PLATFORM_LABELS,
} = requireDesktop(join(desktopDir, "build-config.cjs"));

function run(label, command, args) {
  console.log(`[desktop-package] ${label}`);
  const result = spawnSync(command, args, {
    cwd: root,
    env: process.env,
    stdio: "inherit",
  });
  if (result.error !== undefined) {
    throw new Error(`${label} failed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`${label} exited with ${result.status}`);
  }
}

const rawArgs = process.argv.slice(2);
if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
  console.log(
    "Usage: node scripts/package-desktop.mjs [--platform linux|mac|win] " +
      "[--target AppImage,deb|dmg,zip|nsis] [--arch x64|arm64]",
  );
  process.exit(0);
}

const options = parsePackageArgs(rawArgs, {
  hostPlatform: process.platform,
  hostArch: process.arch,
});
validateSigningForPlatform(options.platform, process.env);

const config = createDesktopConfig(process.env);
let signed = false;
let signingDetail = "unsigned non-release";
if (options.platform === "mac") {
  const signing = resolveMacSigning(process.env);
  signed = signing.signed;
  signingDetail = signed
    ? `signed Developer ID + notarized (${signing.notarization})`
    : "unsigned non-release";
} else if (options.platform === "win") {
  const signing = resolveWindowsSigning(process.env);
  signed = signing.signed;
  signingDetail = signed ? `signed Authenticode via ${signing.linkSource}` : "unsigned non-release";
}
console.log(
  `[desktop-package] ${PLATFORM_LABELS[options.platform]} ${options.arch} ` +
    `targets ${options.targets.join(", ")} (${signingDetail})`,
);

run("desktop build", process.execPath, [
  join(root, "scripts", "build-desktop.mjs"),
  "--arch",
  options.arch,
]);
rmSync(artifactsDir, { recursive: true, force: true });

const { build, Platform, Arch } = requireDesktop("electron-builder");
const platformApi = {
  linux: Platform.LINUX,
  mac: Platform.MAC,
  win: Platform.WINDOWS,
}[options.platform];
const arch = Arch[options.arch];
if (platformApi === undefined || arch === undefined) {
  throw new Error(`unsupported desktop target: ${options.platform}/${options.arch}`);
}

const artifacts = await build({
  projectDir: join(desktopDir, "build", "app"),
  targets: platformApi.createTarget(options.targets, arch),
  // Strip wrapper-only non-enumerable helper metadata (updateManifest) before
  // handing the config to the pinned electron-builder 26 schema validator.
  config: { ...config },
  // Local and CI builds never contact a release feed or upload artifacts.
  publish: "never",
});

const updateManifests = findUpdateManifestFiles(artifactsDir);
if (resolveUpdateManifestSigning(process.env).configured) {
  const updateKey = loadUpdateSigningKey(process.env, root);
  if (updateKey === null) {
    throw new Error("update manifest signing key could not be loaded");
  }
  signUpdateManifestFiles(updateManifests, updateKey.privateKey, updateKey.publicKeyPem);
} else if (updateManifests.length > 0) {
  console.log(
    `[desktop-package] update metadata unsigned non-release (${updateManifests.length} manifest(s)); do not publish`,
  );
}

const label = signed ? "signed release-configured" : "unsigned non-release";
console.log(
  `[desktop-package] ${label} ${PLATFORM_LABELS[options.platform]} artifacts in ${artifactsDir}:`,
);
for (const artifact of artifacts) {
  console.log(`[desktop-package] ${artifact}`);
}
if (options.platform === "linux") {
  console.log(
    `[desktop-package] unpacked smoke target: ${join(artifactsDir, "linux-unpacked", "game-cat")}`,
  );
}
