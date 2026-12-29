// Packaged-app smoke test for the unsigned Linux desktop artifact.
//
// It launches the electron-builder output (`desktop/build/artifacts/linux-unpacked`),
// not the development stage, against a fresh temporary data directory and a
// synthetic Steam fixture. It proves the packaged Electron-ABI SQLite addon
// applies migrations, the packaged server serves the UI and /api/status, the
// bundled HLTB snapshot seeds and matches, the documented lock/log files are
// written, and SIGTERM shuts the server down cleanly and releases the lock.
// It also checks the AppImage/deb outputs, packaged notices, the signed update
// manifest signature when configured, and that removing an extracted install
// does not delete the data directory.
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SteamFixture } from "../tests/helpers/steam-fixture.ts";
import { verifyUpdateManifestFiles } from "./desktop-update-manifests.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const desktopDir = join(root, "desktop");
const artifactsDir = join(desktopDir, "build", "artifacts");
const unpackedDir = join(artifactsDir, "linux-unpacked");
const packagedBinary = join(unpackedDir, "steam-cat");
const requireRoot = createRequire(join(root, "package.json"));
const requireDesktop = createRequire(join(desktopDir, "package.json"));
const { resolveUpdateFeedUrl } = requireDesktop(join(desktopDir, "build-config.cjs"));

// Re-run this smoke test under xvfb when no display is available and xvfb-run
// exists (headless CI); CI also wraps the npm script with xvfb-run directly.
function ensureDisplay() {
  if (
    process.env.STEAM_CAT_DESKTOP_SMOKE_NO_XVFB !== "1" &&
    !process.env.DISPLAY &&
    !process.env.WAYLAND_DISPLAY
  ) {
    const probe = spawnSync("sh", ["-c", "command -v xvfb-run"], { encoding: "utf8" });
    if (probe.status === 0 && probe.stdout.trim() !== "") {
      const result = spawnSync(
        probe.stdout.trim(),
        ["-a", process.execPath, fileURLToPath(import.meta.url), ...process.argv.slice(2)],
        { stdio: "inherit", env: process.env },
      );
      process.exit(result.status ?? 1);
    }
  }
}
ensureDisplay();

const work = mkdtempSync(join(tmpdir(), "steam-cat-desktop-package-"));
const dataDir = join(work, "data");
const profileDir = join(work, "profile");
const readyLog = join(work, "ready.json");
const externalOpenLog = join(work, "external-open.log");
const steam = new SteamFixture();
let child;
let exitPromise;
let childOutput = "";

function fail(message) {
  console.error(`[desktop-package] ${message}`);
  if (childOutput.trim() !== "") {
    console.error(`[desktop-package] packaged process output:\n${childOutput}`);
  }
  throw new Error(message);
}

function assert(condition, message) {
  if (!condition) {
    fail(message);
  }
}

