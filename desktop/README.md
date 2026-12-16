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
- `src/update-policy.ts` — pure installed-vs-unpacked/dev-mode detection, signed-update refusal
  policy, embedded policy parsing, and safe error sanitization.
- `src/update-preferences.ts` — wrapper-only `preferences.json` persistence in Electron's userData
  (`automaticUpdateChecks`; never the game-cat data directory or `config.json`).
- `src/update-manifest.ts` — Ed25519 EBUM1 update-manifest canonicalization, signing, verification,
  shape validation, and `ELECTRON_BUILDER_UPDATE_SIGN_KEY(_FILE)` key loading shared by packaging
  and runtime.
- `src/update-controller.ts` — pure update state machine: preference/disabled guards, fail-closed
  signature checks, automatic download, Later/Restart prompt flow, graceful-restart ordering, and
  bounded safe logging.
- `src/update-electron.ts` — production `electron-updater` adapter: generic feed only, no custom
  headers/staging ID, auto-download disabled until manifest verification passes, install-on-quit
  disabled, and fail-closed embedded policy enforcement.
- `src/update-fake.ts` — deterministic test-only provider/dialog/recorder double; production never
  enables it.
- `electron-builder.config.cjs` — shared electron-builder configuration evaluated from
  `build-config.cjs` for the current environment: Linux AppImage/deb, macOS dmg/zip, and Windows NSIS
  targets, asar unpacking for the Electron-ABI `better-sqlite3` addon, notice resources, generic
  update-feed publish config, update-policy resource, and env-driven macOS/Windows signing,
  notarization, and update-manifest hooks.
- `build-config.cjs` — pure platform/target/architecture selection (`--platform`, `--target`,
  `--arch`) plus signed/unsigned naming, update feed URL (`GAME_CAT_UPDATE_FEED_URL`), update
  signing key (`ELECTRON_BUILDER_UPDATE_SIGN_KEY(_FILE)`), and release-env resolution helpers used by
  the packaging script and tests. `afterPack` embeds the signed build's public key into the generated
  `app-update.yml`.
- `../scripts/desktop-update-manifests.mjs` and `../scripts/sign-update-manifest.mjs` — sign and verify
  generated `latest*.yml` manifests with the EBUM1 scheme (`--verify`, `--public-key-file`).
- `resources/GPL-NOTICE.txt` and `resources/THIRD-PARTY-NOTICES.txt` — GPL-3.0-only license and
  corresponding-source notice template plus Electron/bundled-dependency third-party notices; the
  build script fills in the version, source revision, and runtime dependency list.
- `resources/entitlements.mac.plist` and `resources/entitlements.mac.inherit.plist` — hardened
  runtime entitlements used only by signed/notarized macOS builds.
- `build/app` (ignored) — staged application payload consumed by the Electron smoke test and the
  electron-builder package step: root `dist/`, compiled `desktop/dist/`, `resources/`, `migrations/`,
  notices, and Electron-ABI production dependencies for the target architecture.
- `build/artifacts` (ignored) — packaged outputs (`linux-unpacked`, unsigned Linux `AppImage`/`deb`
  by default; `mac` DMG/zip or Windows NSIS when packaged on those hosts).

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

`package:desktop` reuses the stage and runs electron-builder for the selected platform targets:
Linux `AppImage` + `deb` (leaving `desktop/build/artifacts/linux-unpacked`), macOS `dmg` + updater
`zip`, or Windows `nsis`. Select with `--platform linux|mac|win`, optional `--target`, and `--arch
x64|arm64`; the defaults are the host platform's full target set (Linux x64 for the existing
scripts). Supported architectures are Linux x64, macOS x64/arm64, and Windows x64, with packaging
run on the matching host OS/architecture for the rebuilt native SQLite addon.

Signing is enabled only by release environment credentials: macOS needs `CSC_LINK` plus an Apple ID,
App Store Connect API-key, or keychain notarization credential set (Developer ID signing, hardened
runtime, entitlements, notarization); Windows needs `WIN_CSC_LINK`/`WIN_CSC_KEY_PASSWORD` or the
`CSC_*` fallback (Authenticode, update signature verification, optional `WIN_PUBLISHER_NAME`).
Without credentials, macOS signing/notarization and Windows signing/update signature verification
are explicitly disabled and artifact names carry `unsigned`; they are local/CI non-release builds.
Signed artifact names omit `unsigned`. Never present an unsigned artifact as release-ready. The full
release procedure, including pending macOS/Windows host checks, is in
[docs/release/v4-desktop-checklist.md](../docs/release/v4-desktop-checklist.md).

