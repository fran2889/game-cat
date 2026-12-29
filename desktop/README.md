# steam-cat desktop shell

Electron shell for the v4 desktop wrapper. Its tooling and lockfile are isolated from the root CLI
package; run `npm --prefix desktop ci` from the repository root before changing or running it.
This file is the canonical owner for the desktop layout, build/test commands, runtime update and
profile behavior, and test-only seams. Release environment, update feed/manifest signing and
publishing, and pending platform release checks are canonical in
[docs/release/v4-desktop-checklist.md](../docs/release/v4-desktop-checklist.md). All desktop
installers produced here are unsigned non-release artifacts; OS certificate signing and
notarization are not configured.

## Layout

- `src/main.ts` — Electron main process: `--data-dir`, wrapper profile placement, app lifecycle,
  window creation, native startup-error dialog, and external-open handoff.
- `src/profile.ts` — wrapper-only Electron `userData` path (`<appData>/steam-cat-desktop`) keeping it
  distinct from the v1 default data directory.
- `src/server-entry.ts` — Electron `utilityProcess` entry that calls the built server library
  `createServer()` with `port: 0` and `openBrowser: false`, then speaks the private IPC handshake.
- `src/test-refresh-seams.ts` — isolated test-only offline Metadata/ownership and hanging-Metadata
  seams imported by `server-entry.ts`; production leaves their environment variables unset.
- `src/ipc.ts` — structured main/utility handshake messages (`start`, `ready`, `startup-error`,
  `shutdown`, `closed`).
- `src/args.ts` — desktop-only argument parsing.
- `src/security.ts` — loopback-origin navigation guard and documented external-link allowlist.
- `src/update-policy.ts` — pure installed-vs-unpacked/dev-mode detection, signed-update refusal
  policy, HTTPS feed URL validation, embedded policy parsing, and safe error sanitization.
- `src/update-preferences.ts` — wrapper-only `preferences.json` persistence in the wrapper profile
  (`automaticUpdateChecks`; never the steam-cat data directory or `config.json`).
- `src/update-manifest.ts` — Ed25519 EBUM1 update-manifest canonicalization, signing, verification,
  shape/URL validation, and `ELECTRON_BUILDER_UPDATE_SIGN_KEY(_FILE)` key loading shared by
  packaging and runtime. This is a compatibility seam for the pinned toolchain; see the release
  checklist for the rationale.
- `src/update-verify.ts` — fail-closed post-download artifact verification: downloaded file name,
  optional size, and SHA-512 digest against the Ed25519-signed update manifest.
- `src/update-controller.ts` — pure update state machine: preference/disabled guards, fail-closed
  signature checks, automatic download, Later/Restart prompt flow, graceful-restart ordering, and
  bounded safe logging.
- `src/update-electron.ts` — production `electron-updater` adapter: generic HTTPS feed only, no
  custom headers/staging ID, auto-download disabled until manifest verification passes,
  install-on-quit disabled, and fail-closed embedded policy enforcement.
- `src/update-fake.ts` — deterministic test-only provider/dialog/recorder double; production never
  enables it.
- `src/jsonl-recorder.ts` — shared best-effort JSONL recorder for the test update seam.
- `electron-builder.config.cjs` — shared electron-builder configuration evaluated from
  `build-config.cjs` for the current environment: unsigned Linux AppImage/deb, macOS dmg/zip, and
  Windows NSIS targets, asar unpacking for the Electron-ABI `better-sqlite3` addon, notice resources,
  generic update-feed publish config, update-policy resource, and update-manifest hooks.
- `build-config.cjs` — pure platform/target/architecture selection (`--platform`, `--target`,
  `--arch`) plus unsigned artifact naming, HTTPS update feed URL (`STEAM_CAT_UPDATE_FEED_URL`), update
  signing key (`ELECTRON_BUILDER_UPDATE_SIGN_KEY(_FILE)`), and update-manifest helpers used by the
  packaging script and tests. `afterPack` embeds the build's manifest public key into the generated
  `app-update.yml`.
- `../scripts/desktop-update-manifests.mjs` and `../scripts/sign-update-manifest.mjs` — sign and verify
  generated `latest*.yml` manifests with the EBUM1 scheme (`--verify`, `--public-key-file`).
