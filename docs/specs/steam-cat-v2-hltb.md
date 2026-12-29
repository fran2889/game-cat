# steam-cat v2: HLTB snapshot and opt-in live lookup

Status: build-ready v2 seam, records [#10](https://github.com/fran2889/steam-cat/issues/10). The
default path is a bundled factual snapshot; the live How Long To Beat client is an explicit, opt-in
fallback. It adds to the frozen [v1 contract](steam-cat-v1.md) without changing any v1 table, column,
constraint, index, or view. `v_games_hltb` is a new read view; the only response change is the
additive `hltb` member.

## Inputs

| Input                       | Link                                                                                                                                                                   |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| v1 contract                 | [steam-cat-v1.md](steam-cat-v1.md)                                                                                                                                     |
| HLTB source research        | [#9](https://github.com/fran2889/steam-cat/issues/9) and [research note](https://github.com/fran2889/steam-cat/blob/research/hltb-source/docs/research/hltb-source.md) |
| Parent map                  | [#1](https://github.com/fran2889/steam-cat/issues/1)                                                                                                                   |
| Retrieval decision          | [ADR 0008](../adr/0008-hltb-snapshot-and-live-fallback.md)                                                                                                             |
| robots.txt and Terms of Use | [robots.txt](https://howlongtobeat.com/robots.txt) and [Ziff Davis Terms of Use](https://www.ziffdavis.com/terms-of-use)                                               |
| Vocabulary                  | [GLOSSARY.md](../../GLOSSARY.md)                                                                                                                                       |

The research note is the protocol record. It lives on a throwaway `research/hltb-source` branch; the
stable summary is the pinned comment on [#9](https://github.com/fran2889/steam-cat/issues/9). This
document does not repeat its endpoint discovery, token handling, or scoring formula; it records the
retrieval verdict and specifies the seam that consumes the data.

## Contents

- [1. Scope and decisions](#1-scope-and-decisions)
- [2. Retrieval determination](#2-retrieval-determination)
- [3. Domain model](#3-domain-model)
- [4. SQLite schema](#4-sqlite-schema)
- [5. HTTP API](#5-http-api)
- [6. Rule grammar](#6-rule-grammar)
- [7. UI](#7-ui)
- [8. Snapshot, live lookup, and lifecycle](#8-snapshot-live-lookup-and-lifecycle)
- [9. Acceptance criteria](#9-acceptance-criteria)
- [10. Test plan](#10-test-plan)
- [11. Open risks](#11-open-risks)

## 1. Scope and decisions

### 1.1 What v2 adds

1. Three HLTB Time estimates per Game: Main Story, Main + Extras, and Completionist.
2. An HLTB Match with a confidence band and an optional HLTB page reference.
3. A bundled, transformed snapshot of HLTB estimates, matched title-first with a closest-year
   tie-break. It is seeded into `hltb_dataset` and fills Games that have no row.
4. An opt-in live lookup for Games the snapshot misses. It confirms the Steam App ID from
   `profile_steam`; it never stores a title-only guess. Nothing calls HLTB automatically.
5. A read-only detail section and a global clear action.
6. Five Rule Fields: `hltbMain`, `hltbMainExtras`, `hltbCompletionist`, `hltbConfidence`, and
   `hasHltb`.
7. A sortable HLTB column, a detail section, and a Settings card with snapshot coverage, snapshot
   match, live lookup, and clear actions. No change to Library cards, Refresh, `/errors`, or
   onboarding.

### 1.2 Non-goals

- An automatic, startup, scheduled, or Refresh-triggered HLTB lookup. The live path is an explicit
  user action.
- Calling HLTB from the browser client, a headless browser, a TLS-fingerprint imitation, a proxy, or
  any attempt to pass the Fastly challenge.
- A third-party HLTB mirror, API reseller, or a cached copy of live responses.
- Shipping raw HLTB names, descriptions, genres, platforms, or poll counts; exporting the snapshot;
  or redistributing HLTB data.
- Per-platform times, sample counts, "All Styles", user ratings, or HLTB user accounts.
- A new Rule operator. HLTB Time uses the v1 operators.
- A new `source_state` row, Refresh scope, Refresh mode, or `/errors` row.
- Manual pin/unpin, nested Smart Collections, or any v1-adjacent change.

### 1.3 Decisions this document makes

| Topic         | Decision                                                                                                                                                                                                                |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Retrieval     | The snapshot is the default; live retrieval is opt-in. No automatic HLTB request is made. See [§2](#2-retrieval-determination).                                                                                         |
| Snapshot      | Bundle only factual data: a normalized title key, release year, HLTB ID, kind, and three integer-minute estimates. Keep only rows with an exact PC, Mac, Linux, or PC VR platform. Do not bundle names or descriptions. |
| Matching      | Title-first. A single title match is accepted; several matches use the closest Steam release year. A gap over three years, or several matches with no Steam year, is left to the live lookup.                           |
| Storage       | New `hltb_times`, `hltb_dataset`, `hltb_dataset_meta`, `hltb_lookup_runs`, and `hltb_source_state` tables in migration 0002, plus the `v_games_hltb` read view. No v1 table or view changes.                            |
| Units         | Integer minutes, like every other duration. The API never returns float hours. The UI accepts decimal hours and converts once.                                                                                          |
| Missing value | `null`, never `0`. A time of `0` is invalid. The three estimates are independent; a Game may have one, two, or three.                                                                                                   |
| Confidence    | A closed band: `exact`, `high`, `medium`. Missing means no HLTB data. `low` is never stored.                                                                                                                            |
| Entry paths   | A live App ID match is `exact`; a snapshot match is `high` for an exact unique year and `medium` otherwise. There is no manual or bulk entry.                                                                           |
| Rules         | Three integer Fields with `lt`/`lte`/`gt`/`gte`, one closed-enum Field and one boolean Field with `is`. No new operator. Null never matches a positive comparison and may match a `NOT` Rule, exactly as in v1.         |
| API surface   | Additive: `hltb` on `GameSummary`/`GameDetail` and `Status`, one sort key, two filters, and four endpoints.                                                                                                             |
| Refresh       | No HLTB Refresh scope or mode. A finished Refresh runs the snapshot matcher, which only fills missing rows.                                                                                                             |
| Attribution   | Every display names How Long To Beat and links the HLTB page when an ID is known. The Settings card states the snapshot's provenance and the live lookup's terms risk.                                                  |

## 2. Retrieval determination

The prerequisite for this seam was whether HLTB data can be retrieved. It was checked on 2026-12-13
from a normal network. The [research note](https://github.com/fran2889/steam-cat/blob/research/hltb-source/docs/research/hltb-source.md)
left one gating unknown: `robots.txt` could not be read from its sandbox. That unknown is resolved
below.

### 2.1 Observed behavior

Every route first answered a 3,038-byte Fastly `Client Challenge` page with HTTP `200` when the
request claimed to be a browser:

| Request                         | User-Agent                                  | Result                                                                  |
| ------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------- |
| `GET /`                         | Chrome 131 desktop                          | `200 text/html`, `Client Challenge`, `_fs_ch_st_…` cookie, `Max-Age=10` |
| `GET /robots.txt`               | Chrome 131 desktop                          | same challenge page                                                     |
| `GET /game/10270`               | Chrome 131 desktop                          | same challenge page                                                     |
| `POST /api/search/site`         | Chrome 131 desktop                          | same challenge page                                                     |
| `GET /api/search/site/init?t=…` | `steam-cat/0.1.0 (local Steam library app)` | `200 application/json`, `{"token":"…"}`                                 |
| `GET /`                         | `steam-cat/0.1.0 (local Steam library app)` | `200 text/html`, 43,887-byte Next.js page                               |
| `GET /robots.txt`               | `steam-cat/0.1.0 (local Steam library app)` | `200 text/plain`, 5,211 bytes                                           |
| `GET /game/10270`               | `steam-cat/0.1.0 (local Steam library app)` | `200 text/html`, 37,879 bytes, `__NEXT_DATA__` present                  |

The challenge is triggered by a request that claims to be a browser and fails the JavaScript check.
An honest User-Agent is served normally. This matches client reports from 2026-12-09 onward
([`dpashutskii/howlongtobeat#5`](https://github.com/dpashutskii/howlongtobeat/pull/5),
[`ScrappyCocco/HowLongToBeat-PythonAPI#62`](https://github.com/ScrappyCocco/HowLongToBeat-PythonAPI/issues/62),
[`zdiemer/gamedex#33`](https://github.com/zdiemer/gamedex/pull/33)).

Technical reachability is therefore not the blocker. Authorization is.

An end-to-end check on the same day ran the documented flow with the honest User-Agent and no
browser automation: `GET /api/search/site/init` returned a token, `POST /api/search/site` for
`["portal", "2"]` returned two rows, and `GET /game/7231` returned `profile_steam: 620` with
`comp_main: 30957`, `comp_plus: 49562`, and `comp_100: 82704` (8.6 h, 13.8 h, and 23.0 h). The init
response had no `hpKey`/`hpVal`. The protocol works; the decision below rests on the prohibition, not
on a technical failure.

### 2.2 robots.txt

The readable file begins:

```text
# Ziff Davis content is made available for your non-commercial use subject to our
# Terms of Use here: https://www.ziffdavis.com/terms-of-use
# Use of any robot, crawler, or other tool to scrape, harvest, extract, or retrieve any content on
# this website using automated means is prohibited without written permission from Ziff Davis.
...
# Contact licensing@ziffdavis.com for assistance.

User-agent: *
Disallow: /admin
Disallow: /api
```

`/api` is disallowed for every client. The search endpoint and the token endpoint both live under
`/api`. The prose prohibition is broader than the path rules and covers automated retrieval of any
content, including game pages.

### 2.3 Terms of Use

The Ziff Davis Terms of Use (effective September 2026) say, under the restrictions on use:

> Except as expressly permitted, you may not … (ii) use any robot, spider, site search and/or retrieval
> application, or other device to crawl, scrape, database scrape, screen scrape, harvest, gather,
> extract, retrieve or index any portion of the Services …

and:

> You also agree not to circumvent, disable or otherwise interfere with any security related features
> of the Services or the Content …

### 2.4 Verdict

**Automated retrieval is prohibited without written permission.** The research note's conditional GO
flipped on its own condition: `robots.txt` disallows the API, and the Terms of Use prohibit automated
extraction and circumvention. The fact that an honest User-Agent is served does not grant permission.

The owner chose a hybrid despite that position:

- **Default:** the bundled snapshot. It is factual, transformed, and requires no HLTB request.
- **Fallback:** an explicit, opt-in live lookup that accepts the Terms-of-Use conflict for a personal
  local tool. It is disabled until the user confirms the warning in Settings or calls the API
  directly. It confirms the Steam App ID and never stores a title-only guess.

These remain rejected, not deferred:

- A headless browser, TLS or HTTP/2 fingerprint impersonation, a proxy, or any other attempt to pass
  the Fastly challenge.
- A third-party HLTB mirror, API reseller, or a cached copy of live responses.
- Bundling raw HLTB names, descriptions, genres, platforms, or poll counts; exporting the snapshot;
  or redistributing HLTB data.
- An automatic, startup, scheduled, or Refresh-triggered lookup.

The only fully authorized path back to live data is an official API, a licensed feed, or written
permission from Ziff Davis. `licensing@ziffdavis.com` is the documented contact. The bundled snapshot
comes from the MIT-licensed [Kaggle dataset](https://www.kaggle.com/datasets/b4n4n4p0wer/how-long-to-beat-video-game-playtime-dataset);
[ADR 0008](../adr/0008-hltb-snapshot-and-live-fallback.md) and
[docs/third-party/hltb-dataset.md](../third-party/hltb-dataset.md) record the provenance and removal
path.

### 2.5 What remains

The model, storage, API, Rules, and UI do not depend on which path filled a row:

- The snapshot seeds `hltb_dataset` and fills missing rows with `method = 'dataset'`.
- The live lookup fills a missing row with `method = 'steam_app_id'` after `profile_steam` confirms the
  App ID.
  The user cannot enter or import times; the snapshot and the live lookup are the only writers. The
  seam is the table, the confidence band, and the four Fields. A future licensed source is another
  writer, not a model change.

A plain link to an HLTB game page is allowed: the user clicks it, the browser navigates, and steam-cat
makes no request.

## 3. Domain model

### 3.1 HLTB Time is a local annotation

**HLTB Time** is a How Long To Beat completion estimate for a Game. It is not Metadata: v1 defines
Metadata as data fetched from an external source and cached locally, and the snapshot is packaged
with the app rather than fetched. HLTB Time is stored with the other steam-cat state and included in
the same SQLite backups. It is never counted in `Status.metadata` and never appears in `/errors`.

Two writers fill it: the bundled snapshot and the explicit live lookup. A row records which one in
`method`. There is no manual or bulk entry; the user can clear all HLTB data from Settings.

An **HLTB Match** is the link between a Game and one HLTB record. It is described by a confidence band
and, when known, an HLTB game ID. A Game has at most one HLTB Match. A Game with no Match has no HLTB
Time.

### 3.2 The three estimates and null semantics

| Estimate      | Meaning                          | Column                  | API field              | Rule Field          |
| ------------- | -------------------------------- | ----------------------- | ---------------------- | ------------------- |
| Main Story    | HLTB's main-story estimate       | `main_story_minutes`    | `mainStoryMinutes`     | `hltbMain`          |
| Main + Extras | HLTB's main-plus-extras estimate | `main_extras_minutes`   | `mainExtrasMinutes`    | `hltbMainExtras`    |
| Completionist | HLTB's completionist estimate    | `completionist_minutes` | `completionistMinutes` | `hltbCompletionist` |

- Each value is integer minutes in `1..100_000`. `0` is never stored; it is not a valid time.
- Each value is independently nullable. A Game may have one, two, or three estimates. At least one
  must be present; a row with no estimates is not stored.
- When both of an adjacent pair are present, `mainStoryMinutes <= mainExtrasMinutes` and
  `mainExtrasMinutes <= completionistMinutes`; the same holds for Main Story and Completionist. A
  triple that violates this is rejected rather than stored.
- No row means no HLTB Time. The three time Fields and `hltbConfidence` are missing, `hasHltb` is
  `false`, a positive comparison is false, and a `NOT` Rule may match, exactly like every other
  nullable v1 Field.
- `null` is not `0`, and it is not "not played". The UI renders `—`.

### 3.3 The HLTB Match and confidence

`confidence` is a closed band. It is absent from the API when there is no Match: the `hltb` object
itself is `null`.

| Band     | Meaning                                                                                                     | Produced in v2 by |
| -------- | ----------------------------------------------------------------------------------------------------------- | ----------------- |
| `exact`  | The link is confirmed: `profile_steam` confirmed the Steam App ID.                                          | Live lookup       |
| `high`   | The snapshot's title matched and its release year was exact and unique.                                     | Snapshot match    |
| `medium` | The values came from a snapshot match with a near or tied year, or a single title with no exact Steam year. | Snapshot match    |

- `low` is never stored. A snapshot candidate more than three years away is not written.
- A live lookup produces `exact` and method `steam_app_id`. It does not store a title-only guess.
- There is no manual or bulk entry. The only writer besides the live lookup is the snapshot matcher.
- `method` is internal storage provenance (`dataset`, `steam_app_id`). It is not exposed; the
  confidence band is the public concept.
- A Match may carry an `hltbId` (HLTB's numeric game ID). It is optional. The server derives
  `hltbUrl` as `https://howlongtobeat.com/game/<hltbId>`; clients never construct the URL.

### 3.4 Snapshot matching

The snapshot is title-first because it has no Steam App ID and regional release years differ. It is
also **pre-filtered at build time**: a row whose HLTB platform list has no exact `PC`, `Mac`, `Linux`,
or `PC VR` entry is not shipped. Steam is PC/Mac/Linux, so console-, mobile-, browser-, and
platform-empty rows can only create false title matches. The filter is exact-token based; `Amstrad
CPC`, `NEC PC-98`, and `Windows Phone` do not count as `PC`.

1. Normalize the Game name and the snapshot title with the HLTB match key: NFKD, strip marks,
   lowercase, `&` to `and`, punctuation to space, multi-letter Roman numerals to Arabic, and drop a
   leading article. The key is only for matching; it is not `games.name_key` or a Rule value.
2. Look up every snapshot row with that key.
3. One candidate: accept it. It is `high` when the Game's release year is known and exact, otherwise
   `medium`.
4. Several candidates: rank by the absolute difference from the Game's storefront release year, then
   prefer `kind = 'game'`, then more estimates, then the smaller HLTB ID. The closest row wins. A
   unique exact-year winner is `high`; a near year, a tied distance, or a DNF tie-break is `medium`.
5. Reject a closest candidate more than three years away. Several candidates with no Steam release
   year cannot be anchored; leave them to the live lookup.
6. A row without any estimate is never a candidate.

The matcher fills only Games with no `hltb_times` row. It never overwrites a live match or a previous
snapshot match. A later Refresh or an explicit `POST /api/hltb/match` can fill new Games. There is no
per-Game correction: the only reset is the global clear.

### 3.5 Orphan retention

`hltb_times.app_id` deliberately has no foreign key to `games`. HLTB Time survives a
Library change that deletes the Game row, and reattaches automatically if the Game returns in a later
Refresh. An orphan row is invisible: it is excluded from the Library join, from `Status.hltb`, and
from every list. A `DELETE /api/hltb` clears orphans too. There is no other automatic pruning.

### 3.6 What is not modelled

- "All Styles" and any average across styles.
- Per-platform times, submission counts, or sample sizes.
- HLTB user ratings, review text, covers, or descriptions.
- HLTB users, accounts, or playthrough logs.
- An HLTB Time for a Game that is not in the Library: rows are keyed by App ID, and an App ID is only
  meaningful alongside its Game. An orphan row exists only to survive churn, not as a second roster.

## 4. SQLite schema

### 4.1 Migration 0002

```sql
-- HLTB Time. Deliberately not a foreign key: the row survives Library churn
-- and reattaches when the Game returns. It is not Metadata and has no source state.
CREATE TABLE hltb_times (
    app_id                INTEGER PRIMARY KEY CHECK (app_id > 0),
    hltb_id               INTEGER
                          CHECK (hltb_id IS NULL OR (hltb_id > 0 AND hltb_id <= 2147483647)),
    main_story_minutes    INTEGER
                          CHECK (main_story_minutes IS NULL
                                 OR (main_story_minutes > 0 AND main_story_minutes <= 100000)),
    main_extras_minutes   INTEGER
                          CHECK (main_extras_minutes IS NULL
                                 OR (main_extras_minutes > 0 AND main_extras_minutes <= 100000)),
    completionist_minutes INTEGER
                          CHECK (completionist_minutes IS NULL
                                 OR (completionist_minutes > 0 AND completionist_minutes <= 100000)),
    confidence            TEXT NOT NULL CHECK (confidence IN ('exact', 'high', 'medium')),
    method                TEXT NOT NULL
                          CHECK (method IN ('dataset', 'steam_app_id')),
    created_at            INTEGER NOT NULL,
    updated_at            INTEGER NOT NULL,
    CHECK (
        main_story_minutes IS NOT NULL
        OR main_extras_minutes IS NOT NULL
        OR completionist_minutes IS NOT NULL
    ),
    CHECK (
        (main_story_minutes IS NULL OR main_extras_minutes IS NULL
            OR main_story_minutes <= main_extras_minutes)
        AND (main_extras_minutes IS NULL OR completionist_minutes IS NULL
            OR main_extras_minutes <= completionist_minutes)
        AND (main_story_minutes IS NULL OR completionist_minutes IS NULL
            OR main_story_minutes <= completionist_minutes)
    )
);

CREATE INDEX idx_hltb_confidence ON hltb_times(confidence);
CREATE INDEX idx_hltb_main_story ON hltb_times(main_story_minutes);
```

Migration 0002 is the only schema change. It creates five tables, their indexes, and one view. It does not alter,
rename, or drop a v1 table, column, constraint, index, or view. `PRAGMA user_version` becomes `2`, and
`schema_migrations` gains version 2 with the slug `hltb`. This is what "without migrating the v1
schema" means for the seam: v1 is untouched, and v2 adds its own table.

### 4.2 Table notes

#### `hltb_times`

- One row per Game with HLTB Time. A missing row is the normal "no HLTB data" state, not an error.
- `app_id` is the Steam App ID. It is not a foreign key ([§3.5](#35-orphan-retention)).
- `hltb_id` is HLTB's numeric game ID, positive and at most `2_147_483_647`. It is optional.
- The three `_minutes` columns hold integer minutes in `1..100_000`. Zero, negative, and missing are
  distinct; only missing is `null`.
- `confidence` is `exact`, `high`, or `medium`. The live lookup writes `exact`; the snapshot
  matcher writes `high` for an exact unique year and `medium` otherwise. Missing confidence is
  expressed by a missing row, never by a row with a null band.
- `method` records how the current values were established. It is internal and not exposed by the
  API.
- `created_at` is Unix seconds at first insert. `updated_at` is Unix seconds of the last value change.
- The two table CHECKs reject an empty row and a non-monotonic triple. A future adapter must not
  "fix" source data by reordering it; it drops the unusable estimate instead.
- There is no `source_mask` bit. HLTB is not evidence of Library membership or Ownership.

#### `hltb_dataset` and `hltb_dataset_meta`

- One row per usable snapshot record. `hltb_id` is HLTB's ID; `match_key` is the normalized title;
  `release_year` may be `null`; `kind` is HLTB's type (`game`, `dlc/expansion`, ...).
- The snapshot is pre-filtered to exact `PC`, `Mac`, `Linux`, or `PC VR` rows. There is no platform
  column: a console-, mobile-, browser-, or platform-empty row never enters the table.
- Only factual fields are stored. Names, descriptions, genres, platforms, poll counts, and source URLs
  are dropped at build time. The table rejects an empty row and a non-monotonic triple; the loader
  normalizes contradictory source rows by dropping the offending later estimate.
- The snapshot is seeded from `resources/hltb-dataset.tsv` when `hltb_dataset_meta.version` differs
  from the bundled version. `row_count` is the seeded row count; `source` and `crawled_at` preserve
  provenance.
- The table is reference data. It is never edited by the API and never counted as a Game.

#### `hltb_lookup_runs` and `hltb_source_state`

- A run is one explicit live lookup. `total` is the selected Game count (at most 5,000), `done` counts
  attempted Games, `matched` counts stored App ID matches, `unmatched` counts normal no-match results,
  and `failed` counts request errors. A no-match is not a failure.
- `status` follows the Refresh vocabulary. `partial` means the run stopped on a source-wide rate limit,
  block, or repeated failure; `failed` means it did not finish.
- `hltb_source_state` is one row, not a `source_state` row. It records the live path's status,
  timestamps, `retry_after_at`, and a user-safe `last_error`. It never appears in `/errors`.
- On startup, a `queued` or `running` lookup is marked `failed` with `INTERRUPTED`.

### 4.3 Stored versus computed

| Value                            | Stored                             | Computed at read time |
| -------------------------------- | ---------------------------------- | --------------------- |
| The three estimates              | `hltb_times.*_minutes`             | —                     |
| Confidence band and method       | `hltb_times.confidence`, `.method` | —                     |
| HLTB page URL                    | `hltb_times.hltb_id`               | API boundary          |
| Coverage counts                  | —                                  | `GET /api/status`     |
| `hasHltb` and confidence filters | —                                  | query                 |

### 4.4 Upgrade and compatibility

- A v1 database upgrades in place. There is no backfill and no data rewrite: every existing Game
  starts with no HLTB Time.
- A v1 binary opening a v2 database refuses to start with `DB_SCHEMA_TOO_NEW`, as it already does for
  any newer schema. The upgrade is one-way; rollback is the documented v1 pre-migration backup.
- The v1 contract is unchanged. `v_games`, the three Metadata tables, `source_state`, `refresh_runs`,
  `account_state`, `steam_collections`, and `smart_collections` are untouched.
- Reads use the new `v_games_hltb` view, which left-joins `hltb_times` onto the unchanged
  `v_games`. `v_games` itself is not redefined.

## 5. HTTP API

All v1 conventions apply: `/api`, camelCase response fields, ISO-8601 UTC timestamps, the list
envelope, the single `ErrorDetail` shape, request-trust checks, and additive compatibility.

### 5.1 `HltbTimes`

```json
{
  "mainStoryMinutes": 1619,
  "mainExtrasMinutes": 2820,
  "completionistMinutes": 4980,
  "confidence": "exact",
  "hltbId": 7231,
  "hltbUrl": "https://howlongtobeat.com/game/7231",
  "updatedAt": "2026-12-13T10:00:00Z"
}
```

- `mainStoryMinutes`, `mainExtrasMinutes`, and `completionistMinutes` are integer minutes or `null`.
  At least one is non-null.
- `confidence` is `exact`, `high`, or `medium`. `high` comes from a snapshot match with an exact,
  unique release year; `exact` comes from a live App ID match.
- `hltbId` and `hltbUrl` are `null` when no HLTB page is recorded. `hltbUrl` is present exactly when
  `hltbId` is.
- `updatedAt` is the last value change, not the last successful fetch (there is no fetch).

`GameSummary.hltb` and `GameDetail.hltb` are `HltbTimes` or `null`. `null` means no HLTB Time. The two
shapes use the same object; detail adds no HLTB field.

### 5.2 Library query additions

`GET /api/games` gains the two filters below. `GET /api/games`, the two Collection game lists, and
`POST /api/rules/preview` all accept the added `sort` key.

| Name             | Type    | Rules                                                      |
| ---------------- | ------- | ---------------------------------------------------------- |
| `hltbConfidence` | enum    | `exact`, `high`, or `medium`. An unknown value is a `422`. |
| `hasHltb`        | boolean | `true` → a row exists; `false` → no row. Omitted → either. |
| `sort`           | enum    | Adds `hltbMain`. Nulls sort last in both directions.       |

`hltbMain` maps to `hltb_times.main_story_minutes`, and `hasHltb` is the same row-existence test as
the Rule Field of the same name. The `appId ASC` tiebreaker is unchanged. Combining `hasHltb=false`
with `hltbConfidence` returns an empty list, not an error, like every other v1 filter pair that cannot
match.

The toolbar sort control and the sort whitelist both include "HLTB main". No other sort key is added
in v2.

### 5.3 Endpoints

| Method   | Path                    | Purpose                                      |
| -------- | ----------------------- | -------------------------------------------- |
| `POST`   | `/api/hltb/match`       | Fill missing Games from the bundled snapshot |
| `POST`   | `/api/hltb/lookup`      | Start an explicit live lookup (opt-in)       |
| `GET`    | `/api/hltb/lookup/{id}` | Poll a live lookup                           |
| `DELETE` | `/api/hltb`             | Clear every HLTB Time, including orphans     |

#### `POST /api/hltb/match`

Runs the snapshot matcher over every Game with no `hltb_times` row. It is synchronous and makes no
network request. A Refresh also runs it after a run finishes. Returns:

```json
{ "data": { "considered": 1300, "matched": 812 } }
```

`considered` counts Games without a row; `matched` counts rows inserted. Running it again after
nothing changed returns `matched: 0`.

#### `POST /api/hltb/lookup`

Starts one explicit live lookup. No automatic caller exists.

Body (optional):

```json
{ "appIds": [620, 700] }
```

- Omitting `appIds` selects up to 5,000 Games with no HLTB Time. A supplied list is 1-5,000 unique
  positive App IDs; Games that already have a row are skipped.
- One run at a time. A second request returns `409 HLTB_LOOKUP_IN_PROGRESS`. While
  `hltb_source_state.retry_after_at` is in the future, a request returns `409 HLTB_LOOKUP_DEFERRED`
  with `details.retryAfterAt` instead of contacting the source.
- A lookup run starts in `queued`, moves to `running`, and finishes `succeeded` (no request errors),
  `partial` (rate-limited, blocked, or repeated request failures), or `failed` (interrupted).
- Returns `202` with `{ data: HltbLookupRun }` and `Location: /api/hltb/lookup/{id}`.
- The live path uses `steam-cat/<version> (local Steam library app)`, serial 2 s pacing, `Retry-After`,
  and a 15-minute block backoff. It confirms `profile_steam`; a no-match stores nothing.

#### `GET /api/hltb/lookup/{id}`

Returns `{ data: HltbLookupRun }` or `404 NOT_FOUND`.

#### `DELETE /api/hltb`

- Returns `204` with no body. Deletes every row, including orphans. It is idempotent.
- There is no automatic backup. `DELETE` is confirmed in the UI and the data directory's normal
  backup keeps the previous file.

### 5.4 Validation limits

| Field         | Limit                                                                                |
| ------------- | ------------------------------------------------------------------------------------ |
| Lookup appIds | 1-5,000 unique positive App IDs; omitted selects up to 5,000 Games with no HLTB row. |
| Request body  | The v1 256 KiB cap.                                                                  |

The live lookup is the only endpoint that accepts a selection. The snapshot matcher and the global
clear take no body.

### 5.5 Status

`GET /api/status` adds:

```json
"hltb": {
  "withTimes": 42,
  "withoutTimes": 1258,
  "confidence": { "exact": 30, "high": 8, "medium": 4 },
  "lastUpdatedAt": "2026-12-13T10:00:00Z",
  "dataset": { "rows": 41467, "version": "2026-03-27-v2", "crawledAt": "2026-03-27T10:06:13Z" },
  "source": {
    "status": "unknown",
    "lastSuccessAt": null,
    "lastAttemptAt": null,
    "retryAfterAt": null,
    "lastError": null
  },
  "activeLookup": null,
  "lastLookup": null
}
```

- `withTimes` counts Library Games with a row; `withoutTimes` counts Library Games without one.
  `withTimes + withoutTimes = library.gameCount`. Every row has at least one estimate, so
  `withTimes` is also the number of Games with at least one HLTB Time.
- `confidence` classifies the `withTimes` Games. `exact` counts live matches, `high` counts snapshot
  matches with an exact unique year, and `medium` counts near or tied snapshot matches.
- `lastUpdatedAt` is the newest `updated_at` among Library Games, or `null`.
- `dataset` is the seeded snapshot's row count, version, and crawl time, or zeros/nulls when the
  snapshot is unavailable.
- `source` is the live path's health. `status` is `unknown`, `ok`, `partial`, `rate_limited`,
  `blocked`, `offline`, or `error`. A successful run sets `ok`; a rate limit or block sets the
  corresponding status and `retryAfterAt`; a failed run records a safe `lastError`.
- `activeLookup` is the queued/running run, or `null`; `lastLookup` is the newest run. Both use the
  `HltbLookupRun` shape (`id`, `status`, timestamps, `total`/`done`/`matched`/`unmatched`/`failed`,
  and an optional `ErrorDetail`).
- Orphan rows are excluded from every count.
- `Status.sources` still contains exactly the five v1 sources. There is no `hltb` source and no
  `SourceHealth` entry.

### 5.6 Empty and degraded states

| Situation                                | Response                                                                       | UI signal                                               |
| ---------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------- |
| No Game has HLTB Time                    | `hltb: null` on every Game; `Status.hltb` zeros                                | "No HLTB times yet" in Settings and detail              |
| A Game has only one estimate             | `HltbTimes` with two `null` members                                            | `—` for the missing estimates                           |
| A snapshot (`medium`) Match              | `HltbTimes` with `confidence: "medium"`                                        | "Unconfirmed" badge                                     |
| No Match for a Game                      | `hltb: null`                                                                   | "No HLTB times yet" in detail; `—`                      |
| Live lookup finds no match               | No row for that Game; an existing Match is never cleared by a failed lookup    | `—`, never an error banner                              |
| Snapshot file missing or malformed       | Startup logs and skips seeding; `POST /api/hltb/match` matches zero            | Settings shows "Snapshot missing"                       |
| Live lookup rate-limited or blocked      | Run ends `partial`, source records `rate_limited`/`blocked` and `retryAfterAt` | Pause notice; lookup button disabled until the deadline |
| Steam is missing or the Library is empty | `Status.hltb` still counts zero                                                | No HLTB-specific onboarding                             |

A live lookup failure sets the live source's `rate_limited`, `blocked`, or `error` state and may set
`retry_after_at`, but it never clears an existing Match, makes a Game disappear, or affects another
source.

### 5.7 Error codes

The endpoints add one code, `409 HLTB_LOOKUP_DEFERRED` (with `details.retryAfterAt`), and otherwise
use v1's `404 NOT_FOUND`, `409 HLTB_LOOKUP_IN_PROGRESS`, `409 HLTB_LOOKUP_DISABLED`, `422
VALIDATION_ERROR`, `413 PAYLOAD_TOO_LARGE`, `415 UNSUPPORTED_MEDIA_TYPE`, `400 MALFORMED_JSON`, and
`500 INTERNAL_ERROR`.

## 6. Rule grammar

### 6.1 Field registry additions

| Field               | Value type      | Operators                | Source                             | Missing value                               |
| ------------------- | --------------- | ------------------------ | ---------------------------------- | ------------------------------------------- |
| `hltbMain`          | integer minutes | `lt`, `lte`, `gt`, `gte` | `hltb_times.main_story_minutes`    | `null` means no HLTB Main Story             |
| `hltbMainExtras`    | integer minutes | `lt`, `lte`, `gt`, `gte` | `hltb_times.main_extras_minutes`   | `null` means no HLTB Main + Extras          |
| `hltbCompletionist` | integer minutes | `lt`, `lte`, `gt`, `gte` | `hltb_times.completionist_minutes` | `null` means no HLTB Completionist          |
| `hltbConfidence`    | closed enum     | `is`                     | `hltb_times.confidence`            | `null` means no HLTB Match                  |
| `hasHltb`           | boolean         | `is`                     | `hltb_times.app_id` row existence  | never missing; `false` when there is no row |

- The three time Fields are independent. A Game with only a Main Story value has `null` for the other
  two; it never inherits or copies a value.
- `hltbConfidence` values are `exact`, `high`, and `medium`, matched case-insensitively after the
  shared normalization. A value that does not normalize to one of the three is a `422`.
- `hasHltb` is a computed boolean: `true` when a row exists, `false` otherwise. It is never `null`.
  `is true` matches annotated Games; `is false` is the annotation queue. It mirrors the
  `GET /api/games` filter of the same name.
- No new operator is added. A numeric equality is written as two Rules (`gte X` and `lte X`), as v1
  documents for every numeric Field.
- `hltbMain` is the only HLTB sort key in v2.

### 6.2 Semantics

- The values are integer minutes, so comparisons are integer comparisons. `hltbMain lt 600` means
  "main story under 10 hours".
- A missing estimate never matches a positive comparison. A Game with no HLTB data is not "0 hours".
- A `NOT` Rule may match a missing value, exactly as [v1 §5.6](steam-cat-v1.md#56-missing-and-unknown-values)
  documents. `NOT hltbMain lt 120` keeps Games that have no Main Story value; the editor explains this
  in the same place it explains the other Fields.
- `hltbConfidence is "medium"` is the review queue for near or tied snapshot years. It matches only
  Games that have a Match.
- `hasHltb is false` is the annotation queue: it matches every Game without HLTB Time, whether the
  snapshot and live lookup have not filled it or they found no match. A `NOT hasHltb is false` is
  equivalent to `hasHltb is true`; prefer the positive form.
- There is no `is null` operator. `hasHltb` is the supported way to test for the presence of HLTB
  data; do not emulate it with a time bound.

### 6.3 Validation

| Case                                                                    | Result                                                                             |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `hltbMain`/`hltbMainExtras`/`hltbCompletionist` value is not an integer | `422` at `rules.N.value`                                                           |
| A time value is `0`, negative, or over `100_000`                        | `422` at `rules.N.value`                                                           |
| `hltbConfidence` is not `exact`, `high`, or `medium`                    | `422` at `rules.N.value`                                                           |
| `hasHltb` value is not a boolean                                        | `422` at `rules.N.value`                                                           |
| A disallowed operator for any HLTB Field                                | `422` at `rules.N.operator`                                                        |
| An unknown HLTB Field                                                   | `422` at `rules.N.field`                                                           |
| A `low` confidence value                                                | `422`; `low` is never stored                                                       |
| A Game with no HLTB data                                                | allowed; time and confidence comparisons match nothing, `hasHltb is false` matches |

### 6.4 Worked cases

The v1 fixture is extended with:

| appId | HLTB Main | HLTB Main + Extras | HLTB Completionist | Confidence |
| ----- | --------- | ------------------ | ------------------ | ---------- |
| 570   | 1440      | 1800               | 2400               | high       |
| 620   | 720       | 1080               | 1440               | exact      |
| 700   | 60        | null               | null               | medium     |
| 800   | null      | null               | null               | null       |
| 999   | null      | null               | null               | null       |

The `high` row is seeded directly in the fixture so the cases do not depend on a snapshot run; a
snapshot match can produce the same band in production.

| #   | Rules                                         | Matches            | Proves                              |
| --- | --------------------------------------------- | ------------------ | ----------------------------------- |
| 1   | `AND hltbMain lt 120`                         | 700                | Integer bound                       |
| 2   | `AND hltbMain lte 720`                        | 620, 700           | Inclusive bound                     |
| 3   | `AND hltbMainExtras gt 1000`                  | 570, 620           | Independent nullable estimate       |
| 4   | `AND hltbCompletionist gte 2000`              | 570                | Completionist bound                 |
| 5   | `NOT hltbMain lt 120`                         | 570, 620, 800, 999 | Missing values survive the NOT      |
| 6   | `AND hltbConfidence is "medium"`              | 700                | Confidence equality                 |
| 7   | `AND hasHltb is true`                         | 570, 620, 700      | Computed boolean, true              |
| 8   | `AND hasHltb is false`                        | 800, 999           | Computed boolean, false is not null |
| 9   | `AND hltbMain lt 100`; `AND hltbMain gte 100` | —                  | Contradictory Rules                 |

## 7. UI

### 7.1 Game detail

Add a read-only **How long to beat** section after Playtime and before Metadata:

- Three label/value rows: Main Story, Main + Extras, Completionist. Values use the shared h/m format
  (`26 h 59 m`); a missing estimate is `—`.
- A confidence badge when a Match exists: `Exact` (`exact`, live App ID), `Likely match` (`high`,
  snapshot), or `Unconfirmed` (`medium`, near or tied snapshot year). The badge has text, never color
  alone.
- A link `Open on How Long To Beat` when `hltbUrl` is present. It opens in a new tab with
  `rel="noreferrer"`.
- Empty state: `No HLTB times yet. Matches come from the bundled snapshot or an explicit live lookup.`
  No action and no error styling.
- Attribution line: `Times from How Long To Beat, matched from the bundled snapshot or an explicit
live lookup. steam-cat does not fetch HLTB automatically.`

There is no per-Game edit, add, or clear control. The only user action is the global clear in Settings.

### 7.2 Library table and sorting

- The table view gains an **HLTB main** column after Last played. It shows the formatted Main Story
  value or `—`. The header sorts `hltbMain`; the nulls sort last in both directions.
- The toolbar sort control adds `HLTB main` in the same list as the other whitelist keys.
- The grid view and its cards do not change. HLTB is not added to the cover grid.
- `hasHltb` and `hltbConfidence` are API filters only in v2. No new toolbar control is added; the
  Rule editor and direct API use cover them.

### 7.3 Rule editor

- The Field select adds five entries: `HLTB main story`, `HLTB main + extras`, `HLTB
completionist`, `HLTB confidence`, and `Has HLTB data`.
- The three time Fields use the v1 numeric control but display hours. The value is converted to
  minutes for the Rule and the preview; the stored Rule value is always minutes.
- `HLTB confidence` is a select with `Exact`, `Likely match`, and `Unconfirmed` as the labels for
  `exact`, `high`, and `medium`. The labels are shared with the detail badge.
- `Has HLTB data` is a true/false control, like `Installed`. It is never missing; `false` is the
  annotation queue. Its row copy is `Has HLTB times` / `No HLTB times`.
- Row copy: `HLTB main story ≤ 10 h`, `HLTB confidence: Unconfirmed`.
- When `Status.hltb.withTimes` is `0`, show one hint under the Fields: `No games have HLTB times yet.
Add them from a game's detail.` Do not disable the Fields; a Rule may be saved before data exists.
- `AND hasHltb is false` is the supported annotation queue; a user can save it as a Smart Collection
  named "Needs HLTB". The editor does not create that collection automatically.
- The missing-value copy uses the v1 pattern: `A NOT rule can match a game without HLTB data.`

### 7.4 Settings

Add a **How Long To Beat** card to `/settings`:

- Coverage line: `42 of 1,300 games have times` with the three confidence counts and the snapshot
  row count/version.
- `Match from snapshot` calls `POST /api/hltb/match` and reports the matched count.
- `Look up missing on HLTB` starts `POST /api/hltb/lookup` after a confirmation that states the
  Terms-of-Use and robots.txt position. It shows the active run's `done`/`total`, matched, and
  unmatched counts, polling `GET /api/hltb/lookup/{id}` while it runs.
- `Remove all HLTB times` is a destructive action with a confirmation naming the Library count. It
  calls `DELETE /api/hltb`, which also clears rows for Games no longer in the Library. The
  confirmation names only the visible count.
- Explanatory copy: `HLTB times are matched from the bundled snapshot or an explicit live lookup.
steam-cat does not download them automatically.` A link to `https://howlongtobeat.com` is allowed as
  a normal hyperlink.
- Snapshot provenance line: `Snapshot 41,467 rows · 2026-03-27-v2`. When the file is missing, the line
  says so and the other actions still work.

There is no paste box, no per-Game editor, and no import action.

### 7.5 Copy summary

| Surface              | Copy                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------ |
| Detail heading       | How long to beat                                                                           |
| Detail empty         | No HLTB times yet. Matches come from the bundled snapshot or an explicit live lookup.      |
| Detail attribution   | Times from How Long To Beat, matched from the bundled snapshot or an explicit live lookup. |
| Confidence badge     | Exact / Likely match / Unconfirmed                                                         |
| Has HLTB data rule   | Has HLTB times / No HLTB times                                                             |
| Table header         | HLTB main                                                                                  |
| Settings coverage    | 42 of 1,300 games have times.                                                              |
| Settings explanation | HLTB times are matched from the bundled snapshot or an explicit live lookup.               |
| Clear confirmation   | Remove HLTB times for 42 games? This cannot be undone.                                     |

### 7.6 Accessibility

- The confidence badge is text, not color-only. The table cell keeps the column header association.
- The external HLTB link has an accessible name that includes the Game name, and opens without
  changing the dialog's scroll lock.
- The lookup progress reports `done`/`total`, matched, and unmatched through the existing live region.

## 8. Snapshot, live lookup, and lifecycle

### 8.1 Snapshot seeding and matching

- `resources/hltb-dataset.tsv` is the bundled snapshot; `resources/hltb-dataset.meta.json` carries its
  version, source crawl, row count, and hash. Both are packaged with the app.
- The build script pre-filters the snapshot to exact `PC`, `Mac`, `Linux`, or `PC VR` rows. The
  transformer's meta notes the filter and the dropped-row counts.
- On startup, read the meta. If `hltb_dataset_meta.version` differs (or the table is empty), replace
  `hltb_dataset` in one transaction and upsert the meta row. A missing or malformed snapshot logs a
  warning and leaves the table empty; the rest of the app works.
- After seeding, match every Game with no `hltb_times` row using [§3.4](#34-snapshot-matching).
- `POST /api/hltb/match` runs the same matcher on demand. A finished Refresh runs it once, which only
  fills newly seen Games; it never overwrites a row.
- The matcher is synchronous and local. It makes no network request and never blocks the HTTP
  request beyond the match itself.

### 8.2 Live lookup

- `POST /api/hltb/lookup` is the only caller of `HltbLiveSource`. There is no startup, scheduled, or
  Refresh trigger. The Settings action confirms the Terms-of-Use/robots.txt warning first.
- One run at a time. The run selects up to 5,000 Games with no HLTB row, or the supplied `appIds`.
- Per Game: init token (cached about 50 s), search by the normalized name, take up to five
  `game_type = 'game'` candidates with a Main Story time, fetch each game page, and compare
  `profile_steam` to the App ID. Store only a confirmed match, as `exact` with method `steam_app_id`.
  A no-match stores nothing and counts as `unmatched`.
- Serial pacing is at least 2,000 ms between every request, including the token. `429` honors
  `Retry-After` (otherwise 60 s) and stops the run `partial`; `403` or the client-challenge page stops
  it `blocked` for 15 minutes; five consecutive transport failures stop it `partial`. The recorded
  deadline is enforced across runs: a new lookup is refused with `409 HLTB_LOOKUP_DEFERRED` until
  `retry_after_at` passes, and the Settings button stays disabled until then.
- The run updates `hltb_lookup_runs` after every Game, so the progress poll moves at the lookup pace. `close()` signals the loop to stop; the
  next startup marks a still-running record `INTERRUPTED`.
- The live path uses an honest `steam-cat/<version> (local Steam library app)` User-Agent. It never
  impersonates a browser, never follows any redirect (same-host redirects are refused too), and never
  retries a challenge.

### 8.3 Writes and transactions

- The snapshot matcher and the live lookup write one row per Game in short transactions. The single
  Refresh worker and an HLTB write use the v1 busy timeout.
- The snapshot matcher never overwrites a row; the live lookup uses `INSERT OR IGNORE`.
- `DELETE /api/hltb` is one short transaction.
- `created_at` and `updated_at` are Unix seconds.

### 8.4 Deletion and churn

- Deleting a Game row leaves its HLTB Time. The row is an orphan and invisible until the Game returns.
- A conclusive ownership refresh that removes a Game does not delete its HLTB Time.
- `DELETE /api/hltb` clears everything. Nothing else deletes HLTB data automatically.
- Re-adding the Game reattaches the row on the next read; no reconciliation job exists.

### 8.5 Data directory, backups, and attribution

- HLTB Time and the snapshot live in the same `steam-cat.sqlite` as the rest of the state, under the
  same 0600 permissions, lock, and backup rules. The snapshot is reference data, not a secret.
- The v1 pre-migration backup is the only upgrade backup. `DELETE /api/hltb` relies on the user's
  normal file backup, as deleting a Smart Collection does.
- Account switching still requires a new data directory. HLTB Time belongs to the data directory, so
  it does not follow a different Account.
- Every surface that shows an HLTB Time names How Long To Beat and links the page when an ID exists.
- steam-cat does not publish or export the snapshot. The build script is the only supported way to
  regenerate it, and the generated file carries its source and crawl date. The snapshot is MIT
  licensed via Kaggle; [docs/third-party/hltb-dataset.md](../third-party/hltb-dataset.md) records the
  provenance and removal path.

## 9. Acceptance criteria

### 9.1 Schema and migration

- [ ] `AC-H1` A fresh database applies migrations 0001 and 0002; `schema_migrations` contains version 2
      with slug `hltb`, `PRAGMA user_version` is 2, and the five HLTB tables, their indexes, and
      `v_games_hltb` exist.
- [ ] `AC-H2` A v1 database upgrades in place; every v1 table, column, index, and view is unchanged,
      `v_games` is byte-for-byte the v1 view, every existing Game has no HLTB Time, and the
      pre-migration backup exists under the v1 rules.
- [ ] `AC-H3` A v1 binary refuses a v2 database with `DB_SCHEMA_TOO_NEW` and does not modify it.
- [ ] `AC-H4` `hltb_times` rejects an empty row, a `0` or negative or over-`100_000` estimate, a
      non-monotonic triple, an unknown `confidence`, an unknown `method`, and a non-positive `app_id`.
      `hltb_dataset` rejects an empty row, an out-of-range year, and an empty `match_key`.
- [ ] `AC-H5` Deleting a Game row leaves its `hltb_times` row; re-inserting the same App ID reads the
      original values again.
- [ ] `AC-H6` Seeding the bundled snapshot is idempotent by version: a second startup with the same
      meta does not rewrite `hltb_dataset`; a version change replaces it atomically. A missing
      snapshot leaves the table empty and startup succeeds. The bundled asset contains no row whose
      HLTB platform list lacks an exact PC, Mac, Linux, or PC VR entry.

### 9.2 API

- [ ] `AC-H6` `GameSummary.hltb` and `GameDetail.hltb` are `null` without a row and `HltbTimes` with a
      row; at least one estimate is non-null; `hltbUrl` is present exactly when `hltbId` is.
- [ ] `AC-H7` No per-Game HLTB write or import route exists: `PUT`/`DELETE` on
      `/api/games/{appId}/hltb` and `POST /api/hltb/import` return `404`.
- [ ] `AC-H8` A live match stores `confidence = 'exact'` and `method = 'steam_app_id'`; a snapshot
      match stores `dataset` with `high` or `medium`. No writer produces a manual or imported row.
- [ ] `AC-H9` The snapshot matcher never overwrites an existing row; a second run over the same
      Library reports `matched: 0`.
- [ ] `AC-H10` A live lookup with no `appIds` selects Games with no HLTB row; a no-match leaves the
      Game without a row and counts as `unmatched`.
- [ ] `AC-H11` The only HLTB writers are the snapshot matcher and the live lookup; no API input sets
      a time, confidence, or HLTB ID directly.
- [ ] `AC-H12` `DELETE /api/hltb` returns `204`, removes every row including orphans, and is
      idempotent.
- [ ] `AC-H13` `hasHltb` and `hltbConfidence` filter correctly; `hasHltb=false` with a confidence
      returns `200` and an empty list.
- [ ] `AC-H14` `sort=hltbMain` orders by Main Story with nulls last in both directions and keeps the
      `appId ASC` tiebreaker.
- [ ] `AC-H15` `Status.hltb` invariants hold: `withTimes + withoutTimes = library.gameCount`, the
      confidence counts sum to `withTimes`, orphans are excluded, and a directory with no snapshot
      and no live run reports `high: 0`.
- [ ] `AC-H16` `Status.sources` still has five entries and `/errors` has no HLTB row; a Refresh never
      changes `hltb_times`.
- [ ] `AC-H17` The API never returns `method`, never returns a float hour value, and only returns an
      `hltbUrl` derived from a stored integer `hltbId`, never a client-supplied string.

### 9.3 Rules

- [ ] `AC-H18` The five HLTB Fields validate with exactly the documented operators and value types;
      `hltbConfidence` accepts `exact`, `high`, and `medium` after normalization and rejects `low`;
      `hasHltb` accepts only booleans.
- [ ] `AC-H19` A time value of `0`, a negative, a non-integer, or a value over `100_000` is `422`; a
      missing HLTB value never matches a positive comparison and may match a `NOT` Rule.
- [ ] `AC-H20` The worked cases in [§6.4](#64-worked-cases) produce exactly the listed matches.
- [ ] `AC-H21` No new operator is accepted for any Field, and every v1 Rule continues to validate and
      evaluate identically.

### 9.4 UI

- [ ] `AC-H22` The detail section shows the three estimates or `—`, the confidence badge, and the
      attribution; a Match with an ID links to `https://howlongtobeat.com/game/<id>`; no Match shows
      the read-only empty state.
- [ ] `AC-H23` The detail has no Add, Edit, Clear, or paste control, and no HLTB form.
- [ ] `AC-H24` The table shows the HLTB main column with `—` for null, sorts on the header, and the
      toolbar exposes HLTB main.
- [ ] `AC-H25` The Rule editor lists the five Fields, emits integer minutes for time Rules, shows the
      confidence labels and the Has HLTB data control, and shows the no-data hint only when
      `withTimes` is `0`.
- [ ] `AC-H26` Settings shows coverage, the no-fetch explanation, snapshot match, live lookup with
      progress, and the destructive clear confirmation. It has no paste box.
- [ ] `AC-H27` The confidence badge, external link, lookup progress, and error messages pass the v1
      accessibility checks.

### 9.5 Quality gates

- [ ] `AC-H28` The contract golden fixtures are recaptured deliberately to include `hltb`; the schema
      suite and the response-shape oracle agree.
- [ ] `AC-H29` `npm run check && npm test` pass, and the v1 `npm run test:perf` budget remains within
      its documented limits with 20,000 Games.
- [ ] `AC-H30` No startup, Refresh, or scheduled path calls `howlongtobeat.com`; the only live caller
      is `POST /api/hltb/lookup`, and the client never calls HLTB directly.
- [ ] `AC-H31` The snapshot matcher fills a missing Game by title, uses the closest release year among
      several candidates, rejects a gap over three years, and leaves several candidates with no Steam
      year unmatched. It never overwrites an existing row.
- [ ] `AC-H32` A snapshot match with an exact unique year is `high`; a near, tied, or single
      no-year candidate is `medium`; a live App ID match is `exact`.
- [ ] `AC-H33` A live lookup stores only a `profile_steam` confirmation, leaves a no-match Game
      untouched, records `unmatched`, honors a 2 s pacing, and stops `partial`/`blocked` on 429/403.
- [ ] `AC-H34` `POST /api/hltb/lookup` returns `409 HLTB_LOOKUP_IN_PROGRESS` for a second run,
      `409 HLTB_LOOKUP_DISABLED` when no live source is configured, and `409 HLTB_LOOKUP_DEFERRED`
      while a recorded `retry_after_at` is still ahead; a startup with a queued/running run marks it
      `INTERRUPTED`.
- [ ] `AC-H35` `Status.hltb` reports the snapshot row count/version/crawl, live source status, active
      and last lookup, and confidence counts that sum to `withTimes`.

## 10. Test plan

### 10.1 Layers

| Layer         | Coverage                                                                                                                                                                                      |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migration     | 0002 on a fresh database, 0001 → 0002 upgrade, v1 binary refusal, constraint matrix, snapshot seeding                                                                                         |
| Unit          | Minute conversion and rounding, match-key normalization, candidate choice and confidence, snapshot loading and monotonic validation, live token/search/detail parsing, Retry-After and pacing |
| Rule engine   | Field registry, validation, missing-value behavior, the §6.4 cases, v1 regression                                                                                                             |
| API/contract  | `HltbTimes` shapes, all four endpoints, filters, sort, status invariants, error details                                                                                                       |
| UI (Vitest)   | Read-only detail state, badge text, table column, Rule editor controls, Settings actions                                                                                                      |
| E2E           | Snapshot match, sort by HLTB, Rule preview, live lookup progress, settings clear                                                                                                              |
| Accessibility | axe pass on the detail section and Settings card, keyboard path, live-region counts                                                                                                           |
| Perf          | The v1 20,000-Game and 1,300-Game fixtures; the added join must stay inside the budget                                                                                                        |

### 10.2 Fixtures

- Extend the Rule fixture with the five Games and three HLTB rows in
  [§6.4](#64-worked-cases).
- Add one Game with one estimate, one with three, one with a Match but no ID, one with an ID, one
  with a `medium` snapshot match, and one orphan for a deleted Game.
- Store no real HLTB payloads. The fixtures are synthetic minutes and IDs; the E2E test does not
  contact HLTB. Live-source tests use an injected fake fetch and a fake clock.

### 10.3 Traceability

Every `AC-H*` in [§9](#9-acceptance-criteria) maps to a named test. The migration and API criteria are
Vitest integration tests against a temporary data directory; the UI criteria are Vitest component or
Playwright E2E tests. The no-network criterion is a server-side fetch spy plus an assertion that the
HLTB URL constant is used only as an anchor `href`.

## 11. Open risks

- **Snapshot licence.** The Kaggle source dataset is MIT licensed by its uploader. Keep the
  provenance and MIT attribution in [docs/third-party/hltb-dataset.md](../third-party/hltb-dataset.md);
  do not relicense the data with the GPL code. The dataset licence does not grant permission to access
  howlongtobeat.com.
- **Terms of Use.** The live lookup conflicts with HLTB's stated prohibition on automated access. It
  is opt-in, honest-UA, 2 s paced, and never bypasses a challenge, but it is still a deliberate,
  owner-accepted risk. Stop the live path if Ziff Davis objects.
- **Platform coverage.** A Game whose only HLTB entry is console- or mobile-only is dropped from the
  snapshot by design. The live lookup can still find it by App ID; otherwise it stays without HLTB
  Time.
- **Snapshot staleness.** The 2026-03-27 crawl ages. A newer snapshot is a data-file replacement; the
  matcher and schema do not change.
- **Live stability.** The route has been renamed repeatedly. The adapter is replaceable and the rest
  of the app works without it.
- **Permission could change.** If Ziff Davis grants written permission or publishes an API, the
  `HltbSource` adapter can fill the same table with `high` and method `title_year` or `steam_app_id`
  without a schema change. That is the only trigger to revisit automated retrieval.
- **Sparse coverage.** Many Libraries will have zero or few HLTB rows when the snapshot misses and
  the live lookup is not used. The Settings hint and the Rule-editor hint must set the expectation;
  the feature must not look broken when the table column is all `—`.
- **No correction path.** A wrong snapshot match can only be cleared globally or replaced by a later
  snapshot; the confidence badge and the `hltbConfidence` filter are the review path.
- **Ordering strictness.** HLTB can publish odd triples. The API rejects them, so a future adapter
  must drop an unusable estimate rather than reorder or invent one. If that proves too strict, a new
  decision should relax the CHECK deliberately, not bypass it in code.
- **URL stability.** `https://howlongtobeat.com/game/<id>` is the current page shape. If it changes,
  only the server's URL builder and the UI help text change; no stored data is affected.
- **Rounding.** HLTB shows hours, often with two decimals. Minute rounding is deterministic but can
  differ by one minute from another client. The API's integer minutes are the contract; the UI does
  not promise to match HLTB's displayed rounding exactly.
- **Coverage cost.** A large Library may keep many Games without HLTB Time because the live lookup is
  paced and opt-in. v2 accepts that; a licensed bulk source is the scalable alternative.
- **Orphan growth.** A long-lived data directory can accumulate rows for Games that never return.
  They are small and invisible; `DELETE /api/hltb` is the only clean-up. A future "prune orphans"
  action needs its own decision and is not part of the seam.
