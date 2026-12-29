# Content parity

Issue [#90](https://github.com/fran2889/steam-cat/issues/90) follows
[#76](https://github.com/fran2889/steam-cat/issues/76), which owns the Drawer container, the top-bar
geometry, and the table density. This note records what sits inside those surfaces, what the mockup
asked for, and every place the app deliberately keeps a different behaviour. The v1 specification
leaves component appearance to Mantine ([§7.10](../specs/steam-cat-v1.md#710-visual-reference)), so
these are design decisions, not contract changes.

## Detail panel

| Area              | Decision                                                                           |
| ----------------- | ---------------------------------------------------------------------------------- |
| Banner            | 120px tall, `--mantine-radius-md` corners; the title and badges sit below the art. |
| Stat grid         | One shared-border two-column grid, 6/10px cells, a hint line where it adds detail. |
| Stats             | Playtime, Last played, Review, Review count, Released, Metacritic, Size, Ownership |
| Actions           | View on Steam Store (filled), Select (default toggle), Launch (subtle).            |
| Launch note       | Mantine's light info `Alert` with an icon, not a yellow text bar.                  |
| Genre chips       | Genres and Storefront Categories share one chip row.                               |
| Metadata status   | Unchanged: per-source status and fetch timestamp.                                  |
| Tags and votes    | Unchanged: tag names with SteamSpy vote counts.                                    |
| Steam Collections | Unchanged: read-only names.                                                        |

The panel keeps launch, tag votes, metadata statuses, and Steam Collections, as the acceptance
criteria require.

### Detail-panel deviations

- **Type and Platforms are hints, not cells.** The mockup's released cell carries the Game type as
  its hint. The app also has platform availability and no other surface for it, so the Released hint
  is `type · platforms` (for example `game · Windows, macOS`). This keeps the mockup's eight-cell
  grid and neither drops nor duplicates data. Dropping the app's two extra cells silently would
  have been a regression.
- **Select acts on the current view's selection.** The mockup's button is inert. The app's toggles
  the Game in the active view's selection set. Its name stays `Select` and `aria-pressed` carries
  the state, so assistive technology announces one thing (the check icon and light variant show the
  pressed state visually); the table or grid checkbox reflects it after the drawer closes. The
  drawer stays open, matching the prototype's flow.
- **Review keeps the app's empty-state copy.** A known zero count reads `No user reviews`; an
  unknown score reads `Reviews unavailable`. The mockup's shorter `No summary` would drop the
  distinction the app documents between "no reviews" and "not fetched". Missing values keep the
  specification's `—` (§7.6): an unknown Review count is `—`, and a missing hint is omitted rather
  than filled with `Unknown` or `No score`.
- **Size keeps its stored value.** The mockup hides the size unless the Game is installed. The app
  still shows the stored size when present and uses the hint to say whether the Game is on disk
  (`On disk` / `Not on disk`, omitted when unknown), so no existing data disappears.
- **Last played is relative in the detail too.** The mockup's detail stat uses the same relative
  copy, so the value moved to `Today`/`Yesterday`/`N … ago`; the exact UTC date stays as the hint.
  The table item asked for the same change.
- **The store action keeps its contract name.** The mockup labels the button `Store page`; the
  specification names **View on Steam Store** and pins its URL (§7.6), so the label and the
  external-link icon stay. `Select` is the action that was genuinely missing.
- **Ownership stays in the badge row and the grid.** The header badge already carried it before
  #90; the new Ownership stat repeats the value with its provenance hint so the mockup's grid reads
  as a complete set. Neither copy is dropped.

## Top bar

The editor publishes its own heading through `PageHeadingProvider`, because the top bar renders
outside the routed outlet. The path breadcrumb supplies the kicker; the editor supplies the title
and the subtitle.

| Surface           | Value                                                                     |
| ----------------- | ------------------------------------------------------------------------- |
| Editor title      | The draft or saved Collection name.                                       |
| Editor subtitle   | `N rules · N matches`, with singular forms and `…` for a pending preview. |
| Library subtitle  | `N games` (unchanged).                                                    |
| Primary action    | Fetch, filled.                                                            |
| Secondary action  | New collection, with an icon.                                             |
| Search and layout | Shown only where they have a target.                                      |

### Top-bar deviations

- **Fetch keeps the filled primary slot.** The mockup's filled action is New collection because its
  header has no Fetch; refreshing lives in its sidebar. The v1 specification makes Fetch the primary
  Refresh action (§7.7), and it is the product's daily operation, so it keeps the filled slot and
  the existing Refresh tests. New collection stays a default button beside it, and the sidebar's
  status-card Fetch is unchanged.
- **Search stays on the Library views.** `?q=` filters the Library and Installed lists; the editor,
  Steam Collections, `/errors`, onboarding, and Settings have no searchable result list, so showing
  the field there would imply a filter that does not exist.
- **The layout switch stays off the editor.** The editor always previews in grid, because the rule
  rail owns the width and a table preview would compete with it. The Library views keep the switch.

## Table

| Column      | Decision                                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------------------------- |
| Game        | A 30×40 initials tile; no portrait image request per row (see the deviation below).                                       |
| Installed   | Unchanged.                                                                                                                |
| Playtime    | Unchanged.                                                                                                                |
| Last played | Relative copy: `Today`, `Yesterday`, `N days ago`, `N mo ago`, `N yr ago`; `—` when missing.                              |
| Review      | The score only (`98%` or `—`); the full summary stays in the title and in visually hidden cell text, as on the grid card. |
| Released    | Unchanged.                                                                                                                |
| Tags        | Up to three tag names; the metadata status no longer trails them.                                                         |

### Table deviations

- **The thumbnail is an initials tile.** §7.3 names a thumbnail in the Game column; §7.10 leaves
  component appearance to Mantine, and the mockup draws the tile instead of squeezing the 460×215
  header art into a portrait box. The grid card still loads cover art and keeps its initials
  fallback, so no Game loses its art entirely.
- **Four sortable columns stay.** The mockup marks only Game as sortable. The app sorts Game,
  Playtime, Last played, and Released through `aria-sort` headers and the shared sort control; the
  ticket says to keep the app behaviour unless the design says otherwise, and removing working
  sorting would be a regression.
- **The metadata status leaves the Tags cell.** The detail panel still lists the per-source status
  and timestamp, so no information is lost; the table cell now matches the mockup's tag names.
- **Relative dates are display-only.** The ISO timestamp stays in the API and in the detail panel's
  Last played hint, so sorting and freshness checks never depend on the rendered copy. Missing
  timestamps keep the specification's `—` (§7.3) instead of the mockup's `Never`.

## Out of scope

The Drawer container, top-bar height/padding/widths, and table Paper/checkbox/casing remain #76's.
No API, schema, or contract changed.

## Coverage

`tests/e2e/game-detail.spec.ts` pins the 120px banner, the shared-border grid, the hints, the
combined genre row, the info Alert, and the Select toggle. `tests/e2e/editor-parity.spec.ts` pins the
editor breadcrumb for live, invalid, and failed-preview counts, `tests/e2e/table-parity.spec.ts` the
table content, and `tests/unit/client-format.test.ts` the relative-date copy.
`tests/unit/client-editor-heading.test.ts` covers every breadcrumb state, so the component only
wires them up.
