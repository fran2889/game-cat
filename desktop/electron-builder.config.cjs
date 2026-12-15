// electron-builder configuration for the staged desktop app.
//
// `scripts/build-desktop.mjs` produces the complete payload in
// `desktop/build/app` (root dist, compiled shell, migrations, resources,
// production node_modules, notices, and the Electron-ABI better-sqlite3
// addon). `scripts/package-desktop.mjs` runs electron-builder once against
// that stage for every configured Linux target. Keep desktop-only tooling out
// of the root CLI package.
const { join } = require("node:path");

const desktopDir = __dirname;
const stageDir = join(desktopDir, "build", "app");
const electronDist = join(desktopDir, "node_modules", "electron", "dist");

/** @type {import("electron-builder").Configuration} */
module.exports = {
  appId: "io.github.fran2889.game-cat",
  productName: "game-cat",
  copyright: "Copyright (C) 2026 Fran",
  electronVersion: "45.7.0",
  // The stage's better-sqlite3 is already rebuilt for Electron's ABI by
  // scripts/build-desktop.mjs; never let electron-builder rebuild or replace it.
  npmRebuild: false,
  asar: true,
  asarUnpack: ["node_modules/better-sqlite3/**"],
  directories: {
    buildResources: join(desktopDir, "resources"),
    output: join(desktopDir, "build", "artifacts"),
  },
  files: [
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
  ],
  extraResources: [
    { from: join(stageDir, "LICENSE"), to: "LICENSE" },
    { from: join(stageDir, "GPL-NOTICE.txt"), to: "GPL-NOTICE.txt" },
    { from: join(stageDir, "THIRD-PARTY-NOTICES.txt"), to: "THIRD-PARTY-NOTICES.txt" },
    { from: join(electronDist, "LICENSE"), to: "LICENSE.electron.txt" },
    { from: join(electronDist, "LICENSES.chromium.html"), to: "LICENSES.chromium.html" },
  ],
  // Local/CI builds are unsigned and must be distinguishable from signed
  // release artifacts. Signed artifacts and update metadata are later tickets.
  artifactName: "${productName}-${version}-linux-${arch}-unsigned.${ext}",
  linux: {
    target: ["AppImage", "deb"],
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
};