The desktop config always embeds a generic update feed in `app-update.yml`:
`GAME_CAT_UPDATE_FEED_URL` overrides the documented default
`https://github.com/fran2889/game-cat/releases/latest/download` (http/https, no credentials). Release
builds sign the generated `latest*.yml` manifests with an Ed25519 key from
`ELECTRON_BUILDER_UPDATE_SIGN_KEY` (base64 PKCS#8 PEM) or
`ELECTRON_BUILDER_UPDATE_SIGN_KEY_FILE`. The pinned electron-builder `26.18.0` predates built-in
`updateManifest` signing, so the packager signs the same `latest*.yml` metadata with the EBUM1 scheme
used by electron-builder's signed update manifests; the public key is embedded in
`resources/update-policy.json` and in signed builds' `resources/app-update.yml`. macOS/Windows
update-manifest signing is rejected unless the matching platform signing/notarization credentials are
also configured. Local/CI builds without the update key still package with a fail-closed
`update-policy.json` (`updateManifestSigned: false`, `platformVerification: "none"`) and unsigned
non-release metadata; they must not be published and cannot install updates.

### Update behavior

Installed packaged builds request the generic feed once after startup on a later turn, never
delaying the window or server. Development, `*-unpacked`/stage builds, and the explicit test-disable
seam perform no real checks. Requests are plain generic-feed GET/download traffic via
`electron-updater` with no Library, Smart Collection, Steam Account, or Steam Web API key data, no
custom headers/body, and the staging-id header is suppressed. Before downloading, the EBUM1 manifest
signature must verify against the embedded public key and the platform verification policy must be
available (Windows Authenticode publisher from `app-update.yml` with `verifyUpdateCodeSignature`,
macOS code signature, or Linux signed-manifest SHA-512); unsigned, tampered, or unverified
manifests/artifacts are refused fail-closed and logged without crashing or blocking startup. After
download a native dialog offers `Restart now` / `Later`; `Later` leaves the app, server, and active
Refresh untouched and `autoInstallOnAppQuit` stays disabled; `Restart now` waits for the existing
graceful server shutdown (interrupting Refresh, closing SQLite, releasing the lock) before invoking
quit-and-install/relaunch.

The native Preferences menu has an `Automatically Check for Updates` checkbox (persisted in
Electron userData `preferences.json`, not game-cat's data directory/`config.json`) and a
`Check for Updates…` item; when the preference is off, both startup and manual checks make no feed
request. Update failures/offline conditions log one bounded single-line `[desktop] update ...`
record to stderr (and the fake recorder in tests) with no secrets or Library data.

The packaged app unpacks `node_modules/better-sqlite3` from `app.asar` into `app.asar.unpacked` and
ships GPL, corresponding source, Electron, Chromium, and runtime-dependency notices in `resources/`
on every platform. `test:desktop:package` packages and then launches the `linux-unpacked` binary (not
the development stage) against a fresh temporary data directory and synthetic Steam fixture: it
checks migrations, `/api/status`, the UI, bundled HLTB snapshot, lock/log files, clean SIGTERM
shutdown, version/schema consistency with the repository build, and that removing an extracted deb
install leaves the data directory untouched. On headless Linux, run the desktop tests under
`xvfb-run -a`.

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
- `GAME_CAT_DESKTOP_TEST_DISABLE_UPDATE=1` disables all update checks (including fake-provider
  activation) and is used by the packaged-app smoke test so it never contacts a feed.
- `GAME_CAT_DESKTOP_TEST_UPDATE_FAKE=<json-path>` enables the deterministic local fake update
  provider/dialog/recorder in development/unpacked E2E builds without any network feed. The JSON
  object supports `kind` (`downloaded`, `not-available`, `offline`, `unsigned-manifest`,
  `unverified-manifest`, `unverified-artifact`), `version`, `manifestSigned`, `signatureVerified`,
  `artifactSignatureVerified`, `platformVerificationAvailable`, `dialogChoice` (`later` or
  `restart`), `feedUrl`, `recorder` (JSONL file recording checks/GET request descriptors, downloads,
  dialogs, shutdown order, and safe log events), `checkDelayMs`, `errorCode`, and `errorMessage`.
  Malformed fake configs disable updates fail-closed; production leaves the variable unset.

The standard v1 environment variables, including `GAME_CAT_STEAM_ROOT`, pass through to the utility
process unchanged. Desktop logs remain in `<data-dir>/logs/game-cat.log` with the same JSONL
format, rotation, and redaction; the main process forwards utility stderr unchanged.
