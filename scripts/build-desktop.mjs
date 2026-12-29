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
import { loadUpdateSigningKey } from "../desktop/src/update-manifest.ts";
import { resolveNodeGypInvocation, resolveNpmInvocation } from "./desktop-commands.ts";
import { collectBundledDependencyLines } from "./desktop-notices.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const desktopDir = join(root, "desktop");
const stage = join(desktopDir, "build", "app");
const requireRoot = createRequire(import.meta.url);
const { SUPPORTED_ARCHITECTURES, platformForHost, PLATFORM_LABELS, resolveUpdateManifestSigning } =
  requireRoot(join(desktopDir, "build-config.cjs"));

function parseBuildArch(argv, platform, hostArch = process.arch) {
  let arch = hostArch;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--arch") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--") || value === "") {
        throw new Error("--arch requires a value");
      }
      arch = value;
      index += 1;
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/build-desktop.mjs [--arch x64|arm64]");
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  const supported = SUPPORTED_ARCHITECTURES[platform];
  if (!supported.includes(arch)) {
    throw new Error(
      `unsupported build architecture "${arch}" for ${PLATFORM_LABELS[platform]} (supported: ${supported.join(", ")})`,
    );
  }
  if (arch !== hostArch) {
    throw new Error(
      `building ${PLATFORM_LABELS[platform]} ${arch} must run on a matching ${arch} host; host architecture is ${hostArch}`,
    );
  }
  return arch;
}

const hostPlatform = platformForHost(process.platform);
const targetArch = parseBuildArch(process.argv.slice(2), hostPlatform);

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

function runInvocation(label, invocation, options = {}) {
  const { command, args, ...spawnOptions } = invocation;
  return run(label, command, args, { ...spawnOptions, ...options });
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function sourceRevision() {
  const override = process.env.STEAM_CAT_SOURCE_REVISION?.trim();
  if (override !== undefined && override !== "") {
    return override;
  }
  const head = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  });
  const sha = head.status === 0 ? head.stdout.trim() : "";
  if (sha === "") {
    return "unknown";
  }
  const status = spawnSync("git", ["status", "--porcelain", "--untracked-files=no"], {
    cwd: root,
    encoding: "utf8",
  });
  return status.status === 0 && status.stdout.trim() !== "" ? `${sha}-dirty` : sha;
}

function sourceRepositoryUrl() {
  const raw =
    typeof rootPackage.repository === "string"
      ? rootPackage.repository
      : rootPackage.repository?.url;
  const fallback = "https://github.com/fran2889/steam-cat";
  if (typeof raw !== "string") {
    return fallback;
  }
  return raw.replace(/^git\+/, "").replace(/\.git$/, "");
}

function renderNotices(target) {
  const revision = sourceRevision();
  const sha = /^([0-9a-f]{40})(?:-dirty)?$/.exec(revision)?.[1];
  const repository = sourceRepositoryUrl();
  const sourceUrl = sha === undefined ? repository : `${repository}/tree/${sha}`;
  const hltbMeta = readJson(join(root, "resources", "hltb-dataset.meta.json")) ?? {};
  const lock = readJson(join(root, "package-lock.json")) ?? {};
  const desktopLock = readJson(join(desktopDir, "package-lock.json")) ?? {};
  const runtimeDependencies = [
    ...new Set(
      Object.entries(lock.packages ?? {})
        .filter(
          ([key, value]) =>
            key.startsWith("node_modules/") &&
            typeof value === "object" &&
            value !== null &&
            value.dev !== true,
        )
        .map(([key, value]) => {
          const name = key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
          const license =
            typeof value.license === "string" && value.license !== ""
              ? value.license
              : "see package metadata in corresponding source";
          return `  ${name}@${value.version} (${license})`;
        }),
    ),
  ].sort();
  const bundledUpdaterDependencies = collectBundledDependencyLines(desktopLock, "electron-updater");

  const replacements = {
    "@APP_VERSION@": rootPackage.version,
    "@SOURCE_REVISION@": revision,
    "@SOURCE_URL@": sourceUrl,
    "@HLTB_VERSION@": String(hltbMeta.version ?? "unknown"),
    "@HLTB_ROWS@": String(hltbMeta.rows ?? 0),
    "@RUNTIME_DEPENDENCIES@": runtimeDependencies.join("\n"),
    "@BUNDLED_UPDATER_DEPENDENCIES@": bundledUpdaterDependencies.join("\n"),
    "@ELECTRON_UPDATER_VERSION@": String(
      desktopPackage.devDependencies?.["electron-updater"] ?? "unknown",
    ),
  };
  for (const name of ["GPL-NOTICE.txt", "THIRD-PARTY-NOTICES.txt"]) {
    let content = readFileSync(join(desktopDir, "resources", name), "utf8");
    for (const [placeholder, value] of Object.entries(replacements)) {
      content = content.split(placeholder).join(value);
    }
    writeFileSync(join(target, name), content);
  }
  return { revision, sourceUrl };
}

