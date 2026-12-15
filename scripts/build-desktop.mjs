// Desktop build: one root server/client build, compile the Electron shell, and
// stage the app payload with production deps and an Electron-ABI better-sqlite3.
//
// The root package's dependency graph is never modified: desktop tooling lives
// in desktop/package.json and the stage has its own node_modules copy.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const desktopDir = join(root, "desktop");
const stage = join(desktopDir, "build", "app");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const nodeGyp = join(
  desktopDir,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "node-gyp.cmd" : "node-gyp",
);

const rootPackage = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const desktopPackage = JSON.parse(readFileSync(join(desktopDir, "package.json"), "utf8"));
const electronVersion = desktopPackage.devDependencies?.electron;
if (typeof electronVersion !== "string") {
  throw new Error("desktop/package.json must pin electron in devDependencies");
}
const betterSqlite3Version = rootPackage.dependencies["better-sqlite3"];
if (typeof betterSqlite3Version !== "string") {
  throw new Error("root package.json must declare better-sqlite3");
}

function run(label, command, args, options = {}) {
  console.log(`[desktop-build] ${label}`);
  const result = spawnSync(command, args, {
    cwd: root,
    env: process.env,
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    encoding: "utf8",
    ...options,
  });
  if (result.error !== undefined) {
    throw new Error(`${label} failed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    if (options.capture) {
      process.stderr.write(result.stdout ?? "");
      process.stderr.write(result.stderr ?? "");
    }
    throw new Error(`${label} exited with ${result.status}`);
  }
  return result;
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function stagePackageJson() {
  return {
    name: rootPackage.name,
    productName: "game-cat",
    version: rootPackage.version,
    private: true,
    description: rootPackage.description,
    license: rootPackage.license,
    type: "module",
    main: "desktop/dist/main.cjs",
    dependencies: rootPackage.dependencies,
    engines: rootPackage.engines,
  };
}

const lockHash = createHash("sha256")
  .update(readFileSync(join(root, "package-lock.json")))
  .update(JSON.stringify(rootPackage.dependencies))
  .digest("hex");

// 1. The single authoritative server/client build.
run("root build", process.execPath, [join(root, "scripts", "build.mjs")]);

// 2. Compile the Electron main and utility-process entry points.
const requireDesktop = createRequire(join(desktopDir, "package.json"));
const esbuild = requireDesktop("esbuild");
await esbuild.build({
  entryPoints: [join(desktopDir, "src", "main.ts"), join(desktopDir, "src", "server-entry.ts")],
  outdir: join(desktopDir, "dist"),
  outExtension: { ".js": ".cjs" },
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node24",
  external: ["electron"],
  logLevel: "warning",
});
console.log("[desktop-build] desktop shell compiled to desktop/dist");

// 3. Stage the app with its own production node_modules.
mkdirSync(stage, { recursive: true });
const depsMarkerPath = join(stage, ".game-cat-deps.json");
const depsMarker = readJson(depsMarkerPath);
const needsInstall = depsMarker?.lockHash !== lockHash || !existsSync(join(stage, "node_modules"));

if (needsInstall) {
  rmSync(join(stage, "node_modules"), { recursive: true, force: true });
  rmSync(join(stage, "package-lock.json"), { force: true });
  cpSync(join(root, "package.json"), join(stage, "package.json"));
  cpSync(join(root, "package-lock.json"), join(stage, "package-lock.json"));
  run("install production dependencies into stage", npm, [
    "ci",
    "--omit=dev",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--prefix",
    stage,
  ]);
  writeFileSync(depsMarkerPath, `${JSON.stringify({ lockHash }, null, 2)}\n`);
}

// 4. Rebuild better-sqlite3 against Electron's headers and remove the
//    generic prebuilds so the utility process must load the Electron-ABI build.
const nativeBinary = join(
  stage,
  "node_modules",
  "better-sqlite3",
  "build",
  "Release",
  "better_sqlite3.node",
);
const prebuildsDir = join(stage, "node_modules", "better-sqlite3", "prebuilds");
const nativeMarkerPath = join(stage, ".game-cat-native.json");
const nativeMarker = readJson(nativeMarkerPath);
const nativeMatches =
  nativeMarker?.electronVersion === electronVersion &&
  nativeMarker?.platform === process.platform &&
  nativeMarker?.arch === process.arch &&
  nativeMarker?.lockHash === lockHash &&
  nativeMarker?.betterSqlite3Version === betterSqlite3Version &&
  existsSync(nativeBinary);

if (needsInstall || !nativeMatches) {
  rmSync(join(stage, "node_modules", "better-sqlite3", "build"), {
    recursive: true,
    force: true,
  });
  run("rebuild better-sqlite3 for Electron", nodeGyp, [
    "rebuild",
    "--directory",
    join(stage, "node_modules", "better-sqlite3"),
    `--target=${electronVersion}`,
    "--dist-url=https://electronjs.org/headers",
    "--runtime=electron",
    `--arch=${process.arch}`,
    "--force_build=1",
  ]);
  writeFileSync(
    nativeMarkerPath,
    `${JSON.stringify(
      {
        electronVersion,
        platform: process.platform,
        arch: process.arch,
        lockHash,
        betterSqlite3Version,
      },
      null,
      2,
    )}\n`,
  );
}
rmSync(prebuildsDir, { recursive: true, force: true });
if (!existsSync(nativeBinary)) {
  throw new Error(`Electron-ABI better-sqlite3 binary missing at ${nativeBinary}`);
}

// 5. Copy the already-built payload and desktop shell into the stage.
writeFileSync(join(stage, "package.json"), `${JSON.stringify(stagePackageJson(), null, 2)}\n`);

for (const [source, target] of [
  [join(root, "dist"), join(stage, "dist")],
  [join(desktopDir, "dist"), join(stage, "desktop", "dist")],
  [join(root, "resources"), join(stage, "resources")],
  [join(root, "migrations"), join(stage, "migrations")],
]) {
  rmSync(target, { recursive: true, force: true });
  mkdirSync(dirname(target), { recursive: true });
  cpSync(source, target, { recursive: true });
}
cpSync(join(root, "LICENSE"), join(stage, "LICENSE"));

for (const required of [
  join(stage, "desktop", "dist", "main.cjs"),
  join(stage, "desktop", "dist", "server-entry.cjs"),
  join(stage, "dist", "server", "index.js"),
  join(stage, "dist", "client", "index.html"),
  join(stage, "resources", "hltb-dataset.tsv"),
  nativeBinary,
]) {
  if (!existsSync(required)) {
    throw new Error(`desktop build is missing ${required}`);
  }
}
console.log(`[desktop-build] staged desktop app at ${stage}`);