- `resources/GPL-NOTICE.txt` and `resources/THIRD-PARTY-NOTICES.txt` — GPL-3.0-only license and
  corresponding-source notice template plus Electron/bundled-dependency third-party notices; the
  build script fills in the version, source revision, runtime dependency list, and transitive
  `electron-updater` dependencies compiled into the desktop main process.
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
npm run test:desktop:unit
npm run test:desktop
npm run package:desktop
npm run test:desktop:package
```

`test:desktop:unit` runs Node tests that exercise the real `electron-updater` classes against a
local loopback feed with mocked Electron boundaries; `test:desktop` runs it before the Electron
Playwright suite.

`build:desktop` runs the root build once, compiles the Electron main and utility entry points into
`desktop/dist`, stages production dependencies in `desktop/build/app`, rebuilds `better-sqlite3` with
the pinned Electron 45.7.0 headers, and writes the rendered GPL and third-party notices into the
stage. The notice's corresponding-source revision is the current git commit (or the
`STEAM_CAT_SOURCE_REVISION` build override when building from an exported source tree). The generic
prebuilds are removed from the stage so the Electron-ABI `build/Release/better_sqlite3.node` is the
only addon the utility process can load. The root `node_modules` is never modified.

`package:desktop` reuses the stage and runs electron-builder for the selected platform targets:
Linux `AppImage` + `deb` (leaving `desktop/build/artifacts/linux-unpacked`), macOS `dmg` + updater
`zip`, or Windows `nsis`. Select with `--platform linux|mac|win`, optional `--target`, and `--arch
x64|arm64`; the defaults are the host platform's full target set (Linux x64 for the existing
scripts). Supported architectures are Linux x64, macOS x64/arm64, and Windows x64, with packaging
run on the matching host OS/architecture for the rebuilt native SQLite addon. Every desktop artifact
is explicitly labeled `unsigned` and is a non-release artifact; OS code signing and notarization are
not configured, so unsigned installers must never be presented as release deliverables.

Update feed/manifest signing keys, key generation, publishing steps, and pending host checks are
documented in [docs/release/v4-desktop-checklist.md](../docs/release/v4-desktop-checklist.md).

## Desktop behavior

The desktop app is launched from the stage with `npm --prefix desktop start -- --data-dir <path>`.
Without `--data-dir`, the server resolves `STEAM_CAT_DATA_DIR` or the v1 OS default. Electron's
wrapper profile is placed at `<appData>/steam-cat-desktop` (`$XDG_CONFIG_HOME/steam-cat-desktop` on
Linux, `~/Library/Application Support/steam-cat-desktop` on macOS, `%APPDATA%\steam-cat-desktop` on
Windows) and is never used as the steam-cat data directory. This keeps the wrapper profile distinct
from the v1 data directory on every platform, including macOS where both Electron's default userData
and the v1 data directory would otherwise resolve to `~/Library/Application Support/steam-cat`.

Installed packaged builds request the generic feed once after startup on a later turn, never
delaying the window or server. Development, `*-unpacked`/stage builds, and the explicit test-disable
seam perform no real checks. Requests are plain generic-feed GET/download traffic via
`electron-updater` with no Library, Smart Collection, Steam Account, or Steam Web API key data, no
custom headers/body, and the staging-id header is suppressed. The production feed URL is HTTPS-only
with no credentials; packaging and runtime (`app-update.yml`) reject plaintext HTTP or malformed
URLs, and a non-HTTPS embedded feed fails closed with `ERR_UPDATER_FEED_URL_INVALID` before any
request. Before downloading, the EBUM1 manifest signature must verify against the embedded public
key and signed-manifest SHA-512 verification must be configured (`platformVerification:
"signed-manifest-sha512"`). Unsigned, tampered, plaintext-HTTP, or unverified manifests/artifacts
are refused fail-closed and logged without crashing or blocking startup. After download the artifact
file name, optional size, and SHA-512 digest are verified against the signed manifest before any
prompt; if verification fails or cannot be observed, the update is refused with
`ERR_UPDATER_ARTIFACT_SIGNATURE_UNVERIFIED`. A native dialog then offers `Restart now` / `Later`;
`Later` leaves the app, server, and active Refresh untouched and `autoInstallOnAppQuit` stays
disabled; `Restart now` waits for the existing graceful server shutdown (interrupting Refresh,
closing SQLite, releasing the lock) before invoking quit-and-install/relaunch.

The native Preferences menu has an `Automatically Check for Updates` checkbox (persisted in the
wrapper profile's `preferences.json`, not steam-cat's data directory/`config.json`) and a
`Check for Updates…` item; when the preference is off, both startup and manual checks make no feed
request. Update failures/offline conditions log one bounded single-line `[desktop] update ...`
record to stderr (and the fake recorder in tests) with no secrets or Library data.

The packaged app unpacks `node_modules/better-sqlite3` from `app.asar` into `app.asar.unpacked` and
ships GPL, corresponding source, Electron, Chromium, and runtime-dependency notices in `resources/`
on every platform. `test:desktop:package` is Linux-only; it packages and then launches the
`linux-unpacked` binary (not the development stage) against a fresh temporary data directory and
synthetic Steam fixture: it
checks migrations, `/api/status`, the UI, bundled HLTB snapshot, lock/log files, clean SIGTERM
shutdown, version/schema consistency with the repository build, and that removing an extracted deb
install leaves the data directory untouched. On headless Linux, run the desktop tests under
`xvfb-run -a`.

## Test seams

These environment variables exist for automated desktop tests only and have safe production
defaults. They are compiled into the desktop bundles and act only when explicitly set; they are not
a security boundary:

- `STEAM_CAT_DESKTOP_TEST_DISABLE_STARTUP_REFRESH=1` passes `startupRefresh: false` to the server
  library so the smoke test makes no metadata network requests.
- `STEAM_CAT_DESKTOP_TEST_NO_DIALOG=1` prints a structured startup failure line
  (`steam-cat: <CODE>: <message>`) to stderr and exits non-zero without opening a native dialog.
- `STEAM_CAT_DESKTOP_TEST_EXTERNAL_OPEN_LOG=<path>` appends each validated external URL (documented
  Steam/HLTB pages and `steam://rungameid/<appId>`) to `<path>` as one line instead of calling
  `shell.openExternal`. Production leaves it unset and uses the OS external-open path.
