import { expect, test } from "@playwright/test";
import { blockExternalRequests, startTestApp, type TestApp } from "./fixture.ts";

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

test("the empty editor shows the global prefix copy and all-Games state", async ({ page }) => {
  await page.goto(`${app.url}smart/new`);
  await expect(page.getByTestId("prefix-counts")).toHaveText("0 AND · 0 OR · 0 NOT");
  await expect(
    page.getByText(
      "Prefixes group globally: every AND must match, at least one OR must match, no NOT may match. They are not evaluated row by row.",
    ),
  ).toBeVisible();
  await expect(
    page.getByText("NOT removes matching games. It does not require the field to have a value."),
  ).toBeVisible();
  await expect(page.getByTestId("match-count")).toHaveText("130 games match · updates as you edit");
  await expect(
    page.getByText("No rules. This matches all 130 games. Add a rule to narrow it."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Save" })).toBeEnabled();
  await expect(page.getByText("Save creates the Smart Collection.")).toBeVisible();
  await expect(page.locator(".game-grid .game-card")).toHaveCount(60);
});

test("Rule edits update counts, debounce preview, and skip the API while invalid", async ({
  page,
}) => {
  let previewCalls = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/rules/preview")) {
      previewCalls += 1;
    }
  });

  await page.goto(`${app.url}smart/new`);
  await expect(page.getByTestId("match-count")).toHaveText("130 games match · updates as you edit");
  const initialCalls = previewCalls;

  await page.getByRole("button", { name: "Add rule" }).click();
  await expect(page.getByTestId("prefix-counts")).toHaveText("1 AND · 0 OR · 0 NOT");
  await expect(page.locator('[data-rule-index="0"] .rule-errors')).toContainText(
    "must not be empty",
  );
  await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
  await page.waitForTimeout(700);
  expect(previewCalls).toBe(initialCalls);

  await page.locator('[data-rule-index="0"] .rule-value input').fill("Puzzle");
  await expect(page.getByRole("button", { name: "Save" })).toBeEnabled();
  await expect(page.getByTestId("match-count")).toHaveText("1 game matches · updates as you edit");
  expect(previewCalls).toBeGreaterThan(initialCalls);
  await expect(page.locator(".game-grid .game-card")).toHaveCount(1);

  await page.getByRole("button", { name: "NOT prefix for Rule 1" }).click();
  await expect(page.getByTestId("prefix-counts")).toHaveText("0 AND · 0 OR · 1 NOT");
  await expect(page.getByTestId("match-count")).toHaveText("129 games match · updates as you edit");

  await page.getByRole("button", { name: "Remove rule 1" }).click();
  await expect(page.getByTestId("prefix-counts")).toHaveText("0 AND · 0 OR · 0 NOT");
  await expect(
    page.getByText("No rules. This matches all 130 games. Add a rule to narrow it."),
  ).toBeVisible();
  await expect(page.getByTestId("match-count")).toHaveText("130 games match · updates as you edit");
});

test("no matches and invalid hours use the documented copy without calling the API", async ({
  page,
}) => {
  let previewCalls = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/rules/preview")) {
      previewCalls += 1;
    }
  });

  await page.goto(`${app.url}smart/new`);
  await expect(page.getByTestId("match-count")).toHaveText("130 games match · updates as you edit");

  await page.getByRole("button", { name: "Playtime", exact: true }).click();
  await page.locator('[data-rule-index="0"] .rule-operator select').selectOption("gt");
  const hours = page.locator('[data-rule-index="0"] .rule-value input');
  await hours.fill("99999");
  await expect(
    page.getByText(
      "No games match these rules. An OR rule widens the result; a NOT rule removes games.",
    ),
  ).toBeVisible();
  await expect(page.getByTestId("match-count")).toHaveText("0 games match · updates as you edit");
  const callsAfterMatch = previewCalls;

  await hours.fill("");
  await expect(page.locator('[data-rule-index="0"] .rule-errors')).toContainText(
    "must be at least 0",
  );
  await page.waitForTimeout(700);
  expect(previewCalls).toBe(callsAfterMatch);
  await expect(
    page.getByText(
      "No games match these rules. An OR rule widens the result; a NOT rule removes games.",
    ),
  ).toBeVisible();
});

test("a broad Rule pages through every match", async ({ page }) => {
  await page.goto(`${app.url}smart/new`);
  await expect(page.getByTestId("match-count")).toHaveText("130 games match · updates as you edit");
  await expect(page.locator(".pagination-range")).toHaveText("1–60 of 130");

  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("Page 2 of 3")).toBeVisible();
  await expect(page.locator(".pagination-range")).toHaveText("61–120 of 130");
  await expect(page.getByTestId("match-count")).toHaveText("130 games match · updates as you edit");
  await expect(page.locator(".game-grid .game-card")).toHaveCount(60);

  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("Page 3 of 3")).toBeVisible();
  await expect(page.locator(".pagination-range")).toHaveText("121–130 of 130");
  await expect(page.locator(".game-grid .game-card")).toHaveCount(10);
  await expect(page.getByRole("button", { name: "Next" })).toBeDisabled();
});

