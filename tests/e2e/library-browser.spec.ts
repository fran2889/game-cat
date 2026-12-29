import { expect, test } from "@playwright/test";
import { blockExternalRequests, selectTableLayout, startTestApp, type TestApp } from "./fixture.ts";

let app: TestApp;

test.beforeAll(async () => {
  app = await startTestApp({ games: 130 });
  app.seedDetail(620);
});

test.afterAll(async () => {
  await app?.close();
});

test.beforeEach(async ({ context }) => {
  await blockExternalRequests(context);
});

test("grid is the default and the layout persists per view kind", async ({ page }) => {
  await page.goto(app.url);
  await expect(page.locator(".game-grid .game-card")).toHaveCount(60);
  await expect(page.locator(".game-table")).toHaveCount(0);

  await selectTableLayout(page);
  await expect(page.locator(".game-table")).toBeVisible();
  await expect(page.locator(".game-card")).toHaveCount(0);
  expect(
    await page.evaluate(() => window.localStorage.getItem("steam-cat.layout.v1.library")),
  ).toBe("table");

  await page.reload();
  await expect(page.locator(".game-table")).toBeVisible();

  await page
    .locator("#sidebar")
    .getByRole("link", { name: /Installed/ })
    .click();
  await expect(page).toHaveURL(/\/installed$/);
  await expect(page.locator(".game-grid .game-card").first()).toBeVisible();
  await expect(page.locator(".game-table")).toHaveCount(0);

  await selectTableLayout(page);
  await expect(page.locator(".game-table")).toBeVisible();

  await page.getByRole("link", { name: "All games" }).click();
  await expect(page.locator(".game-table")).toBeVisible();
});

test("grid cards show the documented badges, ownership, tags, and cover fallback", async ({
  page,
}) => {
  const coverRequests: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "image") {
      coverRequests.push(request.url());
    }
  });

  await page.goto(app.url);
  await page.getByRole("searchbox", { name: "Search game names" }).fill("portal");
  const card = page.locator(".game-card");
  await expect(card).toHaveCount(1);
  await expect(card.locator(".pill-installed")).toHaveText(/Installed/);
  await expect(card.locator(".review-pill")).toHaveText(/^98%/);
  await expect(card.locator(".game-tags")).toHaveText("Puzzle · Co-op");
  await expect(card.locator(".ownership-flag")).toHaveText("Local only");
  await expect(card.locator(".game-cover-fallback")).toHaveText("P2");

  // The grid asks for the portrait capsule, not the landscape header.
  await expect
    .poll(() => coverRequests.some((url) => url.includes("/620/library_600x900.jpg")))
    .toBe(true);

  // Capsules are not universal, so a failed one retries the header first.
  await expect.poll(() => coverRequests.some((url) => url.includes("/620/header.jpg"))).toBe(true);

  // The portrait capsule runs flush to the card edge, so the card itself has
  // no padding and the cover keeps the 2/3 library-capsule ratio.
  await expect(card).toHaveCSS("padding", "0px");
  const cover = card.locator(".game-cover-wrap");
  await expect(cover).toHaveCSS("aspect-ratio", "2 / 3");
  const cardBox = await card.boundingBox();
  const coverBox = await cover.boundingBox();
  expect(cardBox).not.toBeNull();
  expect(coverBox).not.toBeNull();
  expect(coverBox?.width).toBeCloseTo((cardBox?.width ?? 0) - 2, 0);

  // Status-only lines are gone; tag names remain.
  await expect(card.locator(".game-review")).toHaveCount(0);
  await expect(card.locator(".tag-status")).toHaveCount(0);
});

