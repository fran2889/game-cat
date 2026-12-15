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
- `build/app` (ignored) — staged application payload consumed by the Electron smoke test and later
  packaging tickets: root `dist/`, compiled `desktop/dist/`, `resources/`, and Electron-ABI
  production dependencies.

## Build and test

From the repository root:

```sh
npm --prefix desktop ci
npm run build:desktop
npm run typecheck:desktop
npm run test:desktop
```

`build:desktop` runs the root build once, compiles the two Electron entry points into `desktop/dist`,
stages production dependencies in `desktop/build/app`, and rebuilds `better-sqlite3` with the pinned
Electron 45.7.0 headers. The generic prebuilds are removed from the stage so the Electron-ABI
`build/Release/better_sqlite3.node` is the only addon the utility process can load. The root
`node_modules` is never modified.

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
- `GAME_CAT_DESKTOP_TEST_HANG_METADATA=<marker-path>` replaces the production Metadata adapters with
  a deterministic offline source: the first selected Game settles with a persisted `missing` row,
  then the next writes `{ completedAppId, hangingAppId }` to the marker file and waits for the
  graceful-shutdown abort. This lets the E2E suite exercise interruption, completed-work
  preservation, and hard-kill recovery without external network calls.

The standard v1 environment variables, including `GAME_CAT_STEAM_ROOT`, pass through to the utility
process unchanged. Desktop logs remain in `<data-dir>/logs/game-cat.log` with the same JSONL
format, rotation, and redaction; the main process forwards utility stderr unchanged.
