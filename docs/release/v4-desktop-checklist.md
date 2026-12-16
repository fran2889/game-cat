# v4 desktop release checklist

This note records the build, signing, notarization, and install checks for the v4 Electron desktop
installers described in issues [#117](https://github.com/fran2889/game-cat/issues/117) and
[#122](https://github.com/fran2889/game-cat/issues/122). A check marked **VERIFIED HERE** was run in
the stated environment. A check marked **PENDING** is a recorded gap, not a claimed pass.

## Runtime and supported architectures

The desktop shell pins Electron `45.7.0`, which embeds Node `24.23.0`; this keeps the v1 `Node >= 24`
runtime floor in force inside the packaged utility process. Every installer uses the same staged
payload from `npm run build:desktop`: the root server/client build, migrations, bundled resources
(including the HLTB snapshot), the compiled Electron shell, production dependencies, the
Electron-ABI `better-sqlite3` addon, and the GPL/third-party notices.

| Platform | Architectures  | Targets                        | Build host                         |
| -------- | -------------- | ------------------------------ | ---------------------------------- |
| Linux    | `x64`          | `AppImage`, `deb`              | Linux x64                          |
| macOS    | `x64`, `arm64` | `dmg`, `zip` (updater archive) | macOS on the matching architecture |
| Windows  | `x64`          | `nsis`                         | Windows x64                        |

`better-sqlite3` is rebuilt for Electron's ABI for the target architecture during
`scripts/build-desktop.mjs`, so release packaging runs per platform/architecture on a matching host
(for example one macOS x64 runner and one macOS arm64 runner, and one Windows x64 runner). The single
pipeline is `scripts/package-desktop.mjs`; without a `--platform` flag it packages the host platform
and default targets, preserving the Linux `AppImage` + `deb` + `linux-unpacked` layout used by the
packaged-app smoke test.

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

Packaging a platform other than the host platform is rejected before any build work starts. Local
and CI builds always pass `publish: "never"`; they never upload items or contact a release feed.

## Signing and notarization environment

Signing credentials are supplied only through release environment secrets. No certificate, private
key, notarization password, token, or personal signing path is committed to the repository.

### macOS

| Variable                      | Required for                     | Purpose                                                      |
| ----------------------------- | -------------------------------- | ------------------------------------------------------------ |
| `CSC_LINK`                    | signed build                     | Developer ID Application certificate (`.p12` path or base64) |
| `CSC_KEY_PASSWORD`            | signed build                     | Password for the `.p12`                                      |
| `APPLE_ID`                    | Apple ID notarization            | Apple account email                                          |
| `APPLE_APP_SPECIFIC_PASSWORD` | Apple ID notarization            | App-specific password                                        |
| `APPLE_TEAM_ID`               | Apple ID notarization            | Team identifier                                              |
| `APPLE_API_KEY`               | API-key notarization             | Path to the App Store Connect API key (`.p8`)                |
| `APPLE_API_KEY_ID`            | API-key notarization             | API key identifier                                           |
| `APPLE_API_ISSUER`            | API-key notarization             | API issuer identifier                                        |
| `APPLE_KEYCHAIN_PROFILE`      | Keychain notarization            | `notarytool` keychain profile name                           |
| `APPLE_KEYCHAIN`              | Keychain notarization (optional) | Keychain path for the profile                                |

Use either the Apple ID trio, the API-key trio, or a keychain profile. When all signing and
notarization credentials are present, the config enables Developer ID signing (`identity` restricted
to `Developer ID Application`), hardened runtime, the entitlements plists in `desktop/resources/`,
notarization (`mac.notarize: true`), and `forceCodeSigning: true`. Signed artifact names are
`game-cat-<version>-mac-<arch>.dmg` and `game-cat-<version>-mac-<arch>.zip` (no `unsigned` label).

When no macOS credentials are present, the config explicitly disables signing and notarization
(`identity: null`, `hardenedRuntime: false`, `notarize: false`) and labels the artifacts
`game-cat-<version>-mac-<arch>-unsigned.dmg` / `-unsigned.zip`. Incomplete macOS credential sets
(for example `CSC_LINK` without notarization credentials, or one Apple ID variable without the
others) are rejected by `validateSigningForPlatform` when packaging macOS instead of silently
producing a mislabeled build.

### Windows

| Variable                        | Required for               | Purpose                                                                                |
| ------------------------------- | -------------------------- | -------------------------------------------------------------------------------------- |
| `WIN_CSC_LINK`                  | signed build               | Authenticode code-signing certificate (`.pfx` path or base64)                          |
| `WIN_CSC_KEY_PASSWORD`          | signed build               | Password for the `.pfx`                                                                |
| `CSC_LINK` / `CSC_KEY_PASSWORD` | fallback                   | Fallback certificate/password when `WIN_CSC_*` is unset                                |
| `WIN_PUBLISHER_NAME`            | signed build (recommended) | Certificate publisher name used for update signature verification and `app-update.yml` |

When Windows signing credentials are present, the config enables Authenticode signing
(`signExecutable`), `forceCodeSigning: true`, and `verifyUpdateCodeSignature: true`; when
`WIN_PUBLISHER_NAME` is set it is passed to `win.signtoolOptions.publisherName`. Signed artifacts are
`game-cat-<version>-win-<arch>.exe`. Without credentials the config explicitly disables signing and
update signature verification (`signExecutable: false`, `verifyUpdateCodeSignature: false`) and
labels the installer `game-cat-<version>-win-<arch>-unsigned.exe`. A Windows signing password without
either certificate link is rejected as incomplete configuration. Electron-builder 26 moved the
publisher-name option under `win.signtoolOptions`; setting `WIN_PUBLISHER_NAME` is the supported way
to make the signed updater publisher explicit.

### Linux

Linux artifacts remain unsigned in this milestone and keep the
`game-cat-<version>-linux-<arch>-unsigned.<ext>` naming for both `AppImage` and `deb`.

## Artifact content checks (all platforms)

The electron-builder config is shared across platforms and every target consumes the same staged
payload and resources:

- `LICENSE` is the GPL-3.0-only license text; `GPL-NOTICE.txt` contains the app version, source
  revision, corresponding-source URL, and a statement that builds without signing credentials are
  unsigned non-release artifacts; `THIRD-PARTY-NOTICES.txt` lists Electron and runtime dependencies
  and the HLTB snapshot. `LICENSE.electron.txt` and `LICENSES.chromium.html` are copied into the
  app's resources directory.
- The packaged server reads the same root package version (`APP_VERSION`) and database schema
  version (`DB_SCHEMA_VERSION`) as the repository build; `/api/status` and the startup `ready` log
  entry report both. `migrations/` and `resources/` are packaged from the same root build, and the
  Electron-ABI `better-sqlite3` addon is unpacked from `app.asar` into `app.asar.unpacked`.
- macOS and Windows installers install the app payload only; they do not delete or move the v1 data
  directory (`~/Library/Application Support/game-cat` on macOS, `%LOCALAPPDATA%\game-cat` on
  Windows, `~/.local/share/game-cat` on Linux unless `GAME_CAT_DATA_DIR` or `--data-dir` overrides
  it). The NSIS config explicitly sets `deleteAppDataOnUninstall: false`.

## Verification status

| Platform | Check                                                                                                                                                                     | Status        | Evidence / gap                                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Linux    | Config and unit tests for signed/unsigned naming branches, CLI selection, notice and payload config                                                                       | VERIFIED HERE | `npx vitest run tests/integration/packaging.test.ts` in the ticket worktree                                                  |
| Linux    | `npm run test:desktop:package` (unsigned AppImage/deb/linux-unpacked build, packaged smoke, migrations, `/api/status`, notices, version/schema, uninstall data isolation) | VERIFIED HERE | 2026-12-16 local Linux x64 run under Node 24: passed; version 0.1.0, schema 2, HLTB 41,467 rows, unsigned AppImage/deb names |
| Linux    | Existing CLI package smoke (`npm run test:package`) and CI checks (`npm run check`, `npm test`)                                                                           | VERIFIED HERE | 2026-12-16 local Linux x64 run under Node 24: check passed, 63 test files / 953 tests passed, package smoke passed           |
| macOS    | Unsigned DMG + zip build and filename labeling                                                                                                                            | PENDING       | Requires a macOS host; not run here                                                                                          |
| macOS    | Developer ID signing, hardened runtime, entitlements, notarization, Gatekeeper launch                                                                                     | PENDING       | Requires macOS host, Developer ID certificate, and notarization credentials; not run here                                    |
| macOS    | DMG mount/install, zip extraction, fresh + existing v1 data directory launch, version/schema, notices, uninstall data isolation                                           | PENDING       | Requires a macOS host; not run here                                                                                          |
| Windows  | Unsigned NSIS build and filename labeling                                                                                                                                 | PENDING       | Requires a Windows host; not run here                                                                                        |
| Windows  | Authenticode signature and publisher verification (`Get-AuthenticodeSignature`, `signtool verify`)                                                                        | PENDING       | Requires Windows host and signing certificate; not run here                                                                  |
| Windows  | NSIS install, launch with fresh + existing v1 data directory, version/schema, notices, uninstall data isolation                                                           | PENDING       | Requires a Windows host; not run here                                                                                        |

## macOS release checks (PENDING — not run here)

Run on a macOS host with the signing/notarization environment above for each supported architecture
(`x64`, `arm64`):

1. Build the unsigned variant first (no signing env) and confirm the DMG and zip names include
   `unsigned`; do not publish it.
2. Build the signed variant and confirm the DMG and updater zip names omit `unsigned`, and that
   `latest-mac.yml` (if produced) points at the signed artifacts.
3. Extract/install the `.app` and verify the Developer ID signature, hardened runtime, and
   notarization: `codesign --verify --deep --strict --verbose=2 game-cat.app`, confirm the
   `runtime` flag in `codesign -dv --verbose=4 game-cat.app`, and check Gatekeeper acceptance with
   `spctl --assess --type execute --verbose=4 game-cat.app` (or launch from Finder after copying to
   Applications). Confirm the app contains `Contents/Resources/{LICENSE,GPL-NOTICE.txt,THIRD-PARTY-NOTICES.txt,LICENSE.electron.txt,LICENSES.chromium.html}`
   and the unpacked `better-sqlite3` addon.
4. Mount the DMG, drag `game-cat.app` to Applications, launch it offline from Finder, and verify the
   window loads the loopback UI and `/api/status` reports the repository version and schema version.
5. Launch with a fresh data directory and confirm migrations and bundled HLTB data load; launch
   against a copy of an existing v1 data directory and confirm it opens without a schema or config
   rewrite; confirm lock/log files are in the v1 data directory and clean quit releases the lock.
6. Extract the updater zip and repeat the launch/version check.
7. Remove the app (drag to Trash) and confirm the v1 data directory is untouched.
8. Confirm the release artifact is not labeled `unsigned` and record the notarization/Gatekeeper
   evidence in this checklist.

## Windows release checks (PENDING — not run here)

Run on a Windows x64 host with the signing environment above:

1. Build the unsigned variant first (no signing env) and confirm the NSIS installer name includes
   `unsigned`; do not publish it.
2. Build the signed variant and confirm the installer name omits `unsigned`; run
   `Get-AuthenticodeSignature game-cat-<version>-win-x64.exe` (or `signtool verify /pa /all`) and
   confirm `Status` is `Valid` with the expected publisher certificate/subject matching
   `WIN_PUBLISHER_NAME`. Confirm `app-update.yml` (when generated for the update ticket) records the
   expected publisher.
3. Install the NSIS installer, launch from the Start menu, and verify the window loads the loopback
   UI and `/api/status` reports the repository version and schema version.
4. Launch with a fresh data directory and confirm migrations and bundled HLTB data load; launch
   against an existing v1 data directory and confirm it opens without a schema or config rewrite;
   confirm lock/log files are in the v1 data directory and clean exit releases the lock.
5. Confirm `resources/` contains `LICENSE`, `GPL-NOTICE.txt`, `THIRD-PARTY-NOTICES.txt`,
   `LICENSE.electron.txt`, `LICENSES.chromium.html`, and the unpacked `better-sqlite3` addon.
6. Uninstall through Apps & Features and confirm `%LOCALAPPDATA%\game-cat` and any configured
   `--data-dir`/`GAME_CAT_DATA_DIR` data remain untouched.
7. Confirm the release artifact is not labeled `unsigned` and record the signature/install evidence
   in this checklist.

## Linux release checks

The Linux automated path is covered by:

- `npm run test:desktop:package` — builds the unsigned `AppImage` and `deb` from `desktop/build/app`
  and launches the packaged `linux-unpacked` binary against a temporary data directory and Steam
  fixture, checking migrations, `/api/status`, UI, bundled HLTB snapshot, lock/log files, clean
  SIGTERM shutdown, GPL/third-party notices, version/schema consistency, and uninstall data
  isolation.
- `npm run test:package` — the unchanged root CLI tarball install smoke test.
- `npm run check` and `npm test` — repository checks and unit/integration/contract tests.

Before a Linux release, also confirm the AppImage/deb artifact names still carry `unsigned` until
Linux signing is added, and never present local/CI builds as release-ready installers.

## Update-feed follow-up

Auto-update runtime behavior, update consent, and release-feed publishing are implemented in
[#123](https://github.com/fran2889/game-cat/issues/123). This checklist leaves the update feed
placeholders here: signed macOS/Windows release smoke tests must additionally verify the configured
update feed URL, signed update metadata, and the refusal of unsigned/unverified update artifacts
once #123 lands. The electron-builder config keeps signing/publisher hooks and `publish: "never"`
separate so #123 can add the generic feed/publish configuration without changing signing branches.
