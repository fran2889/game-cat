import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it } from "vitest";
import { openAppDatabase, type AppDatabase } from "../../src/server/db/database.ts";
import { HltbLiveSource } from "../../src/server/hltb/live.ts";
import { HltbService } from "../../src/server/hltb/service.ts";
import { createHttpApp } from "../../src/server/http/app.ts";
import { SteamCollectionsRepository } from "../../src/server/library/collections.ts";
import { GamesRepository } from "../../src/server/library/games.ts";
import { RulePreviewRepository } from "../../src/server/library/rule-preview.ts";
import { RuleValuesRepository } from "../../src/server/library/rule-values.ts";
import { SmartCollectionsRepository } from "../../src/server/library/smart-collections.ts";
import { TagsRepository } from "../../src/server/library/tags.ts";
import { RefreshService } from "../../src/server/refresh/service.ts";
import { buildStatus } from "../../src/server/status.ts";
import type { SteamDiscovery } from "../../src/server/steam/discovery.ts";
import { TEST_STEAM_ID64 } from "../helpers/steam-fixture.ts";

const PORT = 4780;
const HOST = `127.0.0.1:${PORT}`;

const dataDirs: string[] = [];
const databases: AppDatabase[] = [];
const apps: Array<ReturnType<typeof createHttpApp>> = [];

afterEach(async () => {
  while (apps.length > 0) {
    await apps.pop()?.close();
  }
  while (databases.length > 0) {
    databases.pop()?.close();
  }
  while (dataDirs.length > 0) {
    rmSync(dataDirs.pop()!, { recursive: true, force: true });
  }
});

const discovery: SteamDiscovery = {
  root: "/fixture/Steam",
  state: "ready",
  accounts: [{ steamId64: TEST_STEAM_ID64, accountId: "39734272", personaName: "Player One" }],
  account: {
    steamId64: TEST_STEAM_ID64,
    accountId: "39734272",
    personaName: "Player One",
  },
  ambiguous: false,
  error: null,
};

function seedGame(db: AppDatabase, appId: number, name: string, year: number | null): void {
  db.raw
    .prepare(
      `INSERT INTO games (app_id, name, name_key, name_source, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, 'storefront', 1, 1)`,
    )
    .run(appId, name, name.normalize("NFC").trim().toLowerCase());
  db.raw
    .prepare(
      `INSERT INTO storefront_appdetails (app_id, release_year, updated_at) VALUES (?, ?, 1)`,
    )
    .run(appId, year);
}

function seedDataset(
  db: AppDatabase,
  rows: Array<{ key: string; year: number | null; id: number; main: number }>,
): void {
  const insert = db.raw.prepare(
    `INSERT INTO hltb_dataset
       (hltb_id, match_key, release_year, kind, main_story_minutes,
        main_extras_minutes, completionist_minutes)
     VALUES (?, ?, ?, 'game', ?, NULL, NULL)`,
  );
  for (const row of rows) {
    insert.run(row.id, row.key, row.year, row.main);
  }
}

interface Harness {
  db: AppDatabase;
  hltb: HltbService;
  app: ReturnType<typeof createHttpApp>;
}

