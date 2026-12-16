# game-cat

A better way to browse and filter a Steam library: a locally-run web app that reads local Steam data, adds metadata from SteamSpy, the storefront, and Steam reviews, and saves reusable Smart Collections.

Steam-only for now. Later phases add writing Smart Collections back to Steam as Steam Collections,
and the Electron desktop shell lives under [`desktop/`](desktop/README.md).

## Status

The v1 contract is merged and authoritative:
[docs/specs/game-cat-v1.md](docs/specs/game-cat-v1.md). The server, configuration, data directory,
lock, logging, SQLite schema, local Steam scan, ownership and Metadata Refresh, Library browser, Rule
evaluator, Smart Collections, onboarding, and packaging/lifecycle seams are implemented.

The v2 HLTB seam is specified in
[docs/specs/game-cat-v2-hltb.md](docs/specs/game-cat-v2-hltb.md). It bundles a transformed factual
PC/Mac/Linux snapshot matched title-first, and offers an explicit, opt-in live lookup for misses. How Long To Beat's
`robots.txt` and the Ziff Davis Terms of Use prohibit automated retrieval, so the live path is
opt-in and never runs automatically
([ADR 0008](docs/adr/0008-hltb-snapshot-and-live-fallback.md)). The snapshot's provenance and
MIT licence are in [docs/third-party/hltb-dataset.md](docs/third-party/hltb-dataset.md).

The recorded v1 release verification, including the Linux results and the items that still need a real
Steam client or a macOS/Windows host, is in
[docs/release/v1-checklist.md](docs/release/v1-checklist.md).

## Install

Node 24 or newer and npm with the committed lockfile are required. The supported install is a pinned
Git tag or commit; a floating branch can change the data contract.

```sh
npm install -g github:fran2889/game-cat#v0.1.0
game-cat
```

The install runs the package's `prepare` build, installs the `game-cat` binary, and does not require
a source checkout. Contributors use the development path below.

## Versioning

`v1`, `v2`, `v3`, and `v4` are product phases, not SemVer majors. The package follows ordinary
SemVer independently:

- The v1 phase ships as `0.1.0`.
- Backwards-compatible feature milestones bump the minor version (`0.2.0`, `0.3.0`, ...); fixes bump
  the patch version. Milestones may ship out of order or gain features between them, so future
  versions are not pinned in advance.
- `1.0.0` is declared manually when the contract is stable.
- `DB_SCHEMA_VERSION` is independent of the package version; `game-cat --version` prints both.

`APP_VERSION` is read from `package.json`, which is the single source of truth.

```sh
game-cat --help       # documented flags
game-cat --version    # app version and bundled database schema version
```

