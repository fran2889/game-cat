# Detail drawer

Issue [#76](https://github.com/fran2889/steam-cat/issues/76) (T5a) moves the Game detail from a
right-side `Modal` with custom positioning CSS to the prototype's `Drawer position="right"
size={470}`. The v1 specification leaves component appearance to Mantine:
[§7.10](../specs/steam-cat-v1.md#710-visual-reference) says surfaces, colour tokens, spacing, and
branding are not contractual. This note records the container decisions so a future change is
deliberate rather than accidental.

## Container

| Property   | Value                                                          |
| ---------- | -------------------------------------------------------------- |
| Component  | `Drawer.Root` + `Drawer.Overlay` + `Drawer.Content`/`Body`     |
| Position   | `right`                                                        |
| Size       | `470` px (clamped by the drawer's own `max-width` under 470px) |
| Body       | `padding: 0`; the panel owns its own insets                    |
| Overlay    | `backgroundOpacity: 0.55`, `blur: 0`                           |
| Close      | In-panel `ActionIcon` with the "Close game detail" name        |
| Transition | `duration: 0`                                                  |

The previous implementation pushed the `Modal` to the right edge with an inline `styles` override for
its `inner` and `content` slots (padding, alignment, flex, width, max-width, margins, radius). Those
are gone: `position="right"` and `size` are the Drawer's own props, so the positioning CSS has no
replacement.

The panel keeps a `padding: 0` body and its per-section insets rather than the prototype's
`padding="sm"`, so the content the ticket says to preserve does not reflow.

## Deliberate deviations

- **The overlay copies the prototype.** `backgroundOpacity: 0.55` and `blur: 0` match the
  prototype's `overlayProps`; the old `Modal` used Mantine's defaults.
- **The close control is an icon.** The prototype gets Mantine's `Drawer.CloseButton`. This panel
  already owns its close affordance (it floats over the banner), so its glyph became an 18px `IconX`
  in the same `ActionIcon`, matching the shell's Tabler vocabulary (#88). The accessible name
  "Close game detail" and the content below it are unchanged.

## Behaviour kept on purpose

- **Focus trap, Escape, and overlay dismissal** come from Mantine's `ModalBase`, which the Drawer
  wraps. The E2E suite pins all three (`tests/e2e/game-detail.spec.ts`,
  `tests/e2e/a11y-keyboard.spec.ts`).
- **Focus restoration is explicit.** Closing navigates and unmounts the drawer in the same render,
  so `GameDetailDialog` captures the opener and restores focus on unmount instead of relying on
  `returnFocus`, which is off.
- **The scroll lock stays static.** `lockScroll` remains `false`; the component toggles
  `body.is-scroll-locked` through `styles.css`, and `scrollbar-gutter: stable` reserves the space the
  scrollbar gives up (#96). The Drawer does not reintroduce react-remove-scroll's runtime sheet.
- **The content changed in #90, not here.** The container kept the fields it had when #76 landed.
  [Content parity](content-parity.md) then moved the banner, stat grid, actions, and launch note to
  the mockup's composition while preserving launch, tag votes, Metadata statuses, and Steam
  Collections.

## End-to-end coverage

`tests/e2e/game-detail.spec.ts` adds a container test that pins the 470px width, the docked right
edge, and the zero-padding body alongside the existing field, scroll-lock, focus, and dismissal
checks.