test("the grid is denser than Mantine's default and keeps six fluid tracks at 1280px", async ({
  page,
}) => {
  await page.goto(app.url);
  await expect(page.locator(".game-grid .game-card")).toHaveCount(60);

  // Assert the structure the user sees, not the prototype's exact pixels: v1
  // §7.10 leaves component appearance to Mantine. The prototype density should
  // still produce six equal fluid tracks that fill the content box.
  const grid = page.locator(".game-grid").first();
  const measured = await grid.evaluate((element) => {
    const computed = getComputedStyle(element);
    return {
      tracks: computed.gridTemplateColumns.split(" ").map((track) => Number.parseFloat(track)),
      gap: Number.parseFloat(computed.gap),
      width: element.clientWidth,
    };
  });
  expect(measured.tracks).toHaveLength(6);
  const firstTrack = measured.tracks[0] ?? 0;
  for (const track of measured.tracks) {
    expect(track).toBeCloseTo(firstTrack, 1);
  }
  const used = measured.tracks.reduce((sum, track) => sum + track, 0) + measured.gap * 5;
  expect(used).toBeCloseTo(measured.width, 0);

  const card = page.locator(".game-card").first();
  const type = await card.evaluate((element) => {
    const size = (selector: string) =>
      Number.parseFloat(getComputedStyle(element.querySelector(selector) as Element).fontSize);
    const body = element.querySelector(".card-body") as Element;
    return {
      title: size("h3"),
      meta: size(".game-meta span"),
      tags: size(".game-tags"),
      paddingRight: Number.parseFloat(getComputedStyle(body).paddingRight),
    };
  });
  // A clear hierarchy, all below Mantine's default card type, and enough right
  // padding for the floating select checkbox.
  expect(type.title).toBeLessThan(14);
  expect(type.title).toBeGreaterThan(type.meta);
  expect(type.meta).toBeGreaterThan(type.tags);
  expect(type.paddingRight).toBeGreaterThanOrEqual(30);
});

test("Installed is filled without a dot and ownership is inline text", async ({ page }) => {
  await page.goto(app.url);
  await page.getByRole("searchbox", { name: "Search game names" }).fill("portal");
  const card = page.locator(".game-card");
  await expect(card).toHaveCount(1);

  // The text is already covered by the badge test above; assert only the new
  // treatment here.
  const installed = card.locator(".pill-installed");
  await expect(installed.locator('[aria-hidden="true"]')).toHaveCount(0);
  const background = await installed.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  expect(background).not.toBe("rgba(0, 0, 0, 0)");

  const ownership = card.locator(".ownership-flag");
  await expect(ownership).toHaveCSS("border-top-width", "0px");
});

test("hovering a grid card lifts it and strengthens its border", async ({ page }) => {
  await page.goto(app.url);
  const card = page.locator(".game-card").first();
  const restingBorder = await card.evaluate((element) => getComputedStyle(element).borderTopColor);

  await card.hover();
  // The prototype's stronger border, emitted by the theme as #3b4352.
  await expect
    .poll(() => card.evaluate((element) => getComputedStyle(element).borderTopColor))
    .not.toBe(restingBorder);
  await expect(card).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, -1)");
});

test("the review badge keeps the tier and count in its tooltip", async ({ page }) => {
  await page.goto(app.url);
  await page.getByRole("searchbox", { name: "Search game names" }).fill("portal");
  const card = page.locator(".game-card");
  await expect(card).toHaveCount(1);
  const badge = card.locator(".review-pill");
  await expect(badge).toHaveText(/^98%/);
  await expect(badge).toHaveAttribute("title", "Overwhelmingly Positive · 1,000 reviews");
  // The title is hover-only; the tier and count must still reach the link name.
  await expect(card.locator(".card-open")).toHaveAccessibleName(
    /Overwhelmingly Positive · 1,000 reviews/,
  );
  await expect(card.locator(".game-review")).toHaveCount(0);
});

test("an unknown stored layout falls back to grid", async ({ page }) => {
  await page.goto(app.url);
  await page.evaluate(() => {
    window.localStorage.setItem("steam-cat.layout.v1.library", "masonry");
  });
  await page.reload();
  await expect(page.locator(".game-grid .game-card").first()).toBeVisible();
  await expect(page.locator(".game-table")).toHaveCount(0);
});