- `STEAM_CAT_DESKTOP_TEST_READY_LOG=<path>` writes `{ "url", "port" }` after the utility process is
  ready so the packaged-app smoke test can reach the packaged loopback boundary without scraping
  stdout. Production leaves it unset and writes nothing.
- `STEAM_CAT_DESKTOP_TEST_HANG_METADATA=<marker-path>` replaces the production Metadata adapters with
  a deterministic offline source: the first selected Game settles with a persisted `missing` row,
  then the next writes `{ completedAppId, hangingAppId }` to the marker file and waits for the
  graceful-shutdown abort. This lets the E2E suite exercise interruption, completed-work
  preservation, and hard-kill recovery without external network calls.
- `STEAM_CAT_DESKTOP_TEST_OFFLINE_REFRESH=1` replaces all three Metadata adapters with deterministic
  offline successes and the ownership adapter with an empty roster so the onboarding `all` + Fetch
  flow completes in the Electron E2E without any external network call.
- `STEAM_CAT_DESKTOP_TEST_DISABLE_UPDATE=1` disables all update checks (including fake-provider
  activation) and is used by the packaged-app smoke test so it never contacts a feed.
- `STEAM_CAT_DESKTOP_TEST_UPDATE_FAKE=<json-path>` enables the deterministic local fake update
  provider/dialog/recorder in development/unpacked E2E builds without any network feed. The JSON
  object supports `kind` (`downloaded`, `not-available`, `offline`, `unsigned-manifest`,
  `unverified-manifest`, `unverified-artifact`), `version`, `manifestSigned`,
  `manifestSignatureVerified` (legacy alias `signatureVerified`), `artifactSignatureVerified`,
  `platformVerificationAvailable`, `dialogChoice` (`later` or `restart`), `installFails`,
  `feedUrl` (HTTPS only), `recorder` (JSONL file recording checks/GET request descriptors,
  downloads, dialogs, shutdown order, and safe log events), `checkDelayMs`, `errorCode`, and
  `errorMessage`. Malformed fake configs disable updates fail-closed; production leaves the
  variable unset.

Unit and integration tests also inject `ElectronUpdateProvider` constructor seams (`updater` and
`artifactVerification`) plus a loopback test feed server to exercise production manifest fetching,
signature verification, download, and artifact refusal without a real hosted feed. Production never
injects those seams and uses `electron-updater` with the embedded policy and configuration.

The standard v1 environment variables, including `STEAM_CAT_STEAM_ROOT`, pass through to the utility
process unchanged. Desktop logs remain in `<data-dir>/logs/steam-cat.log` with the same JSONL
format, rotation, and redaction; the main process forwards utility stderr unchanged.
