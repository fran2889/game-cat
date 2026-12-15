# game-cat desktop shell

Electron shell for the v4 desktop wrapper. Its tooling and lockfile are isolated from the root CLI
package; run `npm --prefix desktop ci` from the repository root before changing or running it.

## Layout

- `src/main.ts` — Electron main process: `--data-dir`, app lifecycle, window creation, native
  startup-error dialog, and external-open handoff.
- `src/server-entry.ts` — Electron `utilityProcess` entry that calls the built server library
  `createServer()` with `port: 0` and `openBrowser: false`, then speaks the private IPC handshake.
- `src/ipc.ts` — structured main/utility handshake messages (`start`, `ready`, `startup-error`,
  `shutdown`, `closed`).
- `src/args.ts` — desktop-only argument parsing.
- `src/security.ts` — loopback-origin navigation guard and documented external-link allowlist.
- `electron-builder.config.cjs` — Linux AppImage/deb packaging configuration, asar unpacking for the
  Electron-ABI `better-sqlite3` addon, and notice resources. It is structured to extend for the
  macOS/Windows and update tickets without adding any desktop tooling to the root package.
- `resources/GPL-NOTICE.txt` and `resources/THIRD-PARTY-NOTICES.txt` — GPL-3.0-only license and
  corresponding-source notice template plus Electron/bundled-dependency third-party notices; the
  build script fills in the version, source revision, and runtime dependency list.
- `build/app` (ignored) — staged application payload consumed by the Electron smoke test and the
  electron-builder package step: root `dist/`, compiled `desktop/dist/`, `resources/`, `migrations/`,
  notices, and Electron-ABI production dependencies.
- `build/artifacts` (ignored) — unsigned Linux `AppImage` and `deb` outputs plus `linux-unpacked` used
  by the packaged-app smoke test.

## Build and test

From the repository root:

```sh
npm --prefix desktop ci
npm run build:desktop
npm run typecheck:desktop
npm run test:desktop
npm run package:desktop
npm run test:desktop:package
```

`build:desktop` runs the root build once, compiles the two Electron entry points into `desktop/dist`,
stages production dependencies in `desktop/build/app`, rebuilds `better-sqlite3` with the pinned
Electron 45.7.0 headers, and writes the rendered GPL and third-party notices into the stage. The
notice's corresponding-source revision is the current git commit (or the `GAME_CAT_SOURCE_REVISION`
build override when building from an exported source tree). The generic prebuilds are removed from
the stage so the Electron-ABI `build/Release/better_sqlite3.node` is the only addon the utility
process can load. The root `node_modules` is never modified.

`package:desktop` reuses the stage and runs electron-builder once for unsigned Linux `AppImage` and
`deb` targets; electron-builder also leaves `desktop/build/artifacts/linux-unpacked`. Artifact names
include `unsigned` and are local/CI non-release builds. The packaged app unpacks
`node_modules/better-sqlite3` from `app.asar` into `app.asar.unpacked` and ships GPL, corresponding
source, Electron, Chromium, and runtime-dependency notices in `resources/`. `test:desktop:package`
packages and then launches the `linux-unpacked` binary (not the development stage) against a fresh
temporary data directory and synthetic Steam fixture: it checks migrations, `/api/status`, the UI,
bundled HLTB snapshot, lock/log files, clean SIGTERM shutdown, version/schema consistency with the
repository build, and that removing an extracted deb install leaves the data directory untouched. On
headless Linux, run the desktop tests under `xvfb-run -a`.

The desktop app is launched from the stage with `npm --prefix desktop start -- --data-dir <path>`.
Without `--data-dir`, the server resolves `GAME_CAT_DATA_DIR` or the v1 OS default; Electron's
`userData` path is never used as the game-cat data directory.

## Test seams

These environment variables exist for automated desktop tests only and have safe production
defaults:

- `GAME_CAT_DESKTOP_TEST_DISABLE_STARTUP_REFRESH=1` passes `startupRefresh: false` to the server
  library so the smoke test makes no metadata network requests.
- `GAME_CAT_DESKTOP_TEST_NO_DIALOG=1` prints a structured startup failure line
  (`game-cat: <CODE>: <message>`) to stderr and exits non-zero without opening a native dialog.
- `GAME_CAT_DESKTOP_TEST_EXTERNAL_OPEN_LOG=<path>` appends each validated external URL (documented
  Steam/HLTB pages and `steam://rungameid/<appId>`) to `<path>` as one line instead of calling
  `shell.openExternal`. Production leaves it unset and uses the OS external-open path.
- `GAME_CAT_DESKTOP_TEST_READY_LOG=<path>` writes `{ "url", "port" }` after the utility process is
  ready so the packaged-app smoke test can reach the packaged loopback boundary without scraping
  stdout. Production leaves it unset and writes nothing.
- `GAME_CAT_DESKTOP_TEST_HANG_METADATA=<marker-path>` replaces the production Metadata adapters with
  a deterministic offline source: the first selected Game settles with a persisted `missing` row,
  then the next writes `{ completedAppId, hangingAppId }` to the marker file and waits for the
  graceful-shutdown abort. This lets the E2E suite exercise interruption, completed-work
  preservation, and hard-kill recovery without external network calls.

The standard v1 environment variables, including `GAME_CAT_STEAM_ROOT`, pass through to the utility
process unchanged. Desktop logs remain in `<data-dir>/logs/game-cat.log` with the same JSONL
format, rotation, and redaction; the main process forwards utility stderr unchanged.
