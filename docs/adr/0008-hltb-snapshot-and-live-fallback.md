# HLTB data: a bundled snapshot with an opt-in live fallback

## Status

Accepted (2026-12-13). Records [#10](https://github.com/fran2889/steam-cat/issues/10). Supersedes the
user-supplied-only decision in the first draft of this ADR and activates the retrieval facts recorded
by [#9](https://github.com/fran2889/steam-cat/issues/9). Specified by the
[v2 HLTB seam](../specs/steam-cat-v2-hltb.md).

## Context

[#9](https://github.com/fran2889/steam-cat/issues/9) recommended a conditional GO for an unofficial live
client and left one gating unknown: `robots.txt`. On 2026-12-13 that file was read from a normal
network. It prohibits automated retrieval without written permission and disallows `/api` for every
client. The Ziff Davis Terms of Use separately prohibit using any retrieval device to extract the
Services and prohibit circumventing a security feature. The site is nonetheless technically
reachable: an honest `steam-cat/<version>` User-Agent completed the token → search → game-page flow,
and the game page confirmed `profile_steam`. A request claiming to be a browser receives Fastly's
JavaScript challenge.

Two other facts shape the decision:

- A dated HLTB snapshot is already available locally (`archive/hltb_dataset.csv`, crawled 2026-03-27)
  with 56,963 rows that carry at least one usable estimate. It has no Steam App ID; it has an HLTB
  ID, a title, a release year, and three estimates. Title-only matching is nearly unambiguous: across
  56,317 normalized titles, only 576 are shared by more than one row, and a closest-year choice
  resolves 533 of them uniquely.
- The snapshot comes from the [Kaggle Video Games Playtime Duration Dataset](https://www.kaggle.com/datasets/b4n4n4p0wer/how-long-to-beat-video-game-playtime-dataset),
  published under the MIT licence. The transform still drops raw names and descriptions before
  bundling.

## Decision

Ship a hybrid, with the bundled snapshot as the default path and the live client as an explicit,
opt-in fallback.

1. **Bundle a transformed snapshot.** Keep only factual estimate data: normalized title key, release
   year, HLTB ID, kind, and the three integer-minute estimates. Drop names, descriptions, genres,
   platforms, poll counts, and source URLs. Seed it into `hltb_dataset` at startup. It is about
   1.8 MB and seeds in roughly 0.3 s.
2. **Match title-first.** The normalized title is the lookup key. A single candidate is accepted by
   title alone. Several candidates are ranked by the closest release year; a tie keeps the best row
   but marks the Match `medium`. A gap of more than three years, or several candidates with no Steam
   year, is left to the live fallback. Dataset matches are `high` when the year is exact and unique,
   otherwise `medium`.
3. **Live lookup is opt-in and explicit.** No startup, Refresh, or scheduled job calls HLTB. The user
   starts a lookup from Settings (or the API). It confirms the Steam App ID from `profile_steam` and
   never stores a title-only guess. A Match is `exact`. It uses an honest User-Agent, serial 2 s
   pacing, `Retry-After`, a circuit breaker on repeated failures, and no browser/TLS impersonation.
4. **No bypass, no mirror, no redistribution.** Do not use a headless browser, TLS fingerprint
   impersonation, a proxy, a third-party HLTB mirror, or a bundled live-response cache. Do not export
   or publish the snapshot. The app links to HLTB pages; it does not proxy them.

The snapshot is MIT-licensed via Kaggle; the live path still conflicts with HLTB's stated terms for
programmatic access, and the owner accepts that residual risk. The mitigations are that the data is
factual and transformed, the live path is explicit and low-rate, the app is a personal local tool,
and the snapshot is replaceable and removable. If Ziff Davis objects or grants terms, replace the
snapshot and the adapter without changing the model.

## Consequences

- The app has useful HLTB coverage offline on first run, without contacting HLTB. A large library
  still needs the live path for misses; that runs for hours at 2 s per request and may be
  rate-limited or blocked.
- The model, API, Rules, and UI do not depend on which path filled a row. `method` records `dataset`
  or `steam_app_id`; `confidence` records `exact`, `high`, or `medium`. There is no manual or bulk
  entry.
- The snapshot is a point-in-time crawl. It will age; a newer source is a data-file replacement, not
  a schema change.
- The repository carries an MIT-licensed data asset. Keep its provenance and removal path documented;
  do not relicense it with the GPL code.
- Automated retrieval remains blocked by HLTB's terms unless permission or an official API appears.
  The research note's protocol and scoring remain the reference for a permitted adapter.
