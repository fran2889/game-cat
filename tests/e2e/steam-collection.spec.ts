import { expect, test } from "@playwright/test";
import { expectNoSeriousA11yViolations } from "./a11y.ts";
import { blockExternalRequests, selectTableLayout, startTestApp, type TestApp } from "./fixture.ts";

let app: TestApp;

test.beforeAll(async () => {
  app = await startTestApp({ games: 130, steamCollection: true });
});

test.afterAll(async () => {
  await app?.close();
});

test.beforeEach(async ({ context }) => {
  await blockExternalRequests(context);
});

test("the Steam Collection view reuses the shared grid, table, and selection", async ({ page }) => {
  await page.goto(`${app.url}steam/favorite`);
  await expect(page.getByRole("heading", { name: "Favorites" })).toBeVisible();
  await expect(page.locator(".game-card")).toHaveCount(2);

  await selectTableLayout(page);
  await expect(page.locator(".game-table tbody tr")).toHaveCount(2);
  expect(await page.evaluate(() => window.localStorage.getItem("steam-cat.layout.v1.steam"))).toBe(
    "table",
  );

  await page.reload();
  await expect(page.locator(".game-table tbody tr")).toHaveCount(2);

  await page.getByRole("link", { name: "All games" }).click();
  await expect(page.locator(".game-grid .game-card").first()).toBeVisible();

  await page.getByRole("link", { name: /Favorites/ }).click();
  await expect(page.locator(".game-table tbody tr")).toHaveCount(2);
  await page.locator(".game-table tbody input[type=checkbox]").first().check();
  await expect(page.locator(".selection-count")).toHaveText("1 selected");

  await page.getByRole("link", { name: "All games" }).click();
  await expect(page.locator(".selection-count")).toHaveText("0 selected");
});

test("a dynamic Collection renders best-effort members, count, marker, and unapplied disclosure", async ({
  page,
}) => {
  await page.goto(`${app.url}steam/uc-ready-picks`);
  await expect(page.getByRole("heading", { name: "Ready picks" })).toBeVisible();
  await expect(page.getByText("dynamic · best effort", { exact: true })).toBeVisible();
  await expect(page.getByText("Not applied: Store tags.", { exact: true })).toBeVisible();
  await expect(
    page.locator("#content").getByText("Read-only mirror · never written back"),
  ).toBeVisible();
  await expect(page.locator(".results-count")).toHaveText("44 games");
  await expect(page.locator(".game-card")).toHaveCount(44);
  await expect(page.locator(".game-card").filter({ hasText: "Portal 2" })).toBeVisible();

  // The sidebar keeps the read-only lock and shows the computed count.
  const sidebarRow = page.locator('.side-item[href="/steam/uc-ready-picks"]');
  await expect(sidebarRow).toContainText("Ready picks");
  await expect(sidebarRow.locator('[data-position="right"]')).toHaveText("44");
  await expect(sidebarRow.locator("[aria-hidden='true']")).toBeVisible();

  await selectTableLayout(page);
  await expect(page.locator(".game-table tbody tr")).toHaveCount(44);
  await page.locator(".game-table tbody input[type=checkbox]").first().check();
  await expect(page.locator(".selection-count")).toHaveText("1 selected");

  await expectNoSeriousA11yViolations(page, "dynamic Steam Collection");
});

test("a dynamic Collection pages its members and supports cold deep links", async ({ page }) => {
  await page.goto(`${app.url}steam/uc-unplayed-picks`);
  await expect(page.getByRole("heading", { name: "Unplayed picks" })).toBeVisible();
  await expect(page.getByText("dynamic · best effort", { exact: true })).toBeVisible();
  await expect(page.getByText(/^Not applied:/)).toHaveCount(0);
  await expect(page.locator(".results-count")).toHaveText("64 games");
  await expect(page.locator(".game-card")).toHaveCount(60);

  const sidebarRow = page.locator('.side-item[href="/steam/uc-unplayed-picks"]');
  await expect(sidebarRow.locator('[data-position="right"]')).toHaveText("64");

  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.locator(".game-card")).toHaveCount(4);

  await page.reload();
  await expect(page.getByRole("heading", { name: "Unplayed picks" })).toBeVisible();
  await expect(page.locator(".results-count")).toHaveText("64 games");
});

test("a dynamic Collection matches supported Store tags with added and removed pins", async ({
  page,
}) => {
  app.seedDetail(620);
  app.seedDetail(730);
  await page.goto(`${app.url}steam/uc-action-picks`);
  await expect(page.getByRole("heading", { name: "Action picks" })).toBeVisible();
  await expect(page.getByText("dynamic · best effort", { exact: true })).toBeVisible();
  await expect(page.getByText(/^Not applied:/)).toHaveCount(0);
  await expect(page.locator(".results-count")).toHaveText("2 games");
  await expect(page.locator(".game-card").filter({ hasText: "Portal 2" })).toBeVisible();
  await expect(page.locator(".game-card").filter({ hasText: "Dota 2" })).toBeVisible();
  await expect(page.locator(".game-card").filter({ hasText: "Counter-Strike 2" })).toHaveCount(0);
});

test("an empty dynamic Collection shows the normal empty state and disclosure", async ({
  page,
}) => {
  await page.goto(`${app.url}steam/uc-dynamic-empty`);
  await expect(page.getByRole("heading", { name: "Empty picks" })).toBeVisible();
  await expect(page.getByText("dynamic · best effort", { exact: true })).toBeVisible();
  await expect(page.getByText("Not applied: Store tags.", { exact: true })).toBeVisible();
  await expect(page.getByText("This Steam Collection is empty.", { exact: true })).toBeVisible();
  await expect(
    page.locator('.side-item[href="/steam/uc-dynamic-empty"] [data-position="right"]'),
  ).toHaveText("0");
  await expectNoSeriousA11yViolations(page, "empty dynamic Steam Collection");
});
