import { expect, test } from "@playwright/test";
import {
  blockExternalRequests,
  expectLayoutSwitch,
  startTestApp,
  type TestApp,
} from "./fixture.ts";

/**
 * Shell chrome parity (#88): the sidebar and top bar draw every icon from
 * @tabler/icons-react, and the sidebar uses the mockup's compact row and
 * section metrics.
 */

let app: TestApp;

test.beforeAll(async () => {
  app = await startTestApp({ games: 3 });
  const response = await fetch(`${app.url}api/smart-collections`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Shell fixture", rules: [] }),
  });
  if (!response.ok) {
    throw new Error(`Smart Collection seed failed: ${response.status} ${await response.text()}`);
  }
});

test.afterAll(async () => {
  await app?.close();
});

test.beforeEach(async ({ context }) => {
  await blockExternalRequests(context);
});

const TEXT_GLYPHS = /[▤✓✦🔒⌕▦☰↑↓×+●]/u;

test("the shell renders icons instead of text glyphs and names its controls with visible labels", async ({
  page,
}) => {
  await page.goto(app.url);
  await expect(page.locator(".game-card").first()).toBeVisible();

  expect(await page.locator("#sidebar").innerText()).not.toMatch(TEXT_GLYPHS);
  expect(await page.locator(".topbar").innerText()).not.toMatch(TEXT_GLYPHS);
  // innerHTML also covers attributes such as aria-label, so a glyph cannot
  // creep back in through an accessible name.
  expect(await page.locator("#sidebar").innerHTML()).not.toMatch(TEXT_GLYPHS);
  expect(await page.locator(".topbar").innerHTML()).not.toMatch(TEXT_GLYPHS);

  // Brand, rows, section actions, and the status-card action all use the icon
  // package. The close control is hidden on desktop but stays in the DOM.
  await expect(page.locator(".brand > :first-child svg")).toHaveCount(1);
  await expect(page.locator(".brand .sidebar-close svg")).toHaveCount(1);
  await expect(page.getByRole("link", { name: "New Smart Collection" }).locator("svg")).toHaveCount(
    1,
  );
  await expect(page.locator('#sidebar .side-item[href^="/smart/"] svg')).toHaveCount(1);
  await expect(page.locator('.side-item[href="/"] svg')).toHaveCount(1);
  await expect(page.locator('.side-item[href="/installed"] svg')).toHaveCount(1);
  // Favorites plus the three dynamic Collections in the fixture.
  await expect(page.locator('#sidebar a[href^="/steam/"] svg')).toHaveCount(4);
  await expect(page.locator("#steam-heading").locator("..").locator("svg")).toHaveCount(1);
  await expect(
    page.locator(".status-card").getByRole("button", { name: "Fetch" }).locator("svg"),
  ).toHaveCount(1);

  // Top-bar controls keep their names while their glyphs become icons.
  await expect(page.locator(".mobile-menu svg")).toHaveCount(1);
  await expect(page.locator(".search-wrap svg")).toHaveCount(1);
  await expect(page.getByRole("combobox", { name: "Sort by" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sort ascending" }).locator("svg")).toHaveCount(1);
  // The layout switch is a segmented radio group (#76): the icons live in the
  // labels and each segment keeps an accessible name.
  await expectLayoutSwitch(page, "grid");
  await expect(page.getByRole("radiogroup", { name: "Layout" }).locator("svg")).toHaveCount(2);
  await expect(page.locator(".toggle-button")).toHaveCount(1);
  // The check glyph became an icon; the accessible name matches the visible
  // label rather than retaining the old symbol.
  await expect(page.locator(".toggle-button")).toHaveAccessibleName("Installed");
  await expect(page.locator(".toggle-button").locator("svg")).toHaveCount(1);
  await expect(page.getByRole("link", { name: "New collection" })).toHaveAccessibleName(
    "New collection",
  );
  await expect(page.getByRole("link", { name: "New collection" }).locator("svg")).toHaveCount(1);
  // §7.7 names Fetch the primary action, so it keeps the filled slot; New
  // collection stays reachable beside it (#90).
  await expect(page.locator(".topbar").getByRole("button", { name: "Fetch" })).toHaveClass(
    /primary/,
  );
  await expect(page.getByRole("link", { name: "New collection" })).not.toHaveClass(/primary/);
  await expect(
    page.locator(".topbar").getByRole("button", { name: "Fetch" }).locator("svg"),
  ).toHaveCount(1);

  const search = page.getByRole("searchbox", { name: "Search game names" });
  await search.fill("portal");
  await expect(page.getByRole("button", { name: "Clear search" }).locator("svg")).toHaveCount(1);
});

test("the top bar matches the mockup's header height, padding, control sizing, and layout switch", async ({
  page,
}) => {
  await page.goto(app.url);
  await expect(page.locator(".game-card").first()).toBeVisible();

  const topbar = page.locator(".topbar");
  await expect(topbar).toHaveCSS("min-height", "80px");
  await expect(topbar).toHaveCSS("height", "80px");
  await expect(topbar).toHaveCSS("padding-left", "20px");
  await expect(topbar).toHaveCSS("padding-right", "20px");

  // The prototype caps the search at 250px. It is the one control that yields
  // width when the row is tight, so a fallback font that measures text wider
  // (DejaVu Sans on the CI runner) leaves it a little under the cap rather
  // than pushing the tools onto a second row.
  const search = page.getByRole("searchbox", { name: "Search game names" });
  await expect(page.locator(".search-wrap")).toHaveCSS("max-width", "250px");
  const searchWidth = await search.evaluate((element) => element.getBoundingClientRect().width);
  expect(searchWidth).toBeLessThanOrEqual(250);
  expect(searchWidth).toBeGreaterThanOrEqual(180);

  // All tools share one row: their centres line up even though the controls
  // have different heights.
  const toolRows = await page.locator(".topbar-tools").evaluate((element) => {
    const centres = new Set(
      Array.from(element.children).map((child) => {
        const rect = child.getBoundingClientRect();
        return Math.round(rect.top + rect.height / 2);
      }),
    );
    return centres.size;
  });
  expect(toolRows).toBe(1);
  // The sort control sizes to its longest option label. The prototype's 110px
  // fits its shorter labels, but not this app's "Release year" or "Metacritic".
  const sortSelect = page.getByRole("combobox", { name: "Sort by" });
  const sortFit = await sortSelect.evaluate((element) => {
    const select = element as HTMLSelectElement;
    const style = getComputedStyle(select);
    const context = document.createElement("canvas").getContext("2d");
    if (context === null) {
      throw new Error("Canvas 2D is unavailable");
    }
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return {
      available:
        select.clientWidth -
        Number.parseFloat(style.paddingInlineStart) -
        Number.parseFloat(style.paddingInlineEnd),
      widest: Math.max(
        ...Array.from(select.options, (option) => context.measureText(option.text).width),
      ),
    };
  });
  expect(sortFit.available).toBeGreaterThanOrEqual(sortFit.widest);

  // The widest label fixes the width, so switching the sort never resizes it.
  const selectWidth = () =>
    page.locator(".select-wrap").evaluate((wrapper) => wrapper.getBoundingClientRect().width);
  const initialSortWidth = await selectWidth();
  await sortSelect.selectOption("lastPlayed");
  expect(await selectWidth()).toBe(initialSortWidth);

  // The layout switch is the prototype's icon segmented control: a radio group
  // with checked state instead of two aria-pressed buttons.
  await expectLayoutSwitch(page, "grid");
  const layout = page.getByRole("radiogroup", { name: "Layout" });
  // Each segment carries its icon; the icons live in the labels, so they are
  // counted on the group rather than on the visually hidden radio inputs.
  await expect(layout.locator("svg")).toHaveCount(2);

  // Arrow keys move the selection, as a radio group does.
  await layout.getByRole("radio", { name: "Grid view" }).focus();
  await page.keyboard.press("ArrowRight");
  await expectLayoutSwitch(page, "table");
  await expect(page.locator(".game-table")).toBeVisible();

  // A pointer click goes through the segment's label, so the label/input
  // wiring is covered too, not just the keyboard path.
  await layout.locator("label").filter({ hasText: "Grid view" }).click();
  await expectLayoutSwitch(page, "grid");
  await expect(page.locator(".game-table")).toHaveCount(0);
});

test("the header height, padding, and controls reflow on narrow screens", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 900 });
  await page.goto(app.url);
  await expect(page.locator(".game-card").first()).toBeVisible();

  // The bar keeps its 80px floor and flat 20px inset; the search takes the
  // flexible width the prototype reserves for it.
  await expect(page.locator(".topbar")).toHaveCSS("min-height", "80px");
  await expect(page.locator(".topbar")).toHaveCSS("padding-left", "20px");
  await expect(page.getByRole("searchbox", { name: "Search game names" })).toBeVisible();
  // The sort and layout controls are dropped below 460px, as before.
  await expect(page.getByRole("combobox", { name: "Sort by" })).toBeHidden();
  await expect(page.getByRole("radiogroup", { name: "Layout" })).toBeHidden();
});

