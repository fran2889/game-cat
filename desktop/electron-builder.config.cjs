// electron-builder configuration for the staged desktop app.
//
// `scripts/build-desktop.mjs` produces the complete payload in
// `desktop/build/app` (root dist, compiled shell, migrations, resources,
// production node_modules, notices, and the Electron-ABI better-sqlite3
// addon). `scripts/package-desktop.mjs` selects a platform/target set from
// the CLI and runs electron-builder against that stage. Keep desktop-only
// tooling out of the root CLI package.
//
// This module exports the configuration evaluated for the current process
// environment. Callers that need to evaluate another environment (release
// builds, tests) use `createDesktopConfig`, which is exposed as a
// non-enumerable helper so the exported object stays a valid electron-builder
// configuration.
const { createDesktopConfig, ...helpers } = require("./build-config.cjs");

const config = createDesktopConfig(process.env);
Object.defineProperty(config, "createDesktopConfig", {
  value: createDesktopConfig,
  enumerable: false,
});
Object.defineProperty(config, "helpers", {
  value: helpers,
  enumerable: false,
});

module.exports = config;
