# Table density

Issue [#76](https://github.com/fran2889/steam-cat/issues/76) (T5c) matches the Library table to the
prototype's density. The v1 specification leaves component appearance to Mantine:
[§7.10](../specs/steam-cat-v1.md#710-visual-reference) says surfaces, colour tokens, spacing, and
branding are not contractual. This note records the values chosen here so a future change is
deliberate rather than accidental.

## Container

The table sits in a `Paper` marked `table-card` (`withBorder`, `radius="md"`, `overflow: hidden` so
the table is clipped to the rounded corners), and the horizontal scroller stays inside it as
`.table-wrap`.

| Property           | Value                          |
| ------------------ | ------------------------------ |
| Surface            | `Paper withBorder radius="md"` |
| Vertical spacing   | `sm` (12px)                    |
| Horizontal spacing | `md` (16px)                    |
| Row hover          | `highlightOnHover`             |
| Sticky header      | on                             |
| Checkbox size      | `xs` (16px)                    |
| Checkbox column    | `48px`                         |

Selected rows keep the 6% primary tint; the inline style wins over Mantine's hover colour so a
selected row does not change appearance when the pointer is over it.

## Headers

Column headers are 12px, uppercase, `dimmed`, and weight 600. The source text stays title case, so
the accessible name and the E2E `columnheader` lookups read "Game", "Installed", "Playtime" and so
on; CSS owns the casing, exactly as the sidebar section headings do.

Sortable headers are an `UnstyledButton` with the label and a 12px `IconArrowUp` 4px apart; a
descending sort flips the icon. The button's accessible name is still `Sort by <label>` plus the
pending direction, and the `th` keeps `aria-sort`.

## Out of scope

- **The "developer · ownership" subtitle.** `GameSummary` carries no `developers` field, so the
  prototype's two-line subtitle would need a contract change. The row keeps the name and the
  ownership line it has today.
- **Column set and sorting.** T5c changes density, not which columns exist or how they sort.
  [Content parity](content-parity.md) owns the cell content and keeps the four sortable columns.

## Deliberate deviations

- **The sort arrow is an icon.** The prototype's header draws an `IconArrowUp` next to the label, so
  the text `↑` became a 12px icon with the same 4px gap; a descending sort rotates it 180°. The
  button's accessible name is unchanged.
- **16px checkboxes.** The prototype's `size="xs"` resolves to 16px, below WCAG 2.5.8's 24px
  minimum. The spacing exception covers it: each checkbox sits at least 24px clear of the next
  target, and axe reports no violation at either viewport width. The ticket asks for the prototype's
  size, so the smaller control is deliberate; revisit if a row ever adds a target beside it.

## End-to-end coverage

`tests/e2e/table-parity.spec.ts` pins the Paper surface and its radius token, the cell padding, the
hover attribute, the 16px checkboxes, and the header typography. Each expected value is resolved from
the theme token it claims to test, so a palette or spacing change moves the assertion with it.