test("the table has the documented columns, sortable headers, and null cells", async ({ page }) => {
  await page.goto(app.url);
  await selectTableLayout(page);

  const headers = page.locator(".game-table thead th");
  await expect(headers).toHaveCount(9);
  for (const label of [
    "Game",
    "Installed",
    "Playtime",
    "Last played",
    "HLTB main",
    "Review",
    "Released",
    "Tags",
  ]) {
    await expect(page.getByRole("columnheader", { name: new RegExp(label) })).toBeVisible();
  }

  const gameHeader = page.getByRole("columnheader", { name: /Game/ });
  const installedHeader = page.getByRole("columnheader", { name: "Installed" });
  const playtimeHeader = page.getByRole("columnheader", { name: /Playtime/ });
  await expect(gameHeader).toHaveAttribute("aria-sort", "ascending");
  await expect(installedHeader).not.toHaveAttribute("aria-sort");

  await playtimeHeader.getByRole("button", { name: /Sort by Playtime/ }).click();
  await expect(playtimeHeader).toHaveAttribute("aria-sort", "ascending");
  await expect(gameHeader).toHaveAttribute("aria-sort", "none");
  await playtimeHeader.getByRole("button", { name: /Sort by Playtime/ }).click();
  await expect(playtimeHeader).toHaveAttribute("aria-sort", "descending");

  await page.getByRole("combobox", { name: "Sort by" }).selectOption("name");
  await page.getByRole("button", { name: "Sort descending" }).click();
  await expect(gameHeader).toHaveAttribute("aria-sort", "ascending");

  await page.getByRole("searchbox", { name: "Search game names" }).fill("Dota");
  const dotaRow = page.locator(".game-table tbody tr", { hasText: "Dota 2" });
  await expect(dotaRow.locator("td").nth(4)).toHaveText("—");
  await expect(dotaRow.locator("td").nth(7)).toHaveText("—");

  await page.getByRole("searchbox", { name: "Search game names" }).fill("Portal");
  const portalRow = page.locator(".game-table tbody tr", { hasText: "Portal 2" });
  await expect(portalRow.locator("td").nth(4)).toHaveText(/(days|mo|yr) ago/);
  const reviewCell = portalRow.locator("td").nth(6);
  await expect(reviewCell.locator(".review-score")).toHaveText("98%");
  await expect(reviewCell.locator(".review-score")).toHaveAttribute(
    "title",
    "98% · Overwhelmingly Positive · 1,000 reviews",
  );
  await expect(portalRow.locator("td").nth(7)).toHaveText("2011");

  await page.getByRole("combobox", { name: "Sort by" }).selectOption("metacritic");
  await expect(gameHeader).toHaveAttribute("aria-sort", "none");
});

test("table rows use a 30x40 initials tile instead of squeezing the header art", async ({
  page,
}) => {
  const coverRequests: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "image") {
      coverRequests.push(request.url());
    }
  });

  await page.goto(app.url);
  await page.getByRole("searchbox", { name: "Search game names" }).fill("portal");
  await expect(page.locator(".game-card")).toHaveCount(1);
  // The grid's cover is lazy, so its capsule (and the header fallback after the
  // blocked capsule) can land at any point. Wait for both before resetting;
  // otherwise the reset races the grid and counts its requests as the table's.
  await expect
    .poll(() => coverRequests.some((url) => url.includes("/620/library_600x900.jpg")))
    .toBe(true);
  await expect.poll(() => coverRequests.some((url) => url.includes("/620/header.jpg"))).toBe(true);
  coverRequests.length = 0;
  await selectTableLayout(page);
  const thumb = page.locator(".game-table .table-thumb");
  await expect(thumb).toHaveCount(1);
  await expect(thumb).toHaveText("P2");
  const box = await thumb.boundingBox();
  expect(Math.round(box?.width ?? 0)).toBe(30);
  expect(Math.round(box?.height ?? 0)).toBe(40);
  // No per-row image: the tile is the initials fallback on its own, so the
  // table renders no `<img>` and makes no cover request.
  await expect(page.locator(".game-table img")).toHaveCount(0);
  expect(coverRequests).toEqual([]);
});