function run(label, command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error !== undefined) {
    fail(`${label} failed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(`${label} exited ${result.status}\n${result.stdout ?? ""}${result.stderr ?? ""}`);
  }
  return result;
}

function sleep(milliseconds) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds));
}

async function waitFor(condition, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await condition()) {
        return;
      }
    } catch (error) {
      lastError = error;
    }
    await sleep(50);
  }
  const detail = lastError === undefined ? "" : ` (${lastError.message})`;
  fail(`timed out waiting for ${label}${detail}`);
}

async function waitForExit(process, timeoutMs, label) {
  let timer;
  try {
    return await Promise.race([
      exitPromise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), timeoutMs);
      }),
    ]);
  } catch (error) {
    fail(error.message);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

async function waitForPidExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code === "ESRCH") {
        return true;
      }
    }
    await sleep(50);
  }
  return false;
}

function cleanEnv(extra) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      value !== undefined &&
      !key.startsWith("STEAM_CAT_") &&
      !key.startsWith("ELECTRON_RUN_AS_NODE")
    ) {
      env[key] = value;
    }
  }
  return { ...env, ...extra };
}

function assertFile(path, label, minimumBytes = 1) {
  assert(existsSync(path), `${label} is missing at ${path}`);
  const stat = statSync(path);
  assert(stat.isFile(), `${label} at ${path} is not a file`);
  assert(
    stat.size >= minimumBytes,
    `${label} at ${path} is unexpectedly small (${stat.size} bytes)`,
  );
}

async function apiJson(origin, path, init) {
  const response = await fetch(`${origin}${path}`, init);
  const text = await response.text();
  return { response, body: JSON.parse(text), text };
}

function repoBuildIdentity() {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const appSource = readFileSync(join(root, "src/shared/app.ts"), "utf8");
  const schemaMatch = /export const DB_SCHEMA_VERSION = (\d+);/.exec(appSource);
  assert(schemaMatch !== null, "could not read DB_SCHEMA_VERSION from src/shared/app.ts");
  const migrationFiles = readdirSync(join(root, "migrations")).filter((name) =>
    /^\d{4}_.+\.sql$/.test(name),
  );
  const highestMigration = Math.max(
    ...migrationFiles.map((name) => Number.parseInt(name.slice(0, 4), 10)),
  );
  assert(
    highestMigration === Number(schemaMatch[1]),
    `repository schema version ${schemaMatch[1]} does not match migrations (${highestMigration})`,
  );
  return { version: pkg.version, schemaVersion: Number(schemaMatch[1]) };
}

function assertPackagedLayout(identity) {
  assert(existsSync(packagedBinary), `packaged executable is missing at ${packagedBinary}`);
  assert(
    !resolve(packagedBinary).startsWith(resolve(desktopDir, "build", "app") + "/"),
    "packaged smoke must not launch the development stage",
  );
  const resourcesDir = join(unpackedDir, "resources");
  const asarPath = join(resourcesDir, "app.asar");
  assertFile(asarPath, "app.asar", 10_000);
  const nativeBinary = join(
    resourcesDir,
    "app.asar.unpacked",
    "node_modules",
    "better-sqlite3",
    "build",
    "Release",
    "better_sqlite3.node",
  );
  assertFile(nativeBinary, "unpacked Electron-ABI better-sqlite3 addon", 100_000);
  assert(
    !existsSync(
      join(resourcesDir, "app.asar.unpacked", "node_modules", "better-sqlite3", "prebuilds"),
    ),
    "packaged artifact still contains generic better-sqlite3 prebuilds",
  );

  const asar = requireDesktop("@electron/asar");
  const asarEntries = new Set(asar.listPackage(asarPath));
  for (const required of [
    "/desktop/dist/main.cjs",
    "/desktop/dist/server-entry.cjs",
    "/dist/server/index.js",
    "/dist/client/index.html",
    "/migrations/0001_initial.sql",
    "/migrations/0002_hltb.sql",
    "/resources/hltb-dataset.tsv",
    "/resources/hltb-dataset.meta.json",
    "/package.json",
  ]) {
    assert(asarEntries.has(required), `app.asar is missing ${required}`);
  }

  const license = readFileSync(join(resourcesDir, "LICENSE"), "utf8");
  assert(license.includes("GNU GENERAL PUBLIC LICENSE"), "packaged LICENSE is not the GPL text");
  assert(license.includes("Version 3"), "packaged LICENSE is not GPL version 3");
  const gplNotice = readFileSync(join(resourcesDir, "GPL-NOTICE.txt"), "utf8");
  assert(gplNotice.includes("GPL-3.0-only"), "GPL notice does not identify GPL-3.0-only");
  assert(gplNotice.includes(identity.version), "GPL notice does not name the app version");
  const sourceLine = gplNotice
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith("Corresponding source: "));
  assert(sourceLine !== undefined, "GPL notice does not include corresponding-source info");
  const sourceUrl = new URL(sourceLine.slice("Corresponding source: ".length));
  const sourcePath = "/fran2889/steam-cat";
  assert(
    sourceUrl.protocol === "https:" &&
      sourceUrl.hostname === "github.com" &&
      (sourceUrl.pathname === sourcePath ||
        (sourceUrl.pathname.startsWith(`${sourcePath}/tree/`) &&
          sourceUrl.pathname.slice(`${sourcePath}/tree/`.length).length > 0)),
    "GPL notice does not include corresponding-source information",
  );
  assert(!gplNotice.includes("@APP_VERSION@"), "GPL notice has unresolved placeholders");
  const thirdParty = readFileSync(join(resourcesDir, "THIRD-PARTY-NOTICES.txt"), "utf8");
  assert(thirdParty.includes("Electron 45.7.0"), "third-party notices do not cover Electron");
  assert(
    thirdParty.includes("electron-updater"),
    "third-party notices do not cover electron-updater",
  );
  for (const dependency of [
    "builder-util-runtime@",
    "fs-extra@",
    "js-yaml@",
    "lazy-val@",
    "lodash.escaperegexp@",
    "lodash.isequal@",
    "semver@",
    "tiny-typed-emitter@",
  ]) {
    assert(
      thirdParty.includes(dependency),
      `third-party notices do not cover bundled updater dependency ${dependency}`,
    );
  }
  assert(thirdParty.includes("better-sqlite3@"), "third-party notices do not cover runtime deps");
  assert(thirdParty.includes("HLTB"), "third-party notices do not cover the HLTB snapshot");
  assert(!thirdParty.includes("@RUNTIME_DEPENDENCIES@"), "third-party notices have placeholders");
  assert(
    !thirdParty.includes("@BUNDLED_UPDATER_DEPENDENCIES@"),
    "third-party notices have unresolved bundled updater placeholders",
  );
  assert(
    !thirdParty.includes("@ELECTRON_UPDATER_VERSION@"),
    "third-party notices have updater placeholder",
  );
  assertFile(join(resourcesDir, "LICENSE.electron.txt"), "Electron license", 500);
  assertFile(
    join(resourcesDir, "LICENSES.chromium.html"),
    "Chromium third-party licenses",
    1_000_000,
  );

  const updatePolicyPath = join(resourcesDir, "update-policy.json");
  assertFile(updatePolicyPath, "embedded update policy");
  const updatePolicy = JSON.parse(readFileSync(updatePolicyPath, "utf8"));
  assert(updatePolicy.schemaVersion === 1, "embedded update policy has an unexpected schema");
  assert(
    typeof updatePolicy.updateManifestSigned === "boolean",
    "embedded update policy is missing updateManifestSigned",
  );
  if (updatePolicy.updateManifestSigned) {
    assert(
      typeof updatePolicy.updateManifestPublicKey === "string" &&
        updatePolicy.updateManifestPublicKey.includes("BEGIN PUBLIC KEY"),
      "signed update policy is missing its public key",
    );
    assert(
      updatePolicy.platformVerification === "signed-manifest-sha512",
      "signed update policy is missing signed-manifest SHA-512 verification",
    );
  } else {
    assert(
      updatePolicy.updateManifestPublicKey === null,
      "unsigned update policy unexpectedly embeds a public key",
    );
    assert(
      updatePolicy.platformVerification === "none",
      "unsigned update policy unexpectedly claims verification",
    );
  }

  const appUpdatePath = join(resourcesDir, "app-update.yml");
  assertFile(appUpdatePath, "generated app-update.yml");
  const appUpdate = readFileSync(appUpdatePath, "utf8");
  assert(
    appUpdate.includes("provider: generic"),
    "app-update.yml does not use the generic provider",
  );
  const expectedFeedUrl = resolveUpdateFeedUrl(process.env);
  assert(
    appUpdate.includes(`url: ${expectedFeedUrl}`),
    `app-update.yml does not contain the configured feed URL ${expectedFeedUrl}`,
  );

  const latestLinuxPath = join(artifactsDir, "latest-linux.yml");
  assertFile(latestLinuxPath, "Linux update manifest");
  const latestLinux = readFileSync(latestLinuxPath, "utf8");
  assert(
    latestLinux.includes(".AppImage") && latestLinux.includes("unsigned"),
    "latest-linux.yml does not describe the unsigned AppImage artifact",
  );
  if (!updatePolicy.updateManifestSigned) {
    assert(
      !latestLinux.includes("signatures:"),
      "unsigned local build unexpectedly produced signed update metadata",
    );
    assert(
      !appUpdate.includes("updateManifestPublicKey:"),
      "unsigned local build unexpectedly embedded an update manifest public key",
    );
  } else {
    assert(
      appUpdate.includes("updateManifestPublicKey:"),
      "signed build did not embed the update manifest public key in app-update.yml",
    );
    try {
      verifyUpdateManifestFiles([latestLinuxPath], [updatePolicy.updateManifestPublicKey]);
    } catch (error) {
      fail(
        `signed update manifest failed verification: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const entries = readdirSync(artifactsDir);
  const appImages = entries.filter((name) => name.endsWith(".AppImage"));
  const debs = entries.filter((name) => name.endsWith(".deb"));
  assert(appImages.length === 1, `expected one AppImage artifact, found ${appImages.length}`);
  assert(debs.length === 1, `expected one deb artifact, found ${debs.length}`);
  assert(
    appImages[0].includes("unsigned"),
    `AppImage name is not labeled unsigned: ${appImages[0]}`,
  );
  assert(debs[0].includes("unsigned"), `deb name is not labeled unsigned: ${debs[0]}`);
  assertFile(join(artifactsDir, appImages[0]), "AppImage artifact", 10_000_000);
  assertFile(join(artifactsDir, debs[0]), "deb artifact", 10_000_000);
  const appImageStat = statSync(join(artifactsDir, appImages[0]));
  assert((appImageStat.mode & 0o111) !== 0, "AppImage artifact is not executable");
  return { appImage: join(artifactsDir, appImages[0]), deb: join(artifactsDir, debs[0]) };
}

try {
  const identity = repoBuildIdentity();
  const artifacts = assertPackagedLayout(identity);
  const hltbMeta = JSON.parse(
    readFileSync(join(root, "resources", "hltb-dataset.meta.json"), "utf8"),
  );

  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  const configPath = join(dataDir, "config.json");
  const configText = `${JSON.stringify({ steamApiKey: "packaged-smoke-key" })}\n`;
  writeFileSync(configPath, configText, { mode: 0o600 });
  assert(!existsSync(join(dataDir, "steam-cat.sqlite")), "data directory is not fresh");
  assert(!existsSync(join(dataDir, "steam-cat.lock")), "fresh data directory has a lock");

  steam.writeLoginUsers();
  steam.writeLocalConfig({
    620: { playtime: 612, lastPlayed: 1_712_200_000 },
    570: { playtime: 0, lastPlayed: null },
  });
  steam.writeManifest(steam.root, 620, {
    name: "Portal 2",
    stateFlags: 4,
    sizeOnDisk: 13_200_000_000,
    lastPlayed: 1_712_200_000,
  });

  const env = cleanEnv({
    XDG_CONFIG_HOME: profileDir,
    STEAM_CAT_STEAM_ROOT: steam.root,
    STEAM_CAT_DESKTOP_TEST_DISABLE_STARTUP_REFRESH: "1",
    STEAM_CAT_DESKTOP_TEST_DISABLE_UPDATE: "1",
    STEAM_CAT_DESKTOP_TEST_NO_DIALOG: "1",
    STEAM_CAT_DESKTOP_TEST_READY_LOG: readyLog,
    STEAM_CAT_DESKTOP_TEST_EXTERNAL_OPEN_LOG: externalOpenLog,
  });
  const sandboxFlag = process.platform === "linux" ? ["--no-sandbox"] : [];
  child = spawn(packagedBinary, [...sandboxFlag, "--data-dir", dataDir], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => {
    childOutput += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    childOutput += chunk.toString();
  });
  exitPromise = new Promise((resolveExit) =>
    child.once("exit", (code, signal) => resolveExit({ code, signal })),
  );
  child.once("error", (error) => {
    childOutput += `\nspawn error: ${error.message}`;
  });

  await waitFor(
    () => {
      if (child.exitCode !== null || child.signalCode !== null) {
        fail(`packaged app exited before readiness (${child.exitCode ?? child.signalCode})`);
      }
      return existsSync(readyLog);
    },
    45_000,
    "packaged app readiness log",
  );
  const ready = JSON.parse(readFileSync(readyLog, "utf8"));
  assert(
    typeof ready.url === "string" && ready.url.startsWith("http://127.0.0.1:"),
    `packaged app reported an unexpected URL: ${JSON.stringify(ready)}`,
  );
  assert(ready.port > 0 && ready.port !== 4780, "packaged app did not use an ephemeral port");
  const origin = new URL(ready.url).origin;

  await waitFor(
    () => childOutput.includes("update-check-skipped") && childOutput.includes("updates-disabled"),
    10_000,
    "packaged app disabled update check log",
  );
  assert(
    !childOutput.includes("update-check-started") &&
      !childOutput.includes("update-error") &&
      !childOutput.includes("update-prompt"),
    "packaged smoke launched an update check instead of disabling updates",
  );

  const statusResult = await apiJson(origin, "/api/status");
  assert(
    statusResult.response.status === 200,
    `/api/status returned ${statusResult.response.status}`,
  );
  const status = statusResult.body.data;
  assert(
    status.app.version === identity.version,
    `packaged app version ${status.app.version} != repository ${identity.version}`,
  );
  assert(
    status.app.dbSchemaVersion === identity.schemaVersion,
    `packaged schema ${status.app.dbSchemaVersion} != repository ${identity.schemaVersion}`,
  );
  assert(status.steam.root === steam.root, "packaged app did not use the temporary Steam root");
  assert(
    status.hltb.dataset.rows === hltbMeta.rows && status.hltb.dataset.version === hltbMeta.version,
    `packaged HLTB snapshot mismatch: ${JSON.stringify(status.hltb.dataset)}`,
  );

  const uiResponse = await fetch(ready.url);
  assert(uiResponse.status === 200, `UI index returned ${uiResponse.status}`);
  const html = await uiResponse.text();
  assert(html.includes("<title>steam-cat</title>"), "UI index is missing the steam-cat title");
  assert(html.includes('id="root"'), "UI index is missing the React root");
  const assetMatch = /src="(\/assets\/[^"]+\.js)"/.exec(html);
  assert(assetMatch !== null, "UI index is missing its built client script");
  const assetResponse = await fetch(`${origin}${assetMatch[1]}`);
  assert(assetResponse.status === 200, `built client script returned ${assetResponse.status}`);

  const lockPath = join(dataDir, "steam-cat.lock");
  assert(existsSync(lockPath), "packaged app did not write steam-cat.lock");
  const lockText = readFileSync(lockPath, "utf8");
  const lock = JSON.parse(lockText);
  assert(lock.app === "steam-cat", "lock file does not identify steam-cat");
  assert(lock.version === identity.version, `lock version ${lock.version} != ${identity.version}`);
  assert(lock.pid > 0 && lock.pid !== child.pid, "lock does not belong to the utility process");
  process.kill(lock.pid, 0);
  const logPath = join(dataDir, "logs", "steam-cat.log");
  assertFile(logPath, "data-directory log file");
  assertFile(join(dataDir, "steam-cat.sqlite"), "data-directory SQLite database");

  const scan = await fetch(`${origin}/api/refresh`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ scope: "library" }),
  });
  assert(scan.status === 202, `library scan returned ${scan.status}`);
  await waitFor(
    async () => {
      const result = await apiJson(origin, "/api/games?search=Portal%202");
      return result.body.data.length === 1 && result.body.data[0].name === "Portal 2";
    },
    20_000,
    "packaged server library scan",
  );
  await waitFor(
    async () => {
      const current = await apiJson(origin, "/api/status");
      return current.body.data.hltb.withTimes >= 1;
    },
    20_000,
    "bundled HLTB snapshot match",
  );
  const hltbMatch = await apiJson(origin, "/api/hltb/match", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert(
    hltbMatch.response.status === 200,
    `/api/hltb/match returned ${hltbMatch.response.status}`,
  );

  const utilityPid = lock.pid;
  child.kill("SIGTERM");
  const exit = await waitForExit(child, 30_000, "packaged app clean exit");
  assert(
    exit.code === 0,
    `packaged app exited with code ${exit.code} / signal ${exit.signal} on SIGTERM`,
  );
  assert(await waitForPidExit(utilityPid, 10_000), "server utility process did not exit");
  assert(!existsSync(lockPath), "packaged app did not release steam-cat.lock on shutdown");

  const logText = readFileSync(logPath, "utf8");
  assert(logText.includes("shutdown complete"), "log is missing shutdown complete");
  assert(!logText.includes("packaged-smoke-key"), "log leaked the Steam Web API key");
  assert(!logText.includes("account-under-test"), "log leaked the AccountName");
  const logEntries = logText
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
  const readyEntry = logEntries.find((entry) => entry.msg === "ready");
  assert(readyEntry !== undefined, "log is missing the server ready entry");
  assert(readyEntry.version === identity.version, "ready log version does not match repository");
  assert(
    readyEntry.schemaVersion === identity.schemaVersion,
    "ready log schema version does not match repository",
  );

  const BetterSqlite3 = requireRoot("better-sqlite3");
  const database = new BetterSqlite3(join(dataDir, "steam-cat.sqlite"), { readonly: true });
  try {
    const migrations = database
      .prepare("SELECT version, name FROM schema_migrations ORDER BY version")
      .all();
    assert(migrations.length >= identity.schemaVersion, "packaged app did not apply migrations");
    assert(
      migrations.at(-1).version === identity.schemaVersion,
      `database schema ${migrations.at(-1).version} != repository ${identity.schemaVersion}`,
    );
    const userVersion = database.pragma("user_version", { simple: true });
    assert(
      userVersion === identity.schemaVersion,
      `SQLite user_version ${userVersion} != repository ${identity.schemaVersion}`,
    );
    const dataset = database
      .prepare("SELECT version, row_count FROM hltb_dataset_meta WHERE singleton = 1")
      .get();
    assert(
      dataset.version === hltbMeta.version && dataset.row_count === hltbMeta.rows,
      "bundled HLTB snapshot was not seeded into the fresh database",
    );
    const game = database.prepare("SELECT name FROM games WHERE app_id = 620").get();
    assert(game?.name === "Portal 2", "scanned fixture Game is missing from the database");
  } finally {
    database.close();
  }

  const beforeUninstall = new Map(
    ["config.json", "steam-cat.sqlite", "logs/steam-cat.log"].map((name) => [
      name,
      readFileSync(join(dataDir, name)),
    ]),
  );
  const debExtract = join(work, "deb-install");
  run("dpkg-deb extract", "dpkg-deb", ["-x", artifacts.deb, debExtract]);
  const installedDir = join(debExtract, "opt", "steam-cat");
  assertFile(join(installedDir, "steam-cat"), "installed deb executable");
  assertFile(join(installedDir, "resources", "GPL-NOTICE.txt"), "installed deb GPL notice");
  assertFile(join(installedDir, "resources", "update-policy.json"), "installed deb update policy");
  assertFile(join(installedDir, "resources", "app-update.yml"), "installed deb app-update.yml");
  const controlDir = join(work, "deb-control");
  run("dpkg-deb control", "dpkg-deb", ["-e", artifacts.deb, controlDir]);
  for (const script of readdirSync(controlDir)) {
    if (["postrm", "prerm"].includes(script)) {
      const body = readFileSync(join(controlDir, script), "utf8");
      assert(
        !/\.local\/share\/steam-cat|steam-cat\.sqlite|STEAM_CAT_DATA_DIR/.test(body),
        `deb ${script} appears to touch the steam-cat data directory`,
      );
    }
  }
  // Simulate package uninstall by removing the installed files.
  rmSync(debExtract, { recursive: true, force: true });
  assert(!existsSync(installedDir), "simulated uninstall did not remove the install directory");
  for (const [name, before] of beforeUninstall) {
    const after = readFileSync(join(dataDir, name));
    assert(Buffer.compare(before, after) === 0, `uninstall changed data directory file ${name}`);
  }
  assert(readFileSync(configPath, "utf8") === configText, "uninstall changed config.json");
  assert(
    !existsSync(join(dataDir, "preferences.json")),
    "update preferences leaked into the steam-cat data directory",
  );

  console.log(`[desktop-package] ok: ${packagedBinary}`);
  console.log(`[desktop-package] artifacts: ${artifacts.appImage}, ${artifacts.deb}`);
  console.log(
    `[desktop-package] version ${identity.version}, schema ${identity.schemaVersion}, ` +
      `HLTB rows ${hltbMeta.rows}; migrations, UI, /api/status, bundled data, lock/log, ` +
      `clean shutdown, and uninstall isolation passed`,
  );
} finally {
  if (child !== undefined && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
  }
  steam.dispose();
  rmSync(work, { recursive: true, force: true });
}
