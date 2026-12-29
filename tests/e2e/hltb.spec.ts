import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { HltbLiveSource } from "../../src/server/hltb/live.ts";
import { blockExternalRequests, selectTableLayout, startTestApp } from "./fixture.ts";

function writeSyntheticDataset(rows: string[]): { dir: string; datasetPath: string } {
  const dir = mkdtempSync(join(tmpdir(), "steam-cat-e2e-hltb-"));
  const datasetPath = join(dir, "synthetic.tsv");
  const tsv = [
    "match_key\trelease_year\thltb_id\tkind\tmain_story_minutes\tmain_extras_minutes\tcompletionist_minutes",
    ...rows,
  ].join("\n");
  writeFileSync(datasetPath, `${tsv}\n`, "utf8");
  writeFileSync(
    join(dir, "synthetic.meta.json"),
    JSON.stringify({
      version: "e2e-v1",
      source: "e2e-fixture",
      sourceCrawl: "2026-01-02T03:04:05Z",
      transformVersion: 1,
      rows: rows.length,
      bytes: Buffer.byteLength(`${tsv}\n`),
      sha256: "e2e",
      generatedAt: "2026-01-02T03:04:05Z",
      notes: "synthetic E2E HLTB fixture",
    }),
    "utf8",
  );
  return { dir, datasetPath };
}

const SYNTHETIC_ROWS = [
  "portal 2\t2011\t7231\tgame\t512\t826\t1378",
  "dota 2\t\t570\tgame\t60\t\t",
  "new portal game\t\t8888\tgame\t120\t\t",
];

test.beforeEach(async ({ context }) => {
  await blockExternalRequests(context);
});

