# Use Electron for the v4 desktop wrapper

## Status

Accepted (2026-12-15). Resolves [#12](https://github.com/fran2889/game-cat/issues/12). Implements
the wrapper constraints settled in [spec §8.10](../specs/game-cat-v1.md#810-v4-wrapper-constraints)
without changing the v1 run contract.

## Context

game-cat is a browser-first TypeScript application: a Node 24+ Fastify server with
`better-sqlite3` owns the data directory, Steam file reads, the Refresh worker, and the loopback
HTTP API; a React/Vite client is built to static assets and served by the same process. [#7](https://github.com/fran2889/game-cat/issues/7)
already defined the v4 seams, and they are implemented: `createServer()` resolves with a loopback
URL, `port: 0` works, `close()` owns graceful shutdown, `logSink` captures logs, and `SecretStore`
replaces `config.json` for the key.

v4 needs a desktop shell that can start and stop that server, show the existing UI in a window, read
Steam files and SQLite with the same Node code, launch Games through Steam, and ship installers with
signing and updates on Linux, macOS, and Windows. The shell must not fork the data contract: one
data directory must remain usable by both the CLI/browser build and the desktop build.

Electron is a Node.js main process plus Chromium renderers packaged as one application. At the time
of this decision, Electron 45.7.0 embeds Node 24.23.0 and Chromium 156, so the v1 `NODE_VERSION` floor
holds with Electron's embedded runtime.

## Decision

Use **Electron** for the v4 desktop wrapper.

- **Reuse the existing server.** The Electron main process owns application lifecycle, windows,
  updater, and OS integration. The existing server runs unchanged in an Electron `utilityProcess`
  through the library entry `createServer({ port: 0, openBrowser: false, logSink, secretStore })`.
  The utility process isolates synchronous SQLite and scan work from the window's main loop while
  still using Electron's embedded Node. The main process receives `{ url, port }` over IPC and waits
  for the server to start before loading the URL in a sandboxed `BrowserWindow`; on quit it asks the
  server process to `close()` and waits for that to finish before exiting.
- **Keep the renderer restricted.** The window keeps `contextIsolation: true`, `sandbox: true`, and
  `nodeIntegration: false`, and ships no preload script: the minimal renderer surface has no
  Electron API at all. The renderer has no filesystem or Node access; it talks to the server over
  the same loopback API as the browser build. Steam file reads and SQLite stay in the server
  process. Navigation and new-window requests are intercepted in the main process: only the
  documented HTTPS links and `steam://rungameid/<appId>` are passed to `shell.openExternal`;
  everything else is denied. Launch remains the existing best-effort Steam protocol handoff and
  never writes Steam files.
- **Preserve the v1 contract.** The wrapper passes a v1 data directory, not Electron's
  `app.getPath("userData")` path, so the CLI, browser build, and desktop build share the same
  `game-cat.sqlite`, `config.json`, backups, and logs. Wrapper-only profile state uses
  `<appData>/game-cat-desktop`, keeping Electron's userData distinct from the v1 data directory
  default on every platform (including macOS, where both would otherwise be
  `~/Library/Application Support/game-cat`). It uses the per-data-directory lock as the
  single-instance authority and surfaces `ALREADY_RUNNING` with the owning PID; separate data
  directories may still run concurrently on different ports. It keeps loopback binding,
  `openBrowser: false`, structured startup errors, log redaction, and the "never write inside the
  Steam tree" rule. No schema, API, Rule, Refresh, data-directory, or UI contract changes are needed.
  A later v4 keychain implementation plugs into `SecretStore`; it does not change Refresh or the
  API.
- **Package and update with Electron tooling.** Use the standard Electron packaging/update path
  (electron-builder with `electron-updater`) for platform installers (NSIS/Windows, DMG/macOS,
  AppImage/deb/Linux as supported) and signed update manifests. OS code signing/notarization
  (Developer ID, hardened runtime, Gatekeeper notarization, and Windows Authenticode) is not
  configured in this pipeline; artifacts are explicitly unsigned non-release builds. Auto-update
  must not add telemetry or weaken the existing secret redaction. Release artifacts still carry the
  complete corresponding source and notices required by [ADR 0002](0002-license.md).
- **Rebuild and unpack the native SQLite addon.** `better-sqlite3` stays as the SQLite driver
  ([ADR 0005](0005-defer-node-sqlite.md)) and must be built for Electron's Node ABI and kept outside
  the ASAR archive (for example, rebuilt by the packaging step and unpacked from
  `app.asar.unpacked`). Pin an Electron line that continues to embed Node 24 or newer so the runtime
  check and the existing database code remain in force.

## Considered Options

- **Tauri v2 with the Node server as a sidecar (rejected).** Tauri's core and plugins are Rust, and
  it does not run Node. Reusing the TypeScript server requires bundling a Node runtime and the
  server as a platform-specific sidecar, then supervising two processes, matching sidecar
  signatures and updates per target, and still rebuilding `better-sqlite3`. It reduces installer
  size relative to Electron, but keeps two runtimes and adds a Rust shell and sidecar lifecycle for
  no domain-code reuse gain.
- **Tauri v2 with the server rewritten in Rust (rejected).** This abandons the TypeScript end-to-end
  stack and duplicates the rule evaluator, Refresh phases, Steam parsing, migrations, HTTP API, and
  contract tests. The migration cost is the whole application, not a wrapper, and the two
  implementations would drift.
- **System-webview shells with a sidecar: Wails, Neutralinojs, or a custom WebView2/WebKit shell
  (rejected).** Each needs a Node sidecar or a backend rewrite, plus shell/updater/signing glue. The
  system webview also varies by OS (WebKitGTK on Linux, WKWebView on macOS, WebView2 on Windows), so
  the existing Chromium Playwright and accessibility evidence would not describe the shipped
  renderer without a second webview test matrix.
- **NW.js (rejected).** It has Node and Chromium like Electron, so the bundle-size cost remains, but
  Electron has the stronger process-isolation model (`utilityProcess`), security guidance, and
  packaging/signing/update ecosystem for the same architecture.
- **Keep the browser-only app or install it as a PWA (rejected for v4).** Neither supervises the
  server, provides an OS-keychain secret store, ships a native installer with code signing and
  updates, or replaces the terminal-dependent lifecycle. The v1 CLI/browser install remains supported
  alongside the desktop build; it is not the desktop wrapper.
- **Electron with the server in the main process instead of a utility process (considered, not
  chosen).** It is simpler, but synchronous SQLite and scan work would block the window's main
  process. `utilityProcess` is built into Electron and keeps the server's existing process boundary.

## Consequences

- **Bundle size is accepted.** Electron ships Chromium and Node with every install, making the
  installed footprint hundreds of megabytes and installers roughly an order of magnitude larger than
  a system-webview build. The application's own assets (including the 1.8 MB HLTB snapshot) are small
  beside the runtime. This is the main cost of the choice; game-cat is a local desktop tool, not a
  bandwidth-sensitive download.
- **Application migration is small.** The server, client, schema, API, and contract tests are
  reused. The new code is an Electron main and utility entry (no preload), window and external-link
  handling, packaging configuration, an optional OS-keychain `SecretStore`, and desktop smoke
  coverage. The existing Chromium Playwright/axe suite still exercises the renderer.
- **Release engineering is the real v4 work.** Per-platform unsigned non-release installers, update
  feeds authenticated by signed update manifests, and a rebuilt `better-sqlite3` binary for each
  Electron ABI are release gates. The native-addon work extends the existing
  [§11](../specs/game-cat-v1.md#11-open-risks) prebuild risk rather than creating a new driver
  dependency.
- **The v1 run contract does not need an amendment.** §8.10 already requires the library start,
  ephemeral port, loopback binding, graceful stop, injectable logging, replaceable secret store,
  single-instance behavior, readiness signal, and Node 24+ runtime floor that the wrapper uses.
  Electron 45 satisfies the Node floor with Node 24.23.0; the wrapper must keep checking
  `process.versions.node` through the existing server path.
- Revisit this decision if Electron stops embedding a supported Node line, or if distribution
  requirements make a sub-50 MB install mandatory enough to fund a Rust server rewrite rather than a
  Node sidecar.
