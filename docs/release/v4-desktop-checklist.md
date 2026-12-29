# v4 desktop release checklist

This note is the canonical owner for desktop release environment variables, update feed/manifest
signing and publishing, and platform verification status. Desktop layout, build/test commands,
runtime update/profile behavior, and test-only seams are canonical in
[desktop/README.md](../../desktop/README.md).

This note records the build, update feed, and install checks for the v4 Electron desktop packages
described in issues [#117](https://github.com/fran2889/steam-cat/issues/117),
[#122](https://github.com/fran2889/steam-cat/issues/122), and
[#123](https://github.com/fran2889/steam-cat/issues/123). A check marked **VERIFIED HERE** was run in
the stated environment. A check marked **PENDING** is a recorded gap, not a claimed pass.

## Runtime, architectures, and unsigned artifacts

The desktop shell pins Electron `45.7.0`, which embeds Node `24.23.0`; this keeps the v1 `Node >= 24`
runtime floor in force inside the packaged utility process. Every installer uses the same staged
payload from `npm run build:desktop`: the root server/client build, migrations, bundled resources
(including the HLTB snapshot), the compiled Electron shell, production dependencies, the
Electron-ABI `better-sqlite3` addon, and the GPL/third-party notices.

All artifacts produced by this pipeline are **unsigned non-release** builds and their filenames
include `unsigned`. macOS Developer ID signing/notarization and Windows Authenticode signing are not
configured and require paid platform certificates; do not present these artifacts as release-ready
OS-signed installers. Update metadata can still be authenticated with the free Ed25519 update
manifest key below.

| Platform | Architectures  | Targets                        | Build host                         |
| -------- | -------------- | ------------------------------ | ---------------------------------- |
| Linux    | `x64`          | `AppImage`, `deb`              | Linux x64                          |
| macOS    | `x64`, `arm64` | `dmg`, `zip` (updater archive) | macOS on the matching architecture |
| Windows  | `x64`          | `nsis`                         | Windows x64                        |

`better-sqlite3` is rebuilt for Electron's ABI for the target architecture during
`scripts/build-desktop.mjs`, so packaging runs per platform/architecture on a matching host.
`scripts/package-desktop.mjs` rejects packaging a platform other than the host platform and rejects
an architecture mismatch. Without a `--platform` flag it packages the host platform and default
targets, preserving the Linux `AppImage` + `deb` + `linux-unpacked` layout used by the packaged-app
smoke test.

```sh
# Linux x64 (default on Linux): AppImage and deb
node scripts/package-desktop.mjs --platform linux --target AppImage,deb --arch x64

# macOS arm64 (run on macOS arm64): DMG and updater zip
node scripts/package-desktop.mjs --platform mac --target dmg,zip --arch arm64

# macOS x64 (run on macOS x64): DMG and updater zip
node scripts/package-desktop.mjs --platform mac --target dmg,zip --arch x64

# Windows x64 (run on Windows x64): NSIS installer
node scripts/package-desktop.mjs --platform win --target nsis --arch x64
```

Local and CI builds always pass `publish: "never"`; they never upload items or contact a release
feed. Every packaged build embeds `resources/app-update.yml` with the generic publish feed and a
fail-closed `resources/update-policy.json`; builds with an update-manifest signing key embed the
Ed25519 public key in both `resources/update-policy.json` and `resources/app-update.yml`, set
`platformVerification: "signed-manifest-sha512"`, and the packager signs the generated `latest*.yml`
metadata after electron-builder finishes. Builds without the key embed `updateManifestSigned: false`
and `platformVerification: "none"` and refuse updates at runtime.

## Update feed and manifest signing

| Variable                                | Required for           | Purpose                                                                                                                                 |
| --------------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `STEAM_CAT_UPDATE_FEED_URL`             | custom feed (optional) | Generic HTTPS feed base URL written into `app-update.yml`; defaults to `https://github.com/fran2889/steam-cat/releases/latest/download` |
| `ELECTRON_BUILDER_UPDATE_SIGN_KEY`      | signed update metadata | Base64-encoded Ed25519 PKCS#8 private key PEM; takes precedence over the file variable                                                  |
| `ELECTRON_BUILDER_UPDATE_SIGN_KEY_FILE` | signed update metadata | Path to the Ed25519 PKCS#8 private key PEM (relative paths resolve from the repository root)                                            |

`STEAM_CAT_UPDATE_FEED_URL` is HTTPS-only with no embedded credentials; packaging rejects plaintext
HTTP or malformed URLs, and the runtime rejects a non-HTTPS or missing `app-update.yml` feed with
`ERR_UPDATER_FEED_URL_INVALID` before making any request. Manifest artifact URLs must be relative or
HTTPS; plaintext HTTP manifest URLs fail signed-manifest shape validation.

**EBUM1 compatibility seam:** the pinned `electron-builder` `26.18.0` / `electron-updater` `6.8.11`
toolchain was checked against the installed packages and predates native `updateManifest` signing.
The packaging script therefore signs each generated `latest*.yml` manifest after electron-builder
exits using the EBUM1 canonicalization/signature format with the same
`ELECTRON_BUILDER_UPDATE_SIGN_KEY(_FILE)` environment variables electron-builder uses for signed
update manifests. The implementation uses Node `node:crypto` Ed25519 signing/verification (no
hand-rolled cryptography) as an explicit compatibility seam; remove it when the pinned toolchain
gains native manifest signing. The packager embeds the derived public key in the app resources and
`app-update.yml`, and verifies its own signature before declaring success. The runtime verifies the
manifest signature before any download and refuses missing/invalid signatures fail-closed
(`ERR_UPDATER_MANIFEST_NOT_SIGNED` / `ERR_UPDATER_MANIFEST_SIGNATURE_INVALID`). Downloaded artifacts
must match a manifest entry by file name, optional size, and SHA-512 digest before the prompt; a
mismatch is refused with `ERR_UPDATER_ARTIFACT_SIGNATURE_UNVERIFIED`. Builds without an update key
remain buildable and are labeled `unsigned` with unsigned non-release metadata that must not be
published.

Generate an Ed25519 key pair once outside the repository (never commit or upload the private key):

```sh
node --input-type=module -e '
  import { generateKeyPairSync } from "node:crypto";
  import { writeFileSync } from "node:fs";
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  writeFileSync("update-private-key.pem", privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  writeFileSync("update-public-key.pem", publicKey.export({ type: "spki", format: "pem" }));
'
export ELECTRON_BUILDER_UPDATE_SIGN_KEY_FILE=/absolute/path/to/update-private-key.pem
# or for CI secret masking:
export ELECTRON_BUILDER_UPDATE_SIGN_KEY="$(base64 -w0 update-private-key.pem)"
```

Release packaging signs metadata automatically when the key is present:

```sh
STEAM_CAT_UPDATE_FEED_URL=https://updates.example.test/steam-cat \
ELECTRON_BUILDER_UPDATE_SIGN_KEY_FILE=/secure/update-private-key.pem \
node scripts/package-desktop.mjs --platform linux --target AppImage,deb --arch x64
```

Use the same key variables when packaging macOS (`dmg,zip`) or Windows (`nsis`) on their matching
hosts. `desktop/build/artifacts/` then contains the platform artifacts, `.blockmap` files where
applicable, and signed `latest*.yml` metadata. To verify or re-sign existing manifests manually:

```sh
node scripts/sign-update-manifest.mjs --verify \
  --public-key-file update-public-key.pem \
  desktop/build/artifacts/latest-linux.yml

ELECTRON_BUILDER_UPDATE_SIGN_KEY_FILE=/secure/update-private-key.pem \
  node scripts/sign-update-manifest.mjs desktop/build/artifacts/latest-linux.yml
```

For macOS the manifest is `latest-mac.yml`; for Windows it is `latest.yml`. Before signing, confirm
each manifest's `sha512`/`size` matches the built artifact (`sha512sum`/`shasum -a 512 -b`, base64
encoded) and that every artifact filename includes `unsigned` (no signed release artifacts are
produced by this pipeline). Never publish a local or CI build as a signed release artifact.

Publishing with the generic provider is a manual upload of the built artifacts, blockmaps, and
signed `latest*.yml` metadata to the directory configured by `STEAM_CAT_UPDATE_FEED_URL` over HTTPS.
Keep the file names unchanged, publish artifacts before metadata, and never serve unsigned or
tampered manifests. Verify from a machine outside the build host that the feed serves only the
expected files and that the configured URL has no credentials.

## Artifact content checks (all platforms)

The electron-builder config is shared across platforms and every target consumes the same staged
payload and resources:

- `LICENSE` is the GPL-3.0-only license text; `GPL-NOTICE.txt` contains the app version, source
  revision, corresponding-source URL, and a statement that builds are unsigned non-release
  artifacts; `THIRD-PARTY-NOTICES.txt` lists Electron, the transitive `electron-updater`
  dependencies bundled into the main process, runtime dependencies, and the HLTB snapshot.
  `LICENSE.electron.txt` and `LICENSES.chromium.html` are copied into the app's resources
  directory.
- The packaged server reads the same root package version (`APP_VERSION`) and database schema
  version (`DB_SCHEMA_VERSION`) as the repository build; `/api/status` and the startup `ready` log
  entry report both. `migrations/` and `resources/` are packaged from the same root build, and the
  Electron-ABI `better-sqlite3` addon is unpacked from `app.asar` into `app.asar.unpacked`.
- macOS and Windows installers install the app payload only; they do not delete or move the v1 data
  directory (`~/Library/Application Support/steam-cat` on macOS, `%LOCALAPPDATA%\steam-cat` on
  Windows, `~/.local/share/steam-cat` on Linux unless `STEAM_CAT_DATA_DIR` or `--data-dir` overrides
  it). The wrapper profile/preferences use `<appData>/steam-cat-desktop`
  (`~/Library/Application Support/steam-cat-desktop` on macOS, `%APPDATA%\steam-cat-desktop` on
  Windows, `$XDG_CONFIG_HOME/steam-cat-desktop` or `~/.config/steam-cat-desktop` on Linux), never the
  v1 data directory. The NSIS config explicitly sets `deleteAppDataOnUninstall: false`.

## Verification status

| Platform | Check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Status        | Evidence / gap                                                                                                                                                                                                |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux    | Config and unit tests for platform/target/arch selection, unsigned artifact naming, update feed/signing config, notice and payload config                                                                                                                                                                                                                                                                                                                                                                        | VERIFIED HERE | `npx vitest run tests/integration/packaging.test.ts` in the ticket worktree                                                                                                                                   |
| Linux    | Update policy/preferences/manifest/controller/provider/verifier unit tests, loopback test-feed integration of the production `ElectronUpdateProvider` (signed manifest fetch/verify, artifact download SHA-512/size refusal, tampered-manifest refusal, no-library-data requests), HTTPS feed rejection, real electron-updater class coverage, and fake-provider Electron E2E (disabled mode, Later/Restart, graceful shutdown order, offline safe failure, unsigned/unverified refusal, preference persistence) | VERIFIED HERE | `npx vitest run tests/unit/desktop-update-*.test.ts tests/integration/desktop-update-provider.test.ts`, `npm run test:desktop:unit`, and desktop Playwright update suite in the ticket worktree on 2026-12-16 |
| Linux    | Desktop E2E onboarding completion offline in the Electron window (Library/status verified) and axe/keyboard/focus accessibility checks in the Electron window (axe legacy mode in Electron)                                                                                                                                                                                                                                                                                                                      | VERIFIED HERE | `npm run test:desktop` (25 tests passed, including `tests/desktop/onboarding-accessibility.spec.ts`) in the ticket worktree on 2026-12-16                                                                     |
| Linux    | Wrapper profile path separation from the v1 data directory on Linux/macOS/Windows and distinct Electron userData in desktop E2E                                                                                                                                                                                                                                                                                                                                                                                  | VERIFIED HERE | `tests/unit/desktop-profile.test.ts` and desktop lifecycle/preference Playwright assertions in the ticket worktree on 2026-12-16                                                                              |
| Linux    | Update manifest release CLI signs and verifies `latest*.yml` with Ed25519 and rejects unsigned/tampered manifests                                                                                                                                                                                                                                                                                                                                                                                                | VERIFIED HERE | `npx vitest run tests/integration/desktop-update-manifests.test.ts` in the ticket worktree                                                                                                                    |
| Linux    | Signed-manifest packaging with a temporary Ed25519 key, custom `STEAM_CAT_UPDATE_FEED_URL`, embedded `updateManifestPublicKey`, signed `latest-linux.yml`, and packaged smoke with cryptographically verified signed manifest (local artifacts still labeled `unsigned` non-release)                                                                                                                                                                                                                             | VERIFIED HERE | 2026-12-16 local Linux x64 package + verify run with temporary key; signed manifest verified via `scripts/sign-update-manifest.mjs --verify` and the packaged smoke verifier                                  |
| Linux    | `npm run test:desktop:package` (unsigned AppImage/deb/linux-unpacked build, packaged smoke, migrations, `/api/status`, notices, version/schema, update disabled/no feed, simulated uninstall data isolation)                                                                                                                                                                                                                                                                                                     | VERIFIED HERE | 2026-12-16 local Linux x64 run under Node 24: passed; version 0.1.0, schema 2, HLTB 41,467 rows, unsigned AppImage/deb names                                                                                  |
| Linux    | Existing CLI package smoke (`npm run test:package`), browser E2E/axe/keyboard (`npm run test:e2e`), and repository checks (`npm run check`, `npm test`)                                                                                                                                                                                                                                                                                                                                                          | VERIFIED HERE | 2026-12-16 local Linux x64 run under Node 24: check passed, 73 test files / 1,021 tests passed, browser E2E 142 tests passed, package smoke passed (re-run after review fixes)                                |
| macOS    | Unsigned DMG + zip build and filename labeling; OS signing/notarization not configured (unsigned non-release only)                                                                                                                                                                                                                                                                                                                                                                                               | PENDING       | Requires a macOS host; not run here                                                                                                                                                                           |
| macOS    | DMG mount/install, zip extraction, fresh + existing v1 data directory launch, version/schema, notices, uninstall data isolation, Gatekeeper user flow for unsigned builds                                                                                                                                                                                                                                                                                                                                        | PENDING       | Requires a macOS host; not run here                                                                                                                                                                           |
| macOS    | Update feed packaging, `latest-mac.yml` manifest signature and SHA-512 verification, Later/Restart install flow and manual feed payload check (unsigned app install depends on Squirrel/Gatekeeper behavior)                                                                                                                                                                                                                                                                                                     | PENDING       | Requires macOS host and a hosted HTTPS feed; not run here                                                                                                                                                     |
| Windows  | Unsigned NSIS build and filename labeling; OS Authenticode signing not configured (unsigned non-release only)                                                                                                                                                                                                                                                                                                                                                                                                    | PENDING       | Requires a Windows host; not run here                                                                                                                                                                         |
| Windows  | NSIS install, launch with fresh + existing v1 data directory, version/schema, notices, uninstall data isolation, SmartScreen warning behavior for unsigned installers                                                                                                                                                                                                                                                                                                                                            | PENDING       | Requires a Windows host; not run here                                                                                                                                                                         |
| Windows  | Update feed packaging, `latest.yml` manifest signature and SHA-512 verification, Later/Restart install flow and manual feed payload check                                                                                                                                                                                                                                                                                                                                                                        | PENDING       | Requires Windows host and a hosted HTTPS feed; not run here                                                                                                                                                   |

## macOS release checks (PENDING — not run here)

Run on a macOS host for each supported architecture (`x64`, `arm64`):

1. Build the unsigned variant and confirm the DMG and zip names include `unsigned`; do not present
   it as a signed release artifact.
2. Extract/install the `.app` and verify the app contains
   `Contents/Resources/{LICENSE,GPL-NOTICE.txt,THIRD-PARTY-NOTICES.txt,LICENSE.electron.txt,LICENSES.chromium.html}`
   and the unpacked `better-sqlite3` addon. Unsigned downloads require the documented macOS
   Gatekeeper _Open Anyway_ flow.
3. Mount the DMG, copy `steam-cat.app` to Applications, launch it offline from Finder, and verify the
   window loads the loopback UI and `/api/status` reports the repository version and schema version.
4. Launch with a fresh data directory and confirm migrations and bundled HLTB data load; launch
   against a copy of an existing v1 data directory and confirm it opens without a schema or config
   rewrite; confirm lock/log files are in the v1 data directory and clean quit releases the lock.
5. Extract the updater zip and repeat the launch/version check.
6. Remove the app (drag to Trash) and confirm the v1 data directory is untouched.
7. Update check: install previous unsigned build N-1, publish N with signed `latest-mac.yml` and
   artifacts to the feed, and verify the manifest signature and prompt after download. Confirm
   `Later` keeps the current app/server running and quit does not install; confirm `Restart now`
   shuts down the server and relaunches into N (or record the Squirrel/Gatekeeper limitation for
   unsigned apps). Confirm an unsigned/tampered manifest is refused
   (`ERR_UPDATER_MANIFEST_NOT_SIGNED` / `ERR_UPDATER_MANIFEST_SIGNATURE_INVALID`) and a
   tampered downloaded archive fails the pre-prompt signed-manifest SHA-512/size verification with
   `ERR_UPDATER_ARTIFACT_SIGNATURE_UNVERIFIED`. Confirm the feed access log shows only generic
   GETs/downloads with no Library/Steam Account/API key data, offline failures log safely, and the
   Preferences toggle persists in `~/Library/Application Support/steam-cat-desktop` without
   changing the steam-cat data directory `config.json`.

## Windows release checks (PENDING — not run here)

Run on a Windows x64 host:

1. Build the unsigned variant and confirm the NSIS installer name includes `unsigned`; do not
   present it as a signed release artifact.
2. Install the NSIS installer, launch from the Start menu, and verify the window loads the loopback
   UI and `/api/status` reports the repository version and schema version. Record the expected
   SmartScreen warning for an unsigned installer.
3. Launch with a fresh data directory and confirm migrations and bundled HLTB data load; launch
   against an existing v1 data directory and confirm it opens without a schema or config rewrite;
   confirm lock/log files are in the v1 data directory and clean exit releases the lock.
4. Confirm `resources/` contains `LICENSE`, `GPL-NOTICE.txt`, `THIRD-PARTY-NOTICES.txt`,
   `LICENSE.electron.txt`, `LICENSES.chromium.html`, and the unpacked `better-sqlite3` addon.
5. Uninstall through Apps & Features and confirm `%LOCALAPPDATA%\steam-cat` and any configured
   `--data-dir`/`STEAM_CAT_DATA_DIR` data remain untouched.
6. Update check: install previous unsigned build N-1, publish N with signed `latest.yml` and
   artifacts to the feed, and verify the manifest signature and prompt after download. Confirm
   `Later` keeps the current app/server running and quit does not install; confirm `Restart now`
   shuts down the server and relaunches into N. Confirm unsigned/tampered manifests are refused
   (`ERR_UPDATER_MANIFEST_NOT_SIGNED` / `ERR_UPDATER_MANIFEST_SIGNATURE_INVALID`) and a tampered
   downloaded installer fails the pre-prompt signed-manifest SHA-512/size verification with
   `ERR_UPDATER_ARTIFACT_SIGNATURE_UNVERIFIED`. Confirm the feed log shows only generic
   GETs/downloads with no Library/Steam Account/API key data, offline failures log safely, and the
   Preferences toggle persists in `%APPDATA%\steam-cat-desktop` without changing the steam-cat data
   directory `config.json`.

## Linux release checks

The Linux automated path is covered by:

- `npm run test:desktop:package` — Linux-only wrapper; builds the unsigned `AppImage` and `deb` from
  `desktop/build/app`, launches the packaged `linux-unpacked` binary against a temporary data
  directory and Steam fixture, and checks migrations, `/api/status`, UI, bundled HLTB snapshot,
  lock/log files, clean SIGTERM shutdown, GPL/third-party notices, version/schema consistency,
  signed-manifest cryptographic verification when configured, and simulated uninstall data
  isolation.
- `npm run test:package` — the unchanged root CLI tarball install smoke test.
- `npm run test:desktop:unit` — real-class `electron-updater` coverage against a loopback feed with
  mocked Electron boundaries.
- `npm run check` and `npm test` — repository checks and unit/integration/contract tests, including
  desktop update policy/preferences/controller/manifest/provider/verifier tests, the loopback
  test-feed integration suite for the production `ElectronUpdateProvider` (signed manifest
  fetch/signature verification, artifact download/SHA-512/size refusal, tampered-manifest refusal,
  HTTPS feed rejection), wrapper profile path-separation tests, and update-manifest CLI
  signing/verification tests.
- `npm run test:desktop` — Playwright Electron E2E including onboarding completion offline in the
  desktop window, axe/keyboard/focus accessibility checks (axe legacy mode in Electron), and the
  fake-provider update suite (disabled mode, no-library-data GET descriptors, Later and Restart
  flows, graceful server shutdown before quit-and-install, offline safe failure, unsigned/tampered
  refusal, and wrapper profile preference persistence without touching `config.json`).
- `npm run test:desktop:package` — the packaged Linux smoke also launches with
  `STEAM_CAT_DESKTOP_TEST_DISABLE_UPDATE=1`, asserts the embedded `update-policy.json` and
  `app-update.yml` feed URL, unsigned local metadata, and that no update check/network happens.

Before a Linux release, confirm the AppImage/deb artifact names still carry `unsigned` (no OS
signing is configured) and never present local/CI builds as signed release installers. For an
update-enabled release, build with `ELECTRON_BUILDER_UPDATE_SIGN_KEY(_FILE)` and the configured
`STEAM_CAT_UPDATE_FEED_URL`, verify `latest-linux.yml` with `scripts/sign-update-manifest.mjs
--verify`, then perform the manual feed/update checks on a Linux installation of the previous
release: signed manifest accepted, unsigned/tampered manifest refused, tampered artifact SHA-512
refused, Later/Restart behavior and graceful server shutdown, safe offline logging, preference
persistence, and feed access logs containing only generic GET/download traffic with no Library/Steam
data.

## Update feed status and remaining gaps

Auto-update runtime behavior, consent, fail-closed Ed25519 manifest and SHA-512 artifact
verification, wrapper-only preferences, and release-feed signing/publishing tooling are implemented
in [#123](https://github.com/fran2889/steam-cat/issues/123). Local Linux verification covers the
update policy/preferences/manifest/controller/provider/verifier tests, the loopback test-feed
integration suite for the production `ElectronUpdateProvider`, real-class `electron-updater` tests,
fake-provider Electron E2E, update-manifest release CLI, and packaged-app smoke with updates
disabled/no network. Actual hosted HTTPS-feed update downloads/installations on Linux, macOS, and
Windows still require real release artifacts and hosted HTTPS feed access on matching platforms. OS
platform signing/notarization (Developer ID, hardened runtime, Gatekeeper notarization, and Windows
Authenticode) is deliberately not configured in this pipeline; all installer artifacts remain
`unsigned` non-release builds. The macOS and Windows manual platform rows above are explicitly
**PENDING** and must be recorded with evidence before presenting a release as verified.