test("search is debounced into ?q= and survives reload, clear, and history", async ({ page }) => {
  await page.goto(app.url);
  const search = page.getByRole("searchbox", { name: "Search game names" });
  await search.fill("portal");

  await expect(page).toHaveURL(/[?&]q=portal/);
  await expect(page.locator(".game-card")).toHaveCount(1);
  await expect(page.locator(".game-card")).toContainText("Portal 2");

  await page.reload();
  await expect(page.getByRole("searchbox", { name: "Search game names" })).toHaveValue("portal");
  await expect(page.locator(".game-card")).toHaveCount(1);

  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(page).not.toHaveURL(/q=/);
  await expect(page.locator(".game-card")).toHaveCount(60);

  const searchAgain = page.getByRole("searchbox", { name: "Search game names" });
  await searchAgain.fill("portal");
  await expect(page).toHaveURL(/[?&]q=portal/);
  await page.goBack();
  await expect(page).not.toHaveURL(/q=/);
  await expect(page.locator(".game-card")).toHaveCount(60);
  await page.goForward();
  await expect(page).toHaveURL(/[?&]q=portal/);
  await expect(page.locator(".game-card")).toHaveCount(1);
});

test("no search results uses the name-only copy and Clear search restores the list", async ({
  page,
}) => {
  await page.goto(app.url);
  await page.getByRole("searchbox", { name: "Search game names" }).fill("zzzz-no-such-game");

  await expect(page.getByText('No games match "zzzz-no-such-game".')).toBeVisible();
  await expect(
    page.getByText("Search looks at game names only. Tags, genres, and playtime belong in Rules."),
  ).toBeVisible();

  await page.locator(".empty-library").getByRole("button", { name: "Clear search" }).click();
  await expect(page.locator(".game-card")).toHaveCount(60);
});

test("the Installed toggle maps to installed=true and has no inverse filter", async ({ page }) => {
  await page.goto(app.url);
  const toggle = page.locator(".toggle-button");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".results-count")).toHaveText("44 total · 44 shown");
  await expect(page.locator(".game-card")).toHaveCount(44);

  await page
    .locator("#sidebar")
    .getByRole("link", { name: /Installed/ })
    .click();
  await expect(page.locator(".toggle-button")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".toggle-button")).toBeDisabled();
});

test("pagination requests 60 Games per page and reaches the last page", async ({ page }) => {
  await page.goto(app.url);
  await expect(page.locator(".game-card")).toHaveCount(60);
  await expect(page.getByText("Page 1 of 3")).toBeVisible();
  await expect(page.locator(".pagination-range")).toHaveText("1–60 of 130");

  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("Page 2 of 3")).toBeVisible();
  await expect(page.locator(".game-card")).toHaveCount(60);
  await expect(page.locator(".pagination-range")).toHaveText("61–120 of 130");

  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("Page 3 of 3")).toBeVisible();
  await expect(page.locator(".game-card")).toHaveCount(10);
  await expect(page.locator(".pagination-range")).toHaveText("121–130 of 130");
  await expect(page.getByRole("button", { name: "Next" })).toBeDisabled();

  await selectTableLayout(page);
  await expect(page.getByText("Page 1 of 3")).toBeVisible();
  await expect(page.locator(".game-table tbody tr")).toHaveCount(60);

  await page.getByRole("combobox", { name: "Sort by" }).selectOption("playtime");
  await expect(page.getByText("Page 1 of 3")).toBeVisible();
  await expect(page.locator(".pagination-range")).toHaveText("1–60 of 130");

  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("searchbox", { name: "Search game names" }).fill("a");
  await expect(page.getByText("Page 1 of 3")).toBeVisible();
  await expect(page.locator(".game-table tbody tr")).toHaveCount(60);
});