function harness(
  options: { live?: boolean; liveSource?: HltbLiveSource; liveGate?: Promise<void> } = {},
): Harness {
  const dir = mkdtempSync(join(tmpdir(), "game-cat-hltb-api-"));
  dataDirs.push(dir);
  const db = openAppDatabase({ dataDir: dir, steamWebApiConfigured: false });
  databases.push(db);
  seedGame(db, 620, "Portal 2", 2011);
  seedGame(db, 700, "Mystery Game", 2024);
  seedDataset(db, [
    { key: "portal 2", year: 2011, id: 7231, main: 512 },
    { key: "portal 2", year: 2016, id: 9999, main: 900 },
  ]);

  const liveSource =
    options.liveSource ??
    (options.live
      ? new HltbLiveSource({
          sleep: () => Promise.resolve(),
          nowMs: () => 0,
          fetch: async (input) => {
            await options.liveGate;
            const url = String(input);
            if (url.includes("/init")) {
              return Promise.resolve(
                new Response(JSON.stringify({ token: "t" }), {
                  headers: { "content-type": "application/json" },
                }),
              );
            }
            if (url.endsWith("/api/search/site")) {
              return Promise.resolve(
                new Response(
                  JSON.stringify({
                    data: [{ game_id: 42, game_type: "game", comp_main: 3600 }],
                  }),
                  { headers: { "content-type": "application/json" } },
                ),
              );
            }
            const data = {
              props: {
                pageProps: {
                  game: {
                    data: {
                      game: {
                        profile_steam: 700,
                        comp_main: 3600,
                        comp_plus: 5400,
                        comp_100: 7200,
                      },
                    },
                  },
                },
              },
            };
            return Promise.resolve(
              new Response(
                `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`,
                { headers: { "content-type": "text/html" } },
              ),
            );
          },
        })
      : null);
  const hltb = new HltbService({
    db: db.raw,
    datasetPath: null,
    liveSource,
  });
  hltb.matchLibrary();

  const app = createHttpApp({
    port: PORT,
    clientDir: null,
    logger: pino({ level: "silent" }),
    status: () =>
      buildStatus({
        discovery,
        steamApiKey: null,
        configuredSteamId64: TEST_STEAM_ID64,
        schemaVersion: db.schemaVersion,
        db: db.raw,
        hltb,
      }),
    library: {
      games: new GamesRepository(db.raw),
      collections: new SteamCollectionsRepository(db.raw),
      ruleValues: new RuleValuesRepository(db.raw),
      rulePreview: new RulePreviewRepository(db.raw),
      smartCollections: new SmartCollectionsRepository(db.raw),
      tags: new TagsRepository(db.raw),
      refresh: new RefreshService({
        db: db.raw,
        steamRoot: "/fixture/Steam",
        steamId64: TEST_STEAM_ID64,
        now: () => 1_700_000_000,
      }),
      hltb,
    },
  });
  apps.push(app);
  return { db, hltb, app };
}

async function get(app: Harness["app"], url: string) {
  return app.inject({ method: "GET", url, headers: { host: HOST } });
}