test("New from selection prefills one ascending game Rule", async ({ page }) => {
  await page.goto(app.url);
  const checks = page.locator(".game-card .select-check input");
  await checks.nth(0).check();
  await checks.nth(1).check();
  await page.getByRole("button", { name: "+ New from selection" }).click();
  await expect(page).toHaveURL(/\/smart\/new$/);

  await expect(page.getByTestId("prefix-counts")).toHaveText("1 AND · 0 OR · 0 NOT");
  const chips = page.locator('[data-rule-index="0"] .picker-chips .chip');
  await expect(chips).toHaveCount(2);
  const first = Number((await chips.nth(0).textContent())?.replace(/\D/g, ""));
  const second = Number((await chips.nth(1).textContent())?.replace(/\D/g, ""));
  expect(Number.isSafeInteger(first)).toBe(true);
  expect(first).toBeLessThan(second);
  await expect(page.getByTestId("match-count")).toHaveText("2 games match · updates as you edit");
  await expect(page.locator(".game-grid .game-card")).toHaveCount(2);
});

test("the boolean Installed control toggles true and false", async ({ page }) => {
  await page.goto(`${app.url}smart/new`);
  await expect(page.getByTestId("match-count")).toHaveText("130 games match · updates as you edit");

  await page.getByRole("button", { name: "Add rule" }).click();
  await page.locator('[data-rule-index="0"] .rule-field select').selectOption("installed");
  const toggle = page.locator('[data-rule-index="0"] .rule-value input[type="checkbox"]');
  await expect(toggle).toBeChecked();
  await expect(page.locator('[data-rule-index="0"] .rule-value .unit')).toHaveText("true");
  await expect(page.getByTestId("match-count")).not.toHaveText(
    "130 games match · updates as you edit",
  );
  const installedCount = await page.getByTestId("match-count").textContent();

  await toggle.uncheck();
  await expect(page.locator('[data-rule-index="0"] .rule-value .unit')).toHaveText("false");
  await expect(page.getByTestId("match-count")).not.toHaveText(installedCount ?? "");
});

test("the platform quick add emits one has Rule per selected platform", async ({ page }) => {
  await page.goto(`${app.url}smart/new`);
  await expect(page.getByTestId("match-count")).toHaveText("130 games match · updates as you edit");

  await page.getByLabel("linux").check();
  await expect(page.getByTestId("prefix-counts")).toHaveText("1 AND · 0 OR · 0 NOT");
  await expect(page.locator('[data-rule-index="0"] select').nth(0)).toHaveValue("platform");
  await expect(page.locator('[data-rule-index="0"] .rule-value select')).toHaveValue("linux");

  await page.getByLabel("windows").check();
  await expect(page.getByTestId("prefix-counts")).toHaveText("2 AND · 0 OR · 0 NOT");

  await page.getByLabel("linux").uncheck();
  await expect(page.getByTestId("prefix-counts")).toHaveText("1 AND · 0 OR · 0 NOT");
});

test("the Steam collection picker enables dynamic Collections and labels them dynamic", async ({
  page,
}) => {
  await page.goto(`${app.url}smart/new`);
  await expect(page.getByTestId("match-count")).toHaveText("130 games match · updates as you edit");

  await page.getByRole("button", { name: "Steam collection", exact: true }).click();
  const select = page.locator('[data-rule-index="0"] .rule-value select');
  const options = await select.locator("option").evaluateAll((nodes) =>
    nodes.map((node) => ({
      text: node.textContent,
      disabled: (node as HTMLOptionElement).disabled,
    })),
  );
  expect(options).toContainEqual({ text: "Favorites", disabled: false });
  expect(options).toContainEqual({ text: "Ready picks (dynamic)", disabled: false });
  expect(options).toContainEqual({ text: "Empty picks (dynamic)", disabled: false });

  await select.selectOption("uc-ready-picks");
  await expect(page.getByTestId("match-count")).toHaveText("44 games match · updates as you edit");
  await expect(page.locator(".game-grid .game-card")).toHaveCount(44);

  const collection = await page.request.get(
    `${app.url}api/steam-collections/uc-ready-picks/games?pageSize=200&sort=appId&order=asc`,
  );
  const collectionBody = (await collection.json()) as { pagination: { totalItems: number } };
  expect(collectionBody.pagination.totalItems).toBe(44);
});