test("Settings matches from the snapshot and clears all HLTB times", async ({ page }) => {
  const fixture = writeSyntheticDataset(SYNTHETIC_ROWS);
  const app = await startTestApp({
    games: 3,
    hltbDatasetPath: fixture.datasetPath,
    hltbLiveSource: null,
  });
  try {
    await page.goto(`${app.url}settings`);
    await expect(page.getByRole("heading", { name: "How Long To Beat" })).toBeVisible();
    await expect(page.getByText("2 of 3 games have times")).toBeVisible();
    await expect(page.getByText("Snapshot 3 rows · e2e-v1")).toBeVisible();

    // A Game added after startup is filled by the explicit snapshot match.
    app.server.database.raw
      .prepare(
        `INSERT INTO games (
           app_id, name, name_key, name_source, ownership_status, installed,
           playtime_minutes, source_mask, first_seen_at, last_seen_at
         ) VALUES (1500, 'New Portal Game', 'new portal game', 'storefront', 'owned', 0, 0, 1, 1, 1)`,
      )
      .run();
    await page.getByRole("button", { name: "Match from snapshot" }).click();
    await expect(page.getByText("Matched 1 of 2 games from the snapshot.")).toBeVisible();
    await expect(page.getByText("3 of 4 games have times")).toBeVisible();
    await expect(page.getByText("Unconfirmed 3")).toBeVisible();

    page.once("dialog", (dialog) => {
      expect(dialog.message()).toContain("Remove HLTB times for 3 games?");
      void dialog.accept();
    });
    await page.getByRole("button", { name: "Remove all HLTB times" }).click();
    await expect(page.getByText("HLTB times removed.")).toBeVisible();
    await expect(page.getByText("0 of 4 games have times")).toBeVisible();
    await expect(page.getByText("Snapshot 3 rows · e2e-v1")).toBeVisible();

    await page.goto(`${app.url}games/620`);
    const dialog = page.locator('[role="dialog"].detail-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/No HLTB times yet/)).toBeVisible();
  } finally {
    await app.close();
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("the table shows HLTB main and sorts nulls last in both directions", async ({ page }) => {
  const fixture = writeSyntheticDataset(SYNTHETIC_ROWS);
  const app = await startTestApp({
    games: 3,
    hltbDatasetPath: fixture.datasetPath,
    hltbLiveSource: null,
  });
  try {
    await page.goto(app.url);
    await selectTableLayout(page);
    const header = page.getByRole("columnheader", { name: "HLTB main" });
    const rows = page.locator(".game-table tbody tr");
    await expect(rows).toHaveCount(3);

    await header.getByRole("button", { name: /Sort by HLTB main/ }).click();
    await expect(header).toHaveAttribute("aria-sort", "ascending");
    await expect(rows.nth(0)).toContainText("Dota 2");
    await expect(rows.nth(0).locator("td").nth(5)).toHaveText("1 h");
    await expect(rows.nth(1)).toContainText("Portal 2");
    await expect(rows.nth(1).locator("td").nth(5)).toHaveText("8 h 32 m");
    await expect(rows.nth(2)).toContainText("Counter-Strike 2");
    await expect(rows.nth(2).locator("td").nth(5)).toHaveText("—");

    await header.getByRole("button", { name: /Sort by HLTB main/ }).click();
    await expect(header).toHaveAttribute("aria-sort", "descending");
    await expect(rows.nth(0)).toContainText("Portal 2");
    await expect(rows.nth(1)).toContainText("Dota 2");
    await expect(rows.nth(2)).toContainText("Counter-Strike 2");
    await expect(rows.nth(2).locator("td").nth(5)).toHaveText("—");
  } finally {
    await app.close();
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("the Rule editor previews an HLTB Rule in hours", async ({ page }) => {
  const fixture = writeSyntheticDataset(SYNTHETIC_ROWS);
  const app = await startTestApp({
    games: 3,
    hltbDatasetPath: fixture.datasetPath,
    hltbLiveSource: null,
  });
  try {
    await page.goto(`${app.url}smart/new`);
    await expect(page.getByTestId("match-count")).toHaveText("3 games match · updates as you edit");
    await page.getByRole("button", { name: "Add rule" }).click();
    await page.locator('[data-rule-index="0"] .rule-field select').selectOption("hltbMain");
    const hours = page.locator('[data-rule-index="0"] .rule-value input');
    await expect(page.locator('[data-rule-index="0"] .rule-value .unit')).toHaveText("hours");
    await hours.fill("2");
    await expect(page.getByTestId("match-count")).toHaveText(
      "1 game matches · updates as you edit",
    );
    await expect(page.locator(".game-grid .game-card")).toContainText("Dota 2");
  } finally {
    await app.close();
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("live lookup progress survives a reload and finishes with counters", async ({ page }) => {
  let releaseSecond!: () => void;
  const secondGate = new Promise<void>((resolve) => {
    releaseSecond = resolve;
  });
  let searches = 0;
  const liveSource = new HltbLiveSource({
    sleep: async () => {},
    nowMs: () => 0,
    fetch: async (input) => {
      const url = String(input);
      if (url.includes("/init")) {
        return new Response(JSON.stringify({ token: "e2e-token" }), {
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/api/search/site")) {
        searches += 1;
        if (searches === 2) {
          await secondGate;
          return new Response(JSON.stringify({ data: [] }), {
            headers: { "content-type": "application/json" },
          });
        }
        if (searches === 1) {
          return new Response(
            JSON.stringify({
              data: [{ game_id: 42, game_type: "game", comp_main: 3600 }],
            }),
            { headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ data: [] }), {
          headers: { "content-type": "application/json" },
        });
      }
      const data = {
        props: {
          pageProps: {
            game: {
              data: {
                game: { profile_steam: 570, comp_main: 3600, comp_plus: 5400, comp_100: 7200 },
              },
            },
          },
        },
      };
      return new Response(
        `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`,
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  const app = await startTestApp({
    games: 3,
    hltbDatasetPath: null,
    hltbLiveSource: liveSource,
  });
  try {
    await page.goto(`${app.url}settings`);
    await expect(page.getByText("Snapshot missing")).toBeVisible();
    await expect(page.getByText("0 of 3 games have times")).toBeVisible();

    page.once("dialog", (dialog) => {
      expect(dialog.message()).toContain("robots.txt");
      void dialog.accept();
    });
    await page.getByRole("button", { name: "Look up missing on HLTB" }).click();
    const progress = page.locator(".settings-card").getByRole("status");
    await expect(progress).toContainText("Lookup running: 1 of 3", {
      timeout: 10_000,
    });

    await page.reload();
    await expect(page.locator(".settings-card").getByRole("status")).toContainText(
      "Lookup running: 1 of 3 · matched 1 · unmatched 0 · failed 0",
      { timeout: 10_000 },
    );

    releaseSecond();
    await expect(page.getByText("1 of 3 games have times")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Live lookup: ok")).toBeVisible();
  } finally {
    releaseSecond();
    await app.close();
  }
});
