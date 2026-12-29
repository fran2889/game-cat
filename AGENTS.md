# steam-cat

TypeScript end to end: a Fastify server and a React/Vite client in one Node process. Node 24.x.

- v1 contract: [docs/specs/steam-cat-v1.md](docs/specs/steam-cat-v1.md) is the single authoritative
  v1 specification. It was merged via [#8](https://github.com/fran2889/steam-cat/issues/8) and retired
  the earlier data model and API, rule grammar, and run contract drafts.
- Layout: `src/server` (config, startup, HTTP), `src/client` (React shell and views),
  `src/shared` (wire types), `desktop` (Electron shell with its own package/lockfile,
  `desktop/electron-builder.config.cjs`, `desktop/build-config.cjs` platform/target/update config,
  update policy/preferences/controller/manifest/provider modules under `desktop/src`,
  `desktop/resources` notices, `desktop/build/app` stage, and ignored
  `desktop/build/artifacts` packaged output), `tests` (Vitest, browser Playwright, and
  `tests/desktop` Electron Playwright), `scripts` (dev/build/package/perf/desktop build, packaging,
  update-manifest signing, and packaged-smoke checks).
- Commands: `npm run dev`, `npm test`, `npm run check`, `npm run build`, `npm start`,
  `npm run test:e2e`, `npm run test:package`, `npm run test:perf`. Desktop:
  `npm --prefix desktop ci`, `npm run build:desktop`, `npm run package:desktop`,
  `npm run typecheck:desktop`, `npm run test:desktop`, `npm run test:desktop:package`, and
  `node scripts/package-desktop.mjs --platform linux|mac|win --target ... --arch x64|arm64`. Use
  `STEAM_CAT_DATA_DIR` to keep development data out of the OS data directory. Root `package.json`
  dependencies/devDependencies stay free of Electron and desktop tooling; desktop release/update
  details and test seams live in [desktop/README.md](desktop/README.md) and
  [docs/release/v4-desktop-checklist.md](docs/release/v4-desktop-checklist.md).
- Contract fixtures: response shapes live once in `src/shared/http-schemas.ts`. The contract suite
  validates `tests/contract/golden.json`, captured from the live HTTP boundary with
  `npm run contract:golden`; recapture deliberately when a response changes, never to make a
  failing schema agree with itself.
- Performance: `npm run test:perf` enforces the §10.5 budgets against fixed 20,000-Game and
  1,300-Game fixtures; see [docs/perf.md](docs/perf.md). It runs in the nightly/manual `nightly`
  workflow (with external documentation link checks), not on every pull request.
- Packaging: `bin`, `files`, and `prepare` are the supported Git-install path. `npm run test:package`
  packs, installs the tarball into a temporary prefix, and starts the installed binary.
- Lifecycle: `createServer()` is the library seam; `startServer()` adds SIGINT/SIGTERM/SIGHUP
  handling. `close()` stops accepting, aborts upstream work, marks an active run `INTERRUPTED`,
  closes SQLite, releases the lock, and only then resolves. Logs are JSONL in the data directory and
  human-readable on a TTY; the key and `AccountName` are never logged.
- Secret storage goes through `SecretStore`; v1 uses `config.json`, and a wrapper can inject another
  store without changing Refresh or the API.
- Pull request titles: use Conventional Commits titles; the `Semantic Pull Request` workflow
  requires a lowercase subject with no trailing period (except an ellipsis). Add
  `semantic-pull-request` to the branch ruleset's required checks.
- Releases: release-please runs on pushes to `main` and opens a release pull request from
  Conventional Commits; merging it creates the SemVer tag, GitHub release, and `CHANGELOG.md`. It
  authenticates with the `RELEASE_APP_ID` and `RELEASE_APP_PRIVATE_KEY` GitHub App secrets, which
  need contents, issues, and pull-requests write access. Steam-cat does not upload release assets;
  desktop artifacts remain unsigned non-release builds.
- Checks: `npm ci && npm run check && npm test`; `npm run check` includes `npm run lint` (ESLint:
  no focused or skipped tests, and no real key, `AccountName`, or raw Steam user path). CI splits
  type-check, lint-and-audit (including actionlint, zizmor, and `npm run audit`), offline doc links,
  build, unit/integration/contract tests, E2E, package, and desktop jobs and aggregates them in
  `merge-gate`. It builds and tests on Node 24.x, runs E2E with Chromium, runs the package and
  desktop smoke tests, and keeps performance and external doc links in the nightly/manual `nightly`
  workflow.
- Release evidence: [docs/release/v1-checklist.md](docs/release/v1-checklist.md) records the Linux
  results and the macOS/Windows and real-Steam gaps. [docs/release/v4-desktop-checklist.md](docs/release/v4-desktop-checklist.md)
  is canonical for desktop build/install checks, update feed/manifest signing/publishing/manual
  verification steps, and pending macOS/Windows gaps; desktop artifacts are unsigned non-release
  builds labeled `unsigned` and are not release deliverables (OS code signing/notarization is not
  configured). Desktop layout, runtime update and profile behavior, and test-only seams are
  canonical in [desktop/README.md](desktop/README.md).
- ADRs: [docs/adr/](docs/adr/).
- Vocabulary: [GLOSSARY.md](GLOSSARY.md) is canonical.
- Research notes: `git show research/<slug>:docs/research/<slug>.md`; stable summaries in issues #2, #5, and #14.
- Tracker: GitHub issues. #1 is the map, #8 the merged v1 contract.
