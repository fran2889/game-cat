// One desktop packaging pipeline: build the root server/client once (through
// build-desktop.mjs), stage the app with the Electron-ABI addon, then invoke
// electron-builder once for the Linux AppImage and deb targets. electron-builder
// also leaves `linux-unpacked` in the output for the packaged-app smoke test.
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const desktopDir = join(root, "desktop");
const artifactsDir = join(desktopDir, "build", "artifacts");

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

if (process.platform !== "linux") {
  throw new Error("scripts/package-desktop.mjs currently packages Linux targets only");
}

run("desktop build", process.execPath, [join(root, "scripts", "build-desktop.mjs")]);
rmSync(artifactsDir, { recursive: true, force: true });

const requireDesktop = createRequire(join(desktopDir, "package.json"));
const { build, Platform, Arch } = requireDesktop("electron-builder");
const config = requireDesktop(join(desktopDir, "electron-builder.config.cjs"));
const arch = Arch[process.arch];
if (arch === undefined) {
  throw new Error(`unsupported Linux architecture for packaging: ${process.arch}`);
}

const artifacts = await build({
  projectDir: join(desktopDir, "build", "app"),
  targets: Platform.LINUX.createTarget(["AppImage", "deb"], arch),
  config,
  // Local and CI builds never contact a release feed or upload artifacts.
  publish: "never",
});
console.log(`[desktop-package] unsigned Linux artifacts in ${artifactsDir}:`);
for (const artifact of artifacts) {
  console.log(`[desktop-package] ${artifact}`);
}
console.log(
  `[desktop-package] unpacked smoke target: ${join(artifactsDir, "linux-unpacked", "game-cat")}`,
);
