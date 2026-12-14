# Evaluate dynamic Steam Collections with Best-Effort Membership

## Status

Accepted (2026-12-14). Changes the v1 contract in
[spec §2.4](../specs/game-cat-v1.md#24-steam-collections).

## Context

Steam stores a dynamic Steam Collection as a `filterSpec` rather than as a Game-by-Game membership
list. The v1 mirror records `filterSpec` metadata but returns no members and `gameCount: null`,
because evaluating it exactly was a v1 non-goal. Users expect clicking a dynamic Collection to show
its Games like a static Collection.

The research note on `research/steam-filterspec` shows that `filterSpec` is a flat set of fixed
criterion groups with per-group AND/OR over Steam option IDs. It cannot be treated as an exact game-cat
Rule expression, option IDs drift across Steam client releases, and some criteria depend on data
game-cat does not hold (store-tag IDs, friends' libraries, partner subscriptions, Deck compatibility).
Adding new upstream sources for every gap would expand the integration surface and rate budget for a
read-only view. Keeping the Collection opaque avoids wrong membership but fails the user's expectation
of browsing its items.

## Decision

Adopt **Best-Effort Membership** as defined in [GLOSSARY.md](../../GLOSSARY.md) and the contract in
[spec §2.4](../specs/game-cat-v1.md#24-steam-collections):

- Compute dynamic membership at read time with one shared evaluator, not stored membership rows and
  not during Refresh. The same membership drives collection lists and counts, the collection Games
  view, Game detail, and the `steamCollection` Rule Field.
- Apply every supported criterion using Steam's group combinator. Ignore unsupported options within a
  group rather than skipping the whole group when one option cannot be applied. Missing per-Game
  Metadata makes a supported predicate false.
- Apply `strSearchText` as a normalized substring constraint, then Steam's persisted precedence:
  `(filter matches ∪ added) \ removed`. If no applicable constraint remains, computed filter matches
  are empty and membership falls back to `added \ removed`, matching Steam's empty-filter behaviour.
- Expand coverage only from data already stored in SQLite and raw payloads, plus small static mapping
  tables for language and feature option IDs. Do not add new upstream sources for store tags,
  partner subscriptions, friends' libraries, or Deck compatibility; report those as unapplied gaps.
- Keep the UI honest: mark dynamic Collections `dynamic · best effort` and expose the unapplied
  criteria through `SteamCollectionSummary.unappliedCriteria`; never present the result as exact.

## Consequences

- Dynamic Collections become browsable, counted, shown on Game detail, and matched by
  `steamCollection` Rules. Existing v1 responses, contract fixtures, and tests that assume
  `gameCount: null` or `data: []` for dynamic Collections must change.
- Best-Effort Membership can be broader or narrower than Steam's own membership. The marker and
  unapplied-criteria list make that limitation visible instead of silently claiming an exact mirror.
- No schema table or Refresh work is added; dynamic membership stays computed at read time, so it
  follows Metadata and Library changes automatically and still needs a performance gate on large
  Libraries.
- Raw SteamSpy/storefront payloads and `filter_spec_json` become read inputs for membership, and the
  static option-ID maps need maintenance when Steam changes its filter options.
- Store tags, partner subscriptions, friends' libraries, Deck compatibility, and unmapped options
  remain gaps. Revisit with a new source only if a real dynamic Collection requires it.