describe("HLTB dataset matching and API", () => {
  it("fills the closest title match and exposes it on the Game and status", async () => {
    const { app } = harness();
    const detail = await get(app, "/api/games/620");
    expect(detail.statusCode).toBe(200);
    const detailBody = detail.json() as {
      data: {
        hltb: {
          mainStoryMinutes: number;
          confidence: string;
          hltbId: number;
          hltbUrl: string;
        } | null;
      };
    };
    expect(detailBody.data.hltb).toMatchObject({
      mainStoryMinutes: 512,
      confidence: "high",
      hltbId: 7231,
      hltbUrl: "https://howlongtobeat.com/game/7231",
    });

    const status = await get(app, "/api/status");
    const statusBody = status.json() as {
      data: { hltb: { withTimes: number; withoutTimes: number; confidence: { high: number } } };
    };
    expect(statusBody.data.hltb).toMatchObject({
      withTimes: 1,
      withoutTimes: 1,
      confidence: { high: 1 },
    });
  });

  it("sorts by HLTB main and filters by hasHltb", async () => {
    const { app } = harness();
    const sorted = await get(app, "/api/games?sort=hltbMain&order=asc");
    const sortedBody = sorted.json() as { data: Array<{ appId: number }> };
    expect(sortedBody.data.map((game) => game.appId)).toEqual([620, 700]);

    const missing = await get(app, "/api/games?hasHltb=false");
    const missingBody = missing.json() as { data: Array<{ appId: number }> };
    expect(missingBody.data.map((game) => game.appId)).toEqual([700]);
  });

  it("has no per-Game HLTB write route", async () => {
    const { app } = harness();
    const put = await app.inject({
      method: "PUT",
      url: "/api/games/620/hltb",
      headers: { host: HOST },
      payload: { mainStoryMinutes: 600 },
    });
    expect(put.statusCode).toBe(404);
    const imported = await app.inject({
      method: "POST",
      url: "/api/hltb/import",
      headers: { host: HOST },
      payload: { entries: [{ appId: 620, mainStoryMinutes: 600 }] },
    });
    expect(imported.statusCode).toBe(404);
  });

  it("runs the opt-in live lookup and confirms the App ID", async () => {
    const { app, hltb } = harness({ live: true });
    const started = await app.inject({
      method: "POST",
      url: "/api/hltb/lookup",
      headers: { host: HOST },
      payload: { appIds: [700] },
    });
    expect(started.statusCode).toBe(202);
    const run = (started.json() as { data: { id: string } }).data;
    await hltb.whenIdle();

    const finished = await get(app, `/api/hltb/lookup/${run.id}`);
    expect(finished.statusCode).toBe(200);
    expect(finished.json()).toMatchObject({
      data: { status: "succeeded", matched: 1, unmatched: 0, done: 1 },
    });

    const detail = await get(app, "/api/games/700");
    const body = detail.json() as { data: { hltb: { confidence: string; hltbId: number } | null } };
    expect(body.data.hltb).toMatchObject({ confidence: "exact", hltbId: 42 });
  });

  it("returns 409 when live lookup is not configured", async () => {
    const { app } = harness();
    const started = await app.inject({
      method: "POST",
      url: "/api/hltb/lookup",
      headers: { host: HOST },
      payload: {},
    });
    expect(started.statusCode).toBe(409);
    expect(started.json()).toMatchObject({ error: { code: "HLTB_LOOKUP_DISABLED" } });
  });

  it("keeps the recorded source status while a lookup is running", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { app, db, hltb } = harness({ live: true, liveGate: gate });
    db.raw.prepare(`UPDATE hltb_source_state SET status = 'ok' WHERE singleton = 1`).run();
    await app.inject({
      method: "POST",
      url: "/api/hltb/lookup",
      headers: { host: HOST },
      payload: { appIds: [700] },
    });

    const status = (await get(app, "/api/status")).json() as {
      data: { hltb: { source: { status: string } } };
    };
    expect(status.data.hltb.source.status).toBe("ok");

    release();
    await hltb.whenIdle();
  });

  it("stops writing once shutdown is signalled and recovers as INTERRUPTED", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { app, db, hltb } = harness({ live: true, liveGate: gate });
    const started = await app.inject({
      method: "POST",
      url: "/api/hltb/lookup",
      headers: { host: HOST },
      payload: { appIds: [700] },
    });
    const run = (started.json() as { data: { id: string } }).data;
    hltb.close();
    release();
    await hltb.whenIdle();

    expect(
      db.raw.prepare("SELECT status FROM hltb_lookup_runs WHERE id = ?").get(Number(run.id)),
    ).toEqual({ status: "running" });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM hltb_times WHERE app_id = 700").get()).toEqual(
      {
        n: 0,
      },
    );

    const restarted = new HltbService({ db: db.raw, datasetPath: null });
    restarted.initialize();
    expect(hltb.lookupRun(Number(run.id))).toMatchObject({
      status: "failed",
      error: { code: "INTERRUPTED" },
    });
  });

  it("does not count a live match when a snapshot row already exists", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { app, db, hltb } = harness({ live: true, liveGate: gate });
    const started = await app.inject({
      method: "POST",
      url: "/api/hltb/lookup",
      headers: { host: HOST },
      payload: { appIds: [700] },
    });
    const run = (started.json() as { data: { id: string } }).data;

    // A Refresh finishing during the request fills the row first.
    db.raw
      .prepare(
        `INSERT INTO hltb_times
           (app_id, hltb_id, main_story_minutes, confidence, method, created_at, updated_at)
         VALUES (700, 555, 512, 'high', 'dataset', 1, 1)`,
      )
      .run();
    release();
    await hltb.whenIdle();

    const finished = await get(app, `/api/hltb/lookup/${run.id}`);
    expect(finished.json()).toMatchObject({ data: { done: 1, matched: 0 } });
    expect(
      db.raw
        .prepare(
          "SELECT hltb_id, main_story_minutes, confidence FROM hltb_times WHERE app_id = 700",
        )
        .get(),
    ).toEqual({ hltb_id: 555, main_story_minutes: 512, confidence: "high" });
  });

  it("counts the attempted Game when a 429 stops the run", async () => {
    const source = new HltbLiveSource({
      sleep: () => Promise.resolve(),
      nowMs: () => 0,
      fetch: () =>
        Promise.resolve(new Response("", { status: 429, headers: { "retry-after": "90" } })),
    });
    const { app, hltb } = harness({ liveSource: source });
    const started = await app.inject({
      method: "POST",
      url: "/api/hltb/lookup",
      headers: { host: HOST },
      payload: { appIds: [700] },
    });
    const run = (started.json() as { data: { id: string } }).data;
    await hltb.whenIdle();

    const finished = await get(app, `/api/hltb/lookup/${run.id}`);
    expect(finished.json()).toMatchObject({
      data: {
        status: "partial",
        total: 1,
        done: 1,
        failed: 0,
        matched: 0,
        unmatched: 0,
        error: { code: "HLTB_RATE_LIMITED" },
      },
    });
    const status = (await get(app, "/api/status")).json() as {
      data: { hltb: { source: { status: string; retryAfterAt: string | null } } };
    };
    expect(status.data.hltb.source.status).toBe("rate_limited");
    expect(status.data.hltb.source.retryAfterAt).not.toBeNull();
  });

  it("counts the attempted Game when a 403 stops the run", async () => {
    const source = new HltbLiveSource({
      sleep: () => Promise.resolve(),
      nowMs: () => 0,
      fetch: () => Promise.resolve(new Response("", { status: 403 })),
    });
    const { app, hltb } = harness({ liveSource: source });
    const started = await app.inject({
      method: "POST",
      url: "/api/hltb/lookup",
      headers: { host: HOST },
      payload: { appIds: [700] },
    });
    const run = (started.json() as { data: { id: string } }).data;
    await hltb.whenIdle();

    const finished = await get(app, `/api/hltb/lookup/${run.id}`);
    expect(finished.json()).toMatchObject({
      data: {
        status: "partial",
        total: 1,
        done: 1,
        failed: 0,
        error: { code: "HLTB_BLOCKED" },
      },
    });
    const status = (await get(app, "/api/status")).json() as {
      data: { hltb: { source: { status: string; retryAfterAt: string | null } } };
    };
    expect(status.data.hltb.source.status).toBe("blocked");
    expect(status.data.hltb.source.retryAfterAt).not.toBeNull();
  });

  it("defers a new lookup until the recorded backoff has passed", async () => {
    const { app, db, hltb } = harness({ live: true });
    const retryAfterAt = Math.floor(Date.now() / 1000) + 600;
    db.raw
      .prepare(
        `UPDATE hltb_source_state SET status = 'blocked', retry_after_at = ? WHERE singleton = 1`,
      )
      .run(retryAfterAt);

    const deferred = await app.inject({
      method: "POST",
      url: "/api/hltb/lookup",
      headers: { host: HOST },
      payload: { appIds: [700] },
    });
    expect(deferred.statusCode).toBe(409);
    const deferredBody = deferred.json() as {
      error: { code: string; details: { retryAfterAt: string } };
    };
    expect(deferredBody.error.code).toBe("HLTB_LOOKUP_DEFERRED");
    expect(Date.parse(deferredBody.error.details.retryAfterAt)).toBe(retryAfterAt * 1_000);

    db.raw.prepare(`UPDATE hltb_source_state SET retry_after_at = 1 WHERE singleton = 1`).run();
    const started = await app.inject({
      method: "POST",
      url: "/api/hltb/lookup",
      headers: { host: HOST },
      payload: { appIds: [700] },
    });
    expect(started.statusCode).toBe(202);
    await hltb.whenIdle();
    const row = db.raw
      .prepare("SELECT retry_after_at FROM hltb_source_state WHERE singleton = 1")
      .get() as { retry_after_at: number | null };
    expect(row.retry_after_at).toBeNull();
  });
});