test("selection is scoped per view and New from selection hands off a prefilled draft", async ({
  page,
}) => {
  await page.goto(app.url);
  await expect(page.locator(".selection-count")).toHaveText("0 selected");
  await expect(page.getByRole("button", { name: /New from selection/ })).toBeDisabled();
  await expect(
    page.getByText("Select at least one game to create a Smart Collection."),
  ).toBeVisible();

  await page.locator(".game-card input[type=checkbox]").nth(0).check();
  await page.locator(".game-card input[type=checkbox]").nth(1).check();
  await expect(page.locator(".selection-count")).toHaveText("2 selected");
  await expect(page.getByRole("button", { name: /New from selection/ })).toBeEnabled();

  await page
    .locator("#sidebar")
    .getByRole("link", { name: /Installed/ })
    .click();
  await expect(page.locator(".selection-count")).toHaveText("0 selected");
  await page.locator(".game-card input[type=checkbox]").first().check();
  await expect(page.locator(".selection-count")).toHaveText("1 selected");

  await page.getByRole("link", { name: "All games" }).click();
  await expect(page.locator(".selection-count")).toHaveText("2 selected");

  let refreshBody: unknown = null;
  await page.route("**/api/refresh", async (route) => {
    refreshBody = route.request().postDataJSON();
    await route.fulfill({
      status: 422,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "VALIDATION_ERROR", message: "The metadata scope is unavailable." },
      }),
    });
  });
  await page.getByRole("button", { name: "Refresh selected" }).click();
  await expect(page.getByText("The metadata scope is unavailable.")).toBeVisible();
  expect(refreshBody).toMatchObject({ scope: "metadata", mode: "full" });
  expect((refreshBody as { appIds: number[] }).appIds).toHaveLength(2);

  await page.getByRole("button", { name: "+ New from selection" }).click();
  await expect(page).toHaveURL(/\/smart\/new$/);
  await expect(page.getByTestId("prefix-counts")).toHaveText("1 AND · 0 OR · 0 NOT");
  await expect(page.getByTestId("match-count")).toHaveText("2 games match · updates as you edit");
  await expect(page.locator('[data-rule-index="0"] .picker-chips .chip')).toHaveCount(2);
  await expect(page.locator('[data-rule-index="0"] .rule-field select')).toHaveValue("game");

  await page.getByRole("link", { name: "All games" }).click();
  await expect(page.locator(".selection-count")).toHaveText("0 selected");
});

test("Select shown and Clear selection use the active view's set", async ({ page }) => {
  await page.goto(app.url);
  await page.getByRole("button", { name: "Select shown" }).click();
  await expect(page.locator(".selection-count")).toHaveText("60 selected");
  await expect(page.getByRole("button", { name: "All shown selected" })).toBeDisabled();

  await page.getByRole("button", { name: "Clear selection" }).first().click();
  await expect(page.locator(".selection-count")).toHaveText("0 selected");

  await selectTableLayout(page);
  await page.getByLabel("Select all shown games").check();
  await expect(page.locator(".selection-count")).toHaveText("60 selected");
});

test("a narrow table scrolls inside its container without a page scrollbar", async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("steam-cat.layout.v1.library", "table");
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(app.url);
  await expect(page.locator(".game-table")).toBeVisible();

  const metrics = await page.evaluate(() => {
    const wrap = document.querySelector(".table-wrap");
    return {
      pageWidth: document.documentElement.scrollWidth,
      viewport: document.documentElement.clientWidth,
      wrapScrollWidth: wrap?.scrollWidth ?? 0,
      wrapClientWidth: wrap?.clientWidth ?? 0,
    };
  });
  expect(metrics.pageWidth).toBeLessThanOrEqual(metrics.viewport);
  expect(metrics.wrapScrollWidth).toBeGreaterThan(metrics.wrapClientWidth);
});