test("the sidebar matches the mockup's row, section, brand, and type metrics", async ({ page }) => {
  await page.goto(app.url);
  await expect(page.locator(".game-card").first()).toBeVisible();

  const row = page.locator(".side-item").first();
  await expect(row).toHaveCSS("display", "grid");
  await expect(row).toHaveCSS("gap", "9px");
  await expect(row).toHaveCSS("padding", "7px 8px");
  await expect(row).toHaveCSS("border-radius", "6px");
  const columns = await row.evaluate((element) => getComputedStyle(element).gridTemplateColumns);
  expect(columns.split(" ")[0]).toBe("18px");

  // 8px horizontal and 4px vertical section padding.
  await expect(page.locator("#sidebar nav")).toHaveCSS("padding", "4px 8px");
  await expect(page.locator('#sidebar section[aria-labelledby="smart-heading"]')).toHaveCSS(
    "padding",
    "4px 8px",
  );
  await expect(page.locator('#sidebar section[aria-labelledby="steam-heading"]')).toHaveCSS(
    "padding",
    "4px 8px",
  );

  // Title-case source headings and normal-text counts.
  await expect(page.locator("#smart-heading")).toHaveText("Smart Collections");
  await expect(page.locator("#steam-heading")).toHaveText("Steam Collections");
  const countFont = await page
    .locator('.side-item > [data-position="right"]')
    .first()
    .evaluate((element) => getComputedStyle(element).fontFamily);
  expect(countFont.toLowerCase()).not.toContain("mono");

  // A 34px cat mark with the large wordmark and the real version badge.
  await expect(page.locator(".brand > :first-child")).toHaveCSS("width", "34px");
  // Group writes its gap as a CSS variable through the CSSOM, which CSP does
  // not govern; pin the computed spacing under the real security header.
  await expect(page.locator("#sidebar .brand")).toHaveCSS("gap", "12px");
  const wordmark = page.locator(".brand").getByText("game-cat", { exact: true });
  await expect(wordmark).toHaveCSS("font-size", "18px");
  await expect(page.locator(".brand .mantine-Badge-root")).toHaveText(/^v\d+\.\d+\.\d+$/);
});