The server binds `127.0.0.1:4780` by default. `--port 0` asks the OS for a port; the resolved URL is
printed. The data directory defaults to the OS per-user location and can be set with `--data-dir` or
`GAME_CAT_DATA_DIR`. See [§8.3](docs/specs/game-cat-v1.md#83-data-directory-and-configuration) for
the layout, permissions, and configuration precedence.

## Run

- `--data-dir <path>` overrides `GAME_CAT_DATA_DIR` and the OS default.
- `--port <number>` overrides `GAME_CAT_PORT` and `config.json`.
- `--no-open` disables the browser; a missing TTY or browser is never a startup error.
- `--log-level <level>` overrides `GAME_CAT_LOG_LEVEL` and `config.json`.

The app creates the data directory, applies migrations, prints the URL, opens the browser, and then
shows onboarding or starts the automatic Fetch. One process owns one data directory. A second start
exits `ALREADY_RUNNING` with the owning PID and never opens, migrates, or deletes the lock.

## Lifecycle and logs

`game-cat` is a foreground process. SIGINT, SIGTERM, and SIGHUP stop accepting connections, abort
in-flight upstream requests, finish the short database transaction, mark the active run
`INTERRUPTED` (or finish it), close SQLite, release the lock, and exit 0. Cleanup still running after
5 seconds logs a warning; at 10 seconds the process exits non-zero. A second signal exits
immediately. A hard kill leaves committed SQLite data intact; the next start reconciles the stale run.

Logs are JSON lines in `<data-dir>/logs/game-cat.log`, rotating at 10 MB and keeping three files.
stderr is human-readable on a TTY and JSON otherwise. The Steam Web API key, `AccountName`, raw
upstream payloads, and launch options are never logged.

## Development

Requires Node 24 or newer and npm with the committed lockfile.

```sh
npm ci
npm run dev        # API on 4780, Vite UI on http://127.0.0.1:5173/
npm test           # unit, integration, contract, and packaging metadata
npm run check      # formatting, Markdown, links, and typecheck
npm run build      # server and static client in dist/
npm start          # production-shaped single process
npm run test:e2e   # Playwright with headless Chromium
npm run test:package # pack, global-install, and smoke-test the tarball
npm run test:perf  # fixed 20,000-Game / 1,300-Game performance budgets
npm run contract:golden # recapture tests/contract/golden.json from the HTTP API
npm run lint       # fail on focused/skipped tests, keys, AccountName, or raw user paths
```

`test:perf` builds first, measures p50/p95, and exits non-zero on a missed budget. See
[docs/perf.md](docs/perf.md) for the fixture seeds, recorded results, and the reference runner.

Use a separate data directory while developing:

```sh
GAME_CAT_DATA_DIR="$PWD/.data" npm run dev
```

The library entry point for a desktop wrapper is `dist/server/index.js`:

```js
import { createServer } from "game-cat";

const server = await createServer({
  port: 0,
  openBrowser: false,
  logSink: process.stderr,
  secretStore, // optional: OS keychain instead of config.json
});
console.log(server.url); // readiness: GET /api/status returns 200
await server.close(); // resolves after SQLite closes
```

### Desktop shell

The Electron desktop shell lives under `desktop/` with its own `package.json` and lockfile. Electron
and desktop build tooling are not part of the root CLI package's dependency or install path.

```sh
npm --prefix desktop ci       # Electron shell tooling only; never installed by root npm ci
npm run build:desktop         # one root build, compile desktop/, stage desktop/build/app
npm run package:desktop       # build once + unsigned Linux AppImage, deb, and linux-unpacked
npm run typecheck:desktop     # desktop TypeScript against the Electron types
npm --prefix desktop start -- --data-dir /tmp/game-cat-data
npm run test:desktop          # build + Playwright Electron smoke test (offline fixture)
npm run test:desktop:package  # package + launch the unpacked Linux artifact (offline smoke)
```

`build:desktop` runs the normal root build once, compiles `desktop/src/main.ts` and
`desktop/src/server-entry.ts`, stages production dependencies in `desktop/build/app`, rebuilds
`better-sqlite3` against the pinned Electron 45.7.0 headers for the requested architecture with the
generic prebuilds removed, and generates the GPL and third-party notices for the stage. Electron
45.7.0 embeds Node 24, keeping the v1 `Node >= 24` runtime floor inside the desktop app.

`package:desktop` reuses that single stage and runs electron-builder for the selected platform.
It supports `--platform linux|mac|win`, `--target` (Linux `AppImage,deb`; macOS `dmg,zip`; Windows
`nsis`), and `--arch x64|arm64`; the default on Linux is the unsigned Linux `AppImage` and `deb`
targets with the unpacked packaged app at `desktop/build/artifacts/linux-unpacked`. Supported
architectures are Linux x64, macOS x64 and arm64, and Windows x64; packaging for a platform must run
on a host of that platform (per architecture for the native SQLite addon). Local and CI builds lack
signing credentials and are explicitly unsigned non-release artifacts: their names include
`unsigned`, macOS signing/notarization and Windows Authenticode signing are disabled, and they must
not be presented as release deliverables. Release env hooks (`CSC_LINK`, `APPLE_ID` or API-key
notarization variables, `WIN_CSC_LINK`/`WIN_CSC_KEY_PASSWORD` or `CSC_*` fallback, and optional
`WIN_PUBLISHER_NAME`) enable signed/notarized names without `unsigned`. Update metadata is configured
with a generic feed (`GAME_CAT_UPDATE_FEED_URL`, defaulting to
`https://github.com/fran2889/game-cat/releases/latest/download`) and signed with an Ed25519
update-manifest key via `ELECTRON_BUILDER_UPDATE_SIGN_KEY` (base64-encoded PKCS#8 PEM) or
`ELECTRON_BUILDER_UPDATE_SIGN_KEY_FILE`; the generated `latest*.yml` manifests use the EBUM1 scheme
and the public key is embedded in `resources/update-policy.json` and signed builds'
`app-update.yml`. Local unsigned builds without a key still package and smoke-test, but embed a
fail-closed update policy and unsigned metadata that must not be published. The full release
procedure, update signing/publishing steps, and pending macOS/Windows host checks are in
[docs/release/v4-desktop-checklist.md](docs/release/v4-desktop-checklist.md).

Artifacts are written under the ignored `desktop/build/artifacts/` directory. Every target keeps the
native Electron-ABI `better-sqlite3` addon in `resources/app.asar.unpacked`, and ships `LICENSE`,
`desktop/resources/GPL-NOTICE.txt` (with version and corresponding-source information),
`desktop/resources/THIRD-PARTY-NOTICES.txt`, `LICENSE.electron.txt`, and `LICENSES.chromium.html` in
its resources directory as well as in `app.asar`. The Linux package smoke test launches the
electron-builder `linux-unpacked` binary (not the development stage) against a fresh data directory
and synthetic Steam fixture, verifies migrations, `/api/status`, the UI, bundled HLTB snapshot, lock
and log files, clean SIGTERM shutdown, and that removing an extracted install leaves the data
directory untouched. On headless Linux, run desktop tests under `xvfb-run -a`.

The main process starts the v1 server library entry in an Electron `utilityProcess` with
`port: 0`, `openBrowser: false`, and an explicit `--data-dir` only when supplied (otherwise
`GAME_CAT_DATA_DIR` and the v1 OS default apply). It shows the sandboxed, context-isolated window only
after the structured ready handshake, and quits only after the server's graceful `close()` resolves.

Installed packaged builds check the configured generic update feed once after startup without
delaying or blocking the window or server. Development, unpacked packaging output, and explicitly
disabled test runs perform no real update checks. A native Preferences menu contains an
`Automatically Check for Updates` toggle persisted in Electron's wrapper-only userData
(`preferences.json`), never in the game-cat data directory or `config.json`, and a manual
`Check for Updates…` item that respects the disabled preference. Update traffic is only a
generic-feed GET/download with no Library, Smart Collection, Steam Account, or Steam Web API key
data, custom headers, or request body; failures and offline conditions are logged as bounded safe
lines without blocking startup or prompting. Found updates are downloaded automatically only after
the signed EBUM1 manifest and platform verification policy pass; unsigned, tampered, or unverified
manifests/artifacts are refused fail-closed. After download, a native dialog offers `Restart now` or
`Later`: `Later` leaves the running app/server/Refresh untouched and never auto-installs on quit;
`Restart now` performs the existing graceful server shutdown (interrupting active Refresh work,
closing SQLite, releasing the lock) before invoking the updater's quit-and-install path.

Test-only environment seams used by the desktop E2E suite are
`GAME_CAT_DESKTOP_TEST_DISABLE_STARTUP_REFRESH=1` (disables the automatic startup Refresh so no
metadata network work starts), `GAME_CAT_DESKTOP_TEST_NO_DIALOG=1` (prints structured startup
failures to stderr and exits non-zero without a native dialog), and
`GAME_CAT_DESKTOP_TEST_EXTERNAL_OPEN_LOG=<path>` (records allowlisted OS external-open URLs to a file
instead of launching a browser or Steam; production leaves it unset and uses `shell.openExternal`),
`GAME_CAT_DESKTOP_TEST_READY_LOG=<path>` (writes `{ "url", "port" }` after the server is ready so the
packaged-app smoke test can reach the packaged loopback boundary; production leaves it unset), and
`GAME_CAT_DESKTOP_TEST_HANG_METADATA=<marker-path>` (replaces the Metadata adapters with a
deterministic offline source that completes one Game, then writes the marker and waits for the
graceful-shutdown abort). Update test seams are `GAME_CAT_DESKTOP_TEST_DISABLE_UPDATE=1` (disables
update checks even in fake/packaged smoke runs), and `GAME_CAT_DESKTOP_TEST_UPDATE_FAKE=<json-path>`
(a deterministic local fake provider/dialog/recorder; its JSON config supports `kind`
(`downloaded`, `not-available`, `offline`, `unsigned-manifest`, `unverified-manifest`,
`unverified-artifact`), `version`, `manifestSigned`, `signatureVerified`,
`artifactSignatureVerified`, `platformVerificationAvailable`, `dialogChoice` (`later`/`restart`),
`feedUrl`, `recorder`, `checkDelayMs`, `errorCode`, and `errorMessage`). Production never sets the
fake seam; malformed fake configs disable updates fail-closed.

`npm run check` runs Prettier, Markdownlint, link validation, typecheck, and ESLint. CI runs
`npm run check`, `npm run build`, and `npm test` on Node 24 and 26 (Linux),
E2E on Node 24 with Chromium, and the package smoke test on Node 24. Performance budgets run in the
nightly/manual `perf` workflow (Node 24 with Chromium), not on every pull request. See
[§10.7](docs/specs/game-cat-v1.md#107-ci-and-commands) and the recorded
[release checklist](docs/release/v1-checklist.md).

## Planning

- [GLOSSARY.md](GLOSSARY.md) - the project's vocabulary.
- [docs/specs/game-cat-v1.md](docs/specs/game-cat-v1.md) - the merged, authoritative v1 contract.
- [docs/release/v1-checklist.md](docs/release/v1-checklist.md) - recorded v1 release results and gaps.
- [docs/release/v4-desktop-checklist.md](docs/release/v4-desktop-checklist.md) - v4 desktop Linux/macOS/Windows build, signing, update feed, and install checks with pending platform gaps.
- [docs/adr/](docs/adr/) - architecture decisions.
- [docs/research/](docs/research/) - research notes, one file per question, each on its own `research/<slug>` branch.

## License

Copyright (C) 2026 Fran.

game-cat is licensed under the [GNU General Public License, version 3 only](LICENSE), SPDX
`GPL-3.0-only`. The license covers the application code, tooling, and documentation in this
repository. See [ADR 0002](docs/adr/0002-license.md) for the rationale.

SteamSpy data, store metadata, and Cover Art are fetched at runtime and never redistributed (see
[Metadata and Cover Art](GLOSSARY.md)); they remain subject to SteamSpy's and Valve's unresolved
terms, and this project's license grants no rights to them.
