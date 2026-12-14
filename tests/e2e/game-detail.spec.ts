import { expect, test } from "@playwright/test";
import { blockExternalRequests, seedZeroReviews, startTestApp, type TestApp } from "./fixture.ts";

let app: TestApp;

test.beforeAll(async () => {
  app = await startTestApp({ games: 130 });
  app.seedDetail(620);
  seedZeroReviews(app);
});

test.afterAll(async () => {
  await app?.close();
});

test.beforeEach(async ({ context }) => {
  await blockExternalRequests(context);
});

test("a deep link opens the detail dialog over the Library with every documented field", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(`${app.url}games/620`);

  const dialog = page.locator('[role="dialog"].detail-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.locator(".game-grid").first()).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Portal 2" })).toBeVisible();
  await expect(dialog.getByText("Installed", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Local only", { exact: true }).first()).toBeVisible();
  await expect(dialog.getByText("10 h 12 m")).toBeVisible();
  await expect(dialog.getByText("612 minutes")).toBeVisible();
  await expect(dialog.getByText("Apr 18, 2011")).toBeVisible();
  await expect(dialog.getByText("95", { exact: true })).toBeVisible();
  await expect(dialog.getByText("98%", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Overwhelmingly Positive")).toBeVisible();
  await expect(dialog.getByText("1,000", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Steam user reviews")).toBeVisible();
  await expect(dialog.getByText("Windows, macOS")).toBeVisible();
  await expect(dialog.getByText("Action", { exact: true }).first()).toBeVisible();
  await expect(dialog.getByText("Single-player", { exact: true }).first()).toBeVisible();
  await expect(dialog.getByText("Valve", { exact: true }).first()).toBeVisible();
  await expect(dialog.locator(".tag-chip").filter({ hasText: "Puzzle" })).toContainText("31,415");
  await expect(dialog.getByText("Favorites", { exact: true })).toBeVisible();
  // Dynamic Collections appear alongside static ones without raw filter data.
  await expect(dialog.getByText("Ready picks", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Empty picks", { exact: true })).toHaveCount(0);
  await expect(dialog.getByText("Store tags", { exact: true })).toHaveCount(0);
  await expect(dialog.getByText("13.2 GB")).toBeVisible();
  await expect(dialog.getByText(/Tags:.*ok/)).toBeVisible();
  await expect(dialog.getByText(/Storefront:.*ok/)).toBeVisible();
  await expect(dialog.getByText(/Reviews:.*ok/)).toBeVisible();

  const store = dialog.getByRole("link", { name: "View on Steam Store" });
  await expect(store).toHaveAttribute("href", "https://store.steampowered.com/app/620/");

  const launch = dialog.getByRole("link", { name: "Launch" });
  await expect(launch).toHaveAttribute("href", "steam://rungameid/620");
  await launch.click();
  await expect(page.getByText("Opening Steam…")).toBeVisible();
  expect(pageErrors).toEqual([]);

  const focusInside = await page.evaluate(() => {
    const dialogElement = document.querySelector('[role="dialog"].detail-dialog');
    return dialogElement?.contains(document.activeElement) ?? false;
  });
  expect(focusInside).toBe(true);

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator(".game-grid").first()).toBeVisible();
});

test("the detail panel is a 470px Drawer pinned to the right edge", async ({ page }) => {
  await page.goto(`${app.url}games/620`);
  const dialog = page.locator('[role="dialog"].detail-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveClass(/mantine-Drawer-content/);

  const metrics = await dialog.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const outer = (element.parentElement ?? element).getBoundingClientRect();
    const body = element.querySelector(".mantine-Drawer-body");
    return {
      width: box.width,
      right: box.right,
      outerRight: outer.right,
      outerWidth: outer.width,
      viewport: window.innerWidth,
      body: getComputedStyle(body ?? element).padding,
    };
  });
  // The prototype's `size={470}`, docked to the right edge of the drawer root.
  expect(metrics.width).toBe(470);
  expect(metrics.right).toBe(metrics.outerRight);
  // The root spans the viewport, so the panel cannot float away from the edge.
  expect(metrics.outerWidth).toBeGreaterThan(metrics.viewport - 20);
  // The panel owns its padding; the Drawer body adds none.
  expect(metrics.body).toBe("0px");
});

test("the detail content follows the mockup's banner, shared stat grid, and action row", async ({
  page,
}) => {
  await page.goto(`${app.url}games/620`);
  const dialog = page.locator('[role="dialog"].detail-dialog');
  await expect(dialog).toBeVisible();

  const banner = dialog.locator(".detail-banner");
  const bannerBox = await banner.boundingBox();
  const titleBox = await dialog.getByRole("heading", { name: "Portal 2" }).boundingBox();
  expect(bannerBox?.height).toBeCloseTo(120, 0);
  // The title sits below the banner instead of over the art.
  expect(titleBox?.y ?? 0).toBeGreaterThanOrEqual((bannerBox?.y ?? 0) + (bannerBox?.height ?? 0));
  const radius = await banner.evaluate((element) => {
    const probe = document.createElement("div");
    probe.style.borderRadius = "var(--mantine-radius-md)";
    document.body.append(probe);
    const value = getComputedStyle(probe).borderRadius;
    probe.remove();
    return value;
  });
  await expect(banner).toHaveCSS("border-radius", radius);

  // One shared-border grid: 1px dividers from the grid background, and each
  // cell owns its hint line.
  const grid = dialog.locator(".stat-grid");
  await expect(grid).toHaveCSS("border-top-width", "1px");
  await expect(grid).toHaveCSS("gap", "1px");
  const cells = grid.locator(".stat-cell");
  await expect(cells).toHaveCount(8);
  await expect(cells.first()).toHaveCSS("padding", "6px 10px");
  await expect(grid).toContainText("Review count");
  await expect(grid).toContainText("Ownership");
  await expect(grid).toContainText("Local evidence only");

  // Genres and Storefront Categories share one chip row.
  await expect(
    dialog.getByRole("heading", { name: "Genres and Storefront Categories" }),
  ).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Genres", exact: true })).toHaveCount(0);

  // The launch note is an info Alert, not a yellow text bar.
  const note = dialog.locator(".detail-launch-note");
  await expect(note).toHaveClass(/mantine-Alert-root/);
  await expect(note.locator("svg")).toHaveCount(1);

  // Select toggles the current view's selection without closing the drawer.
  // Its name stays "Select" so aria-pressed is the one state carrier.
  const select = dialog.getByRole("button", { name: "Select", exact: true });
  await expect(select).toHaveAttribute("aria-pressed", "false");
  await select.click();
  await expect(select).toHaveAttribute("aria-pressed", "true");
  await expect(select.locator("svg")).toHaveCount(1);
  await expect(page.locator(".selection-count")).toHaveText("1 selected");

  await expect(dialog.getByRole("link", { name: "View on Steam Store" })).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Launch" })).toBeVisible();
});

test("the dialog locks page scroll through the static stylesheet and releases it on close", async ({
  page,
}) => {
  await page.goto(app.url);
  const body = page.locator("body");
  const shellWidth = await page.locator(".app").evaluate((shell) => shell.clientWidth);
  await expect(body).not.toHaveClass(/is-scroll-locked/);
  // The reserved gutter keeps the shell from widening when the lock removes
  // the scrollbar.
  await expect(page.locator("html")).toHaveCSS("scrollbar-gutter", "stable");

  // Prove a real wheel scrolls this page before the lock, so the locked
  // assertion below is not vacuous.
  await page.mouse.move(400, 400);
  await page.mouse.wheel(0, 1200);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

  await page.locator(".game-card .card-open").first().click();
  const dialog = page.locator('[role="dialog"].detail-dialog');
  await expect(dialog).toBeVisible();
  await expect(body).toHaveClass(/is-scroll-locked/);
  await expect(body).toHaveCSS("overflow", "hidden");
  expect(await page.locator(".app").evaluate((shell) => shell.clientWidth)).toBe(shellWidth);

  // A wheel over the page background must not move the document while locked.
  const lockedScroll = await page.evaluate(() => window.scrollY);
  await page.mouse.move(400, 400);
  await page.mouse.wheel(0, 1200);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  expect(await page.evaluate(() => window.scrollY)).toBe(lockedScroll);

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(body).not.toHaveClass(/is-scroll-locked/);
  await expect(body).toHaveCSS("overflow", "visible");

  // The same wheel scrolls again once the dialog releases the lock.
  await page.mouse.move(400, 400);
  await page.mouse.wheel(0, 1200);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(lockedScroll);
});

test("closing restores focus to the card that opened the dialog", async ({ page }) => {
  await page.goto(app.url);
  const card = page.locator(".game-card .card-open").first();
  await card.focus();
  await card.press("Enter");

  const dialog = page.locator('[role="dialog"].detail-dialog');
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");

  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".game-card .card-open").first()).toBeFocused();
});

test("clicking outside the dialog closes it and restores focus", async ({ page }) => {
  await page.goto(app.url);
  const card = page.locator(".game-card .card-open").first();
  await card.focus();
  await card.press("Enter");

  const dialog = page.locator('[role="dialog"].detail-dialog');
  await expect(dialog).toBeVisible();
  await page.mouse.click(4, 4);

  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".game-card .card-open").first()).toBeFocused();
});

test("Game detail shows dynamic Collections containing the Game and omits the rest", async ({
  page,
}) => {
  await page.goto(`${app.url}games/570`);
  const dialog = page.locator('[role="dialog"].detail-dialog');
  await expect(dialog).toBeVisible();

  await expect(dialog.getByRole("heading", { name: "Steam Collections" })).toBeVisible();
  // Unplayed picks: play-state membership. Ready picks: installed membership.
  await expect(dialog.getByText("Unplayed picks", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Favorites", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Ready picks", { exact: true })).toHaveCount(0);
  // Only an unapplied criterion resolves to no members.
  await expect(dialog.getByText("Empty picks", { exact: true })).toHaveCount(0);
  const dialogText = (await dialog.textContent()) ?? "";
  expect(dialogText).not.toContain("Store tags");
  expect(dialogText).not.toContain("filterGroups");
  expect(dialogText).not.toContain("nFormatVersion");
});

test("Launch is disabled for a Game that is not installed", async ({ page }) => {
  await page.goto(`${app.url}games/570`);
  const dialog = page.locator('[role="dialog"].detail-dialog');
  await expect(dialog).toBeVisible();

  const launch = dialog.getByRole("button", { name: "Launch" });
  await expect(launch).toBeDisabled();
  await expect(launch).toHaveAttribute("title", "Install the game in Steam to launch it.");
  await expect(dialog.getByText("No user reviews", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Not available on the store")).toBeVisible();
});

test("missing detail fields use the documented copy", async ({ page }) => {
  await page.goto(`${app.url}games/730`);
  const dialog = page.locator('[role="dialog"].detail-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("No tags yet")).toBeVisible();
  await expect(dialog.getByText("Reviews unavailable", { exact: true })).toBeVisible();
  await expect(dialog.getByText("—").first()).toBeVisible();
});

test("an unknown Game shows Not found with a way back to the Library", async ({ page }) => {
  await page.goto(`${app.url}games/999999`);
  const dialog = page.locator('[role="dialog"].detail-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Not found" })).toBeVisible();
  await dialog.getByRole("link", { name: "Back to Library" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
});

test("HLTB is read-only: the detail shows the section and no entry controls", async ({ page }) => {
  await page.goto(`${app.url}games/620`);
  const dialog = page.locator('[role="dialog"].detail-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: /how long to beat/i })).toBeVisible();
  await expect(dialog.getByText(/Times from How Long To Beat/)).toBeVisible();
  await expect(
    dialog.getByRole("link", { name: "Open on How Long To Beat (Portal 2)" }),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: /HLTB times/ })).toHaveCount(0);
  await expect(dialog.getByRole("textbox", { name: /HLTB link/ })).toHaveCount(0);
});