function stagePackageJson() {
  return {
    name: rootPackage.name,
    productName: "steam-cat",
    version: rootPackage.version,
    private: true,
    description: rootPackage.description,
    license: rootPackage.license,
    author: "Fran <fran2889@users.noreply.github.com>",
    homepage: rootPackage.homepage,
    repository: rootPackage.repository,
    bugs: rootPackage.bugs,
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
const depsMarkerPath = join(stage, ".steam-cat-deps.json");
const depsMarker = readJson(depsMarkerPath);
const needsInstall = depsMarker?.lockHash !== lockHash || !existsSync(join(stage, "node_modules"));

if (needsInstall) {
  rmSync(join(stage, "node_modules"), { recursive: true, force: true });
  rmSync(join(stage, "package-lock.json"), { force: true });
  cpSync(join(root, "package.json"), join(stage, "package.json"));
  cpSync(join(root, "package-lock.json"), join(stage, "package-lock.json"));
  runInvocation(
    "install production dependencies into stage",
    resolveNpmInvocation([
      "ci",
      "--omit=dev",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--prefix",
      stage,
    ]),
  );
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
const nativeMarkerPath = join(stage, ".steam-cat-native.json");
const nativeMarker = readJson(nativeMarkerPath);
const nativeMatches =
  nativeMarker?.electronVersion === electronVersion &&
  nativeMarker?.platform === process.platform &&
  nativeMarker?.arch === targetArch &&
  nativeMarker?.lockHash === lockHash &&
  nativeMarker?.betterSqlite3Version === betterSqlite3Version &&
  existsSync(nativeBinary);

if (needsInstall || !nativeMatches) {
  rmSync(join(stage, "node_modules", "better-sqlite3", "build"), {
    recursive: true,
    force: true,
  });
  runInvocation(
    "rebuild better-sqlite3 for Electron",
    resolveNodeGypInvocation(desktopDir, [
      "rebuild",
      "--directory",
      join(stage, "node_modules", "better-sqlite3"),
      `--target=${electronVersion}`,
      "--dist-url=https://electronjs.org/headers",
      "--runtime=electron",
      `--arch=${targetArch}`,
      "--force_build=1",
    ]),
  );
  writeFileSync(
    nativeMarkerPath,
    `${JSON.stringify(
      {
        electronVersion,
        platform: process.platform,
        arch: targetArch,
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
const notices = renderNotices(stage);

// 6. Embed the wrapper update policy: builds with an update-manifest signing
//    key embed its public key and signed-manifest SHA-512 verification; builds
//    without a key embed a fail-closed policy with no public key.
const updateSigning = resolveUpdateManifestSigning(process.env);
const updateSigningKey = updateSigning.configured ? loadUpdateSigningKey(process.env, root) : null;
const platformVerification = updateSigningKey === null ? "none" : "signed-manifest-sha512";
const updatePolicy = {
  schemaVersion: 1,
  updateManifestSigned: updateSigningKey !== null,
  updateManifestPublicKey: updateSigningKey?.publicKeyPem ?? null,
  platformVerification,
};
writeFileSync(join(stage, "update-policy.json"), `${JSON.stringify(updatePolicy, null, 2)}\n`, {
  encoding: "utf8",
  mode: 0o644,
});

for (const required of [
  join(stage, "desktop", "dist", "main.cjs"),
  join(stage, "desktop", "dist", "server-entry.cjs"),
  join(stage, "dist", "server", "index.js"),
  join(stage, "dist", "client", "index.html"),
  join(stage, "resources", "hltb-dataset.tsv"),
  join(stage, "GPL-NOTICE.txt"),
  join(stage, "THIRD-PARTY-NOTICES.txt"),
  join(stage, "update-policy.json"),
  nativeBinary,
]) {
  if (!existsSync(required)) {
    throw new Error(`desktop build is missing ${required}`);
  }
}
console.log(`[desktop-build] staged desktop app at ${stage} (source ${notices.revision})`);
