import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it } from "vitest";
import { openAppDatabase, type AppDatabase } from "../../src/server/db/database.ts";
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
import type { Rule } from "../../src/shared/rules.ts";
import type {
  SmartCollection,
  SmartCollectionGamesResponse,
  SmartCollectionsResponse,
} from "../../src/shared/smart-collections.ts";
import type {
  GameDetail,
  GameSummary,
  GamesResponse,
  SteamCollectionGamesResponse,
  SteamCollectionSummary,
  SteamCollectionsResponse,
} from "../../src/shared/types.ts";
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

interface TestContext {
  db: AppDatabase;
  app: ReturnType<typeof createHttpApp>;
}

function harness(): TestContext {
  const dir = mkdtempSync(join(tmpdir(), "steam-cat-membership-db-"));
  dataDirs.push(dir);
  const db = openAppDatabase({ dataDir: dir, steamWebApiConfigured: false });
  databases.push(db);
  const refresh = new RefreshService({
    db: db.raw,
    steamRoot: null,
    steamId64: TEST_STEAM_ID64,
    now: () => 1_700_000_000,
  });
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
      }),
    library: {
      games: new GamesRepository(db.raw),
      collections: new SteamCollectionsRepository(db.raw),
      ruleValues: new RuleValuesRepository(db.raw),
      rulePreview: new RulePreviewRepository(db.raw),
      smartCollections: new SmartCollectionsRepository(db.raw),
      tags: new TagsRepository(db.raw),
      refresh,
    },
  });
  apps.push(app);
  return { db, app };
}

async function get(app: ReturnType<typeof createHttpApp>, url: string) {
  return app.inject({ method: "GET", url, headers: { host: HOST } });
}

interface SeedGameOptions {
  name?: string;
  installed?: number | null;
  stateFlags?: number | null;
  playtime?: number;
  lastPlayed?: number | null;
  type?: string | null;
  categories?: string[];
  categoryIds?: number[];
  controllerSupport?: string;
  supportedLanguages?: string;
  metadata?: boolean;
  platforms?: { windows?: boolean; mac?: boolean; linux?: boolean };
}

function seedGame(db: AppDatabase, appId: number, options: SeedGameOptions = {}): void {
  const name = options.name ?? `Game ${appId}`;
  db.raw
    .prepare(
      `INSERT INTO games (
         app_id, name, name_key, name_source, ownership_status, installed,
         state_flags, playtime_minutes, manifest_last_played_at,
         source_mask, first_seen_at, last_seen_at
       ) VALUES (?, ?, ?, 'local', 'owned', ?, ?, ?, ?, 1, 1, 1)`,
    )
    .run(
      appId,
      name,
      name.toLowerCase(),
      options.installed === undefined ? 0 : options.installed,
      options.stateFlags ?? null,
      options.playtime ?? 0,
      options.lastPlayed ?? null,
    );

  if (options.metadata === false) {
    return;
  }
  const rawCategories = (options.categoryIds ?? []).map((id) => ({
    id,
    description: `Category ${id}`,
  }));
  db.raw
    .prepare(
      `INSERT INTO storefront_appdetails (
         app_id, type, developers_json, publishers_json, genres_json, categories_json,
         platforms_json, release_date_raw, release_year, metacritic_score,
         store_status, store_fetched_at, raw_store_json, updated_at
       ) VALUES (?, ?, '[]', '[]', '[]', ?, ?, NULL, NULL, NULL, 'ok', 1, ?, 1)`,
    )
    .run(
      appId,
      options.type ?? "game",
      JSON.stringify(options.categories ?? []),
      JSON.stringify(options.platforms ?? {}),
      JSON.stringify({
        type: options.type ?? "game",
        categories: rawCategories,
        ...(options.controllerSupport === undefined
          ? {}
          : { controller_support: options.controllerSupport }),
        ...(options.supportedLanguages === undefined
          ? {}
          : { supported_languages: options.supportedLanguages }),
      }),
    );
}

function seedStoreTags(db: AppDatabase, appId: number, names: string[]): void {
  for (const name of names) {
    const key = name.toLowerCase();
    db.raw.prepare("INSERT OR IGNORE INTO tags (name, name_key) VALUES (?, ?)").run(name, key);
    const row = db.raw.prepare("SELECT id FROM tags WHERE name_key = ?").get(key) as {
      id: number;
    };
    db.raw
      .prepare("INSERT OR REPLACE INTO game_tags (app_id, tag_id, votes) VALUES (?, ?, 1)")
      .run(appId, row.id);
  }
}

function seedCollection(
  db: AppDatabase,
  input: {
    id: string;
    name: string;
    kind?: string;
    added?: number[];
    removed?: number[];
    filterSpec?: unknown;
    staticAdded?: number[];
  },
): void {
  const isDynamic = input.filterSpec !== undefined;
  const filterSpec = input.filterSpec;
  const defaultKind =
    input.id === "favorite"
      ? "favorite"
      : input.id === "hidden"
        ? "hidden"
        : input.id.startsWith("from-tag-")
          ? "tag"
          : input.id.startsWith("type-")
            ? "system"
            : "user";
  const rawValue = isDynamic
    ? { added: input.added ?? [], removed: input.removed ?? [], filterSpec }
    : { name: input.name, added: input.staticAdded ?? [], removed: input.removed ?? [] };
  db.raw
    .prepare(
      `INSERT INTO steam_collections (
         id, name, kind, is_dynamic, filter_spec_json, raw_value_json, imported_at
       ) VALUES (?, ?, ?, ?, ?, ?, 1)`,
    )
    .run(
      input.id,
      input.name,
      input.kind ?? defaultKind,
      isDynamic ? 1 : 0,
      isDynamic ? JSON.stringify(filterSpec) : null,
      JSON.stringify(rawValue),
    );
  for (const appId of input.staticAdded ?? []) {
    db.raw
      .prepare("INSERT INTO steam_collection_games (steam_collection_id, app_id) VALUES (?, ?)")
      .run(input.id, appId);
  }
}

function filterSpec(
  groups: Array<{ options?: number[]; union?: boolean }>,
  searchText = "",
): Record<string, unknown> {
  return {
    nFormatVersion: 2,
    strSearchText: searchText,
    filterGroups: groups.map((group) => ({
      rgOptions: group.options ?? [],
      bAcceptUnion: group.union ?? false,
    })),
  };
}

function group(
  index: number,
  options: number[],
  union = false,
): Array<{ options?: number[]; union?: boolean }> {
  return Array.from({ length: index + 1 }, (_, position) =>
    position === index ? { options, union } : {},
  );
}

async function withHostPlatform<T>(
  platform: NodeJS.Platform,
  action: () => Promise<T>,
): Promise<T> {
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", {
    value: platform,
    configurable: true,
    enumerable: true,
    writable: false,
  });
  try {
    return await action();
  } finally {
    if (descriptor !== undefined) {
      Object.defineProperty(process, "platform", descriptor);
    }
  }
}

async function gamesFor(app: ReturnType<typeof createHttpApp>, id: string, query = "") {
  const response = await get(app, `/api/steam-collections/${id}/games${query}`);
  expect(response.statusCode).toBe(200);
  const body = response.json() as SteamCollectionGamesResponse;
  return { body, ids: body.data.map((game: GameSummary) => game.appId) };
}

async function post(app: ReturnType<typeof createHttpApp>, url: string, body: unknown) {
  return app.inject({
    method: "POST",
    url,
    headers: { host: HOST, "content-type": "application/json" },
    payload: body as object,
  });
}

function collectionRule(value: string): Rule {
  return { prefix: "AND", field: "steamCollection", operator: "has", value };
}

async function previewIds(
  app: ReturnType<typeof createHttpApp>,
  rules: Rule[],
): Promise<{ ids: number[]; totalItems: number }> {
  const response = await post(app, "/api/rules/preview", {
    rules,
    pageSize: 200,
    sort: "appId",
    order: "asc",
  });
  expect(response.statusCode).toBe(200);
  const body = response.json() as GamesResponse;
  return { ids: body.data.map((game) => game.appId), totalItems: body.pagination.totalItems };
}

async function createSmartCollection(
  app: ReturnType<typeof createHttpApp>,
  name: string,
  rules: Rule[],
): Promise<SmartCollection> {
  const response = await post(app, "/api/smart-collections", { name, rules });
  expect(response.statusCode).toBe(201);
  return (response.json() as { data: SmartCollection }).data;
}

async function smartCollectionGames(
  app: ReturnType<typeof createHttpApp>,
  id: string,
): Promise<{ ids: number[]; totalItems: number }> {
  const response = await get(
    app,
    `/api/smart-collections/${id}/games?pageSize=200&sort=appId&order=asc`,
  );
  expect(response.statusCode).toBe(200);
  const body = response.json() as SmartCollectionGamesResponse;
  return { ids: body.data.map((game) => game.appId), totalItems: body.pagination.totalItems };
}

async function smartCollectionMatchCount(
  app: ReturnType<typeof createHttpApp>,
  id: string,
): Promise<number> {
  const response = await get(app, "/api/smart-collections?pageSize=200");
  expect(response.statusCode).toBe(200);
  const body = response.json() as SmartCollectionsResponse;
  const found = body.data.find((item) => item.id === id);
  if (found === undefined) {
    throw new Error(`Smart Collection ${id} was not listed`);
  }
  return found.matchCount;
}

describe("Best-Effort Membership API", () => {
  it("lists dynamic summaries with computed counts and unappliedCriteria while static stays exact", async () => {
    const { db, app } = harness();
    seedGame(db, 10, { installed: 1, categories: ["Single-player"], categoryIds: [2] });
    seedGame(db, 20, { installed: 0, categories: ["Single-player"], categoryIds: [2] });
    seedGame(db, 30, { installed: 1, categories: ["Single-player", "Co-op"], categoryIds: [2, 9] });
    seedStoreTags(db, 10, ["Action"]);
    seedCollection(db, { id: "favorite", name: "Favorites", staticAdded: [10, 30] });
    // Features group 2 option 7 = Single-player (category 2).
    seedCollection(db, {
      id: "uc-single",
      name: "Single-player",
      filterSpec: filterSpec(group(2, [7])),
    });
    // Store tags group 4 option 19 = Action, matched through stored Tags.
    seedCollection(db, {
      id: "uc-tags",
      name: "Tagged",
      filterSpec: filterSpec([{}, {}, {}, {}, { options: [19], union: false }]),
    });

    const list = await get(app, "/api/steam-collections");
    expect(list.statusCode).toBe(200);
    const body = list.json() as SteamCollectionsResponse;
    expect(body.data).toEqual([
      {
        id: "favorite",
        name: "Favorites",
        kind: "favorite",
        isDynamic: false,
        gameCount: 2,
        unappliedCriteria: [],
      },
      {
        id: "uc-single",
        name: "Single-player",
        kind: "user",
        isDynamic: true,
        gameCount: 3,
        unappliedCriteria: [],
      },
      {
        id: "uc-tags",
        name: "Tagged",
        kind: "user",
        isDynamic: true,
        gameCount: 1,
        unappliedCriteria: [],
      },
    ]);

    const single = await get(app, "/api/steam-collections/uc-single");
    expect((single.json() as { data: SteamCollectionSummary }).data).toMatchObject({
      gameCount: 3,
      isDynamic: true,
      unappliedCriteria: [],
    });
  });

  it("pages, sorts, and reports meta.dynamic true for dynamic members without raw leaks", async () => {
    const { db, app } = harness();
    seedGame(db, 10, { name: "Alpha", categories: ["Single-player"], categoryIds: [2] });
    seedGame(db, 20, { name: "Beta", categories: ["Single-player"], categoryIds: [2] });
    seedGame(db, 30, { name: "Gamma", categories: ["Single-player"], categoryIds: [2] });
    seedCollection(db, {
      id: "uc-single",
      name: "Single-player",
      added: [30],
      removed: [10],
      filterSpec: filterSpec(group(2, [7])),
    });

    const page = await gamesFor(app, "uc-single", "?page=2&pageSize=1&sort=name&order=asc");
    expect(page.ids).toEqual([30]);
    expect(page.body.pagination).toEqual({ page: 2, pageSize: 1, totalItems: 2, totalPages: 2 });
    expect(page.body.meta.dynamic).toBe(true);

    const summary = await get(app, "/api/steam-collections/uc-single");
    const summaryBody = summary.json() as { data: SteamCollectionSummary };
    expect(summaryBody.data.gameCount).toBe(2);
    expect(summary.body).not.toContain("filterGroups");
    expect(summary.body).not.toContain("nFormatVersion");
    expect(summary.body).not.toContain("rawValueJson");

    const missing = await get(app, "/api/steam-collections/uc-missing/games");
    expect(missing.statusCode).toBe(404);
  });

  it("keeps summary counts, member lists, Game detail, and Rule matches consistent across dynamic Collections", async () => {
    const { db, app } = harness();
    seedGame(db, 10, {
      name: "Alpha",
      installed: 1,
      type: "game",
      categories: ["Single-player", "Steam Achievements"],
      categoryIds: [2, 22],
      supportedLanguages: "English, French",
    });
    seedGame(db, 20, {
      name: "Beta",
      installed: 0,
      type: "game",
      categories: ["Single-player"],
      categoryIds: [2],
      supportedLanguages: "German",
    });
    seedGame(db, 30, {
      name: "Gamma",
      installed: 1,
      type: "dlc",
      categories: ["Steam Achievements"],
      categoryIds: [22],
      supportedLanguages: "English",
    });
    seedCollection(db, {
      id: "uc-single",
      name: "Single",
      filterSpec: filterSpec(group(2, [7])),
    });
    seedCollection(db, {
      id: "uc-installed-english",
      name: "Installed English",
      added: [20],
      removed: [10],
      filterSpec: filterSpec([{}, { options: [1] }, {}, {}, {}, {}, {}, { options: [0] }]),
    });
    seedCollection(db, {
      id: "uc-gaps",
      name: "Gaps",
      added: [20, 30],
      removed: [30],
      filterSpec: filterSpec([{}, {}, {}, {}, { options: [999999] }, { options: [4000] }]),
    });

    const list = await get(app, "/api/steam-collections?pageSize=200");
    expect(list.statusCode).toBe(200);
    const summaries = new Map(
      (list.json() as SteamCollectionsResponse).data.map((collection) => [
        collection.id,
        collection,
      ]),
    );
    expect(summaries.get("uc-single")).toMatchObject({
      gameCount: 2,
      isDynamic: true,
      unappliedCriteria: [],
    });
    expect(summaries.get("uc-installed-english")).toMatchObject({
      gameCount: 2,
      isDynamic: true,
      unappliedCriteria: [],
    });
    expect(summaries.get("uc-gaps")).toMatchObject({
      gameCount: 1,
      isDynamic: true,
      unappliedCriteria: ["Store tags", "Partner subscription"],
    });

    const dynamicIds = ["uc-single", "uc-installed-english", "uc-gaps"];
    const memberIds = new Map<string, number[]>();
    for (const id of dynamicIds) {
      const games = await gamesFor(app, id, "?pageSize=200&sort=appId&order=asc");
      const summary = summaries.get(id)!;
      expect(games.ids).toEqual(
        id === "uc-single" ? [10, 20] : id === "uc-installed-english" ? [20, 30] : [20],
      );
      expect(games.body.pagination.totalItems).toBe(summary.gameCount);
      const preview = await previewIds(app, [collectionRule(id)]);
      expect(preview).toEqual({ ids: games.ids, totalItems: summary.gameCount });
      memberIds.set(id, games.ids);
    }

    for (const appId of [10, 20, 30]) {
      const detailResponse = await get(app, `/api/games/${appId}`);
      expect(detailResponse.statusCode).toBe(200);
      const detail = (detailResponse.json() as { data: GameDetail }).data;
      const detailDynamicIds = detail.steamCollections
        .map((collection) => collection.id)
        .filter((id) => dynamicIds.includes(id))
        .sort();
      const expectedIds = dynamicIds.filter((id) => memberIds.get(id)!.includes(appId)).sort();
      expect(detailDynamicIds).toEqual(expectedIds);
    }
  });

  it("returns the normal empty state for an empty static or dynamic Collection", async () => {
    const { db, app } = harness();
    seedGame(db, 10, { name: "Alpha" });
    seedCollection(db, { id: "uc-empty-static", name: "Empty static" });
    seedCollection(db, {
      id: "uc-empty-dynamic",
      name: "Empty dynamic",
      filterSpec: filterSpec(group(2, [7])),
    });

    for (const id of ["uc-empty-static", "uc-empty-dynamic"]) {
      const response = await gamesFor(app, id);
      expect(response.body.data).toEqual([]);
      expect(response.body.pagination.totalItems).toBe(0);
    }
  });

  it("applies group combinators, ignores unsupported options, and falls back to added minus removed", async () => {
    const { db, app } = harness();
    seedGame(db, 10, {
      categories: ["Single-player", "Steam Achievements"],
      categoryIds: [2, 22],
    });
    seedGame(db, 20, { categories: ["Single-player"], categoryIds: [2] });
    seedGame(db, 30, { categories: ["Steam Achievements"], categoryIds: [22] });

    // AND: Single-player (7) AND Achievements (6), plus an unsupported option 12 (Deck).
    seedCollection(db, {
      id: "uc-and",
      name: "AND",
      filterSpec: filterSpec(group(2, [7, 6, 12], false)),
    });
    // OR: Single-player OR Achievements, with an unknown store tag ignored.
    seedCollection(db, {
      id: "uc-or",
      name: "OR",
      filterSpec: filterSpec([
        {},
        {},
        { options: [7, 6], union: true },
        {},
        { options: [999999], union: false },
      ]),
    });
    // Every option unsupported -> no constraint; falls back to added \ removed.
    seedCollection(db, {
      id: "uc-gaps",
      name: "Gaps",
      added: [10, 20],
      removed: [20],
      filterSpec: filterSpec([{}, { options: [6] }, { options: [99] }]),
    });

    expect((await gamesFor(app, "uc-and")).ids).toEqual([10]);
    expect((await gamesFor(app, "uc-or")).ids).toEqual([10, 20, 30]);
    const gaps = await gamesFor(app, "uc-gaps");
    expect(gaps.ids).toEqual([10]);
    const summary = await get(app, "/api/steam-collections/uc-gaps");
    expect((summary.json() as { data: SteamCollectionSummary }).data.unappliedCriteria).toEqual([
      "Play state",
      "Features",
    ]);
  });

  it("supports Store tag criteria from stored Tags and applies added and removed pins", async () => {
    const { db, app } = harness();
    seedGame(db, 10, { name: "Tagged A" });
    seedGame(db, 20, { name: "Tagged B" });
    seedGame(db, 30, { name: "Tagged C" });
    seedGame(db, 40, { name: "Action Game" });
    seedGame(db, 50, { name: "Pinned Game" });
    // Steam store tag 5537 is "Puzzle Platformer"; SteamSpy stores the hyphenated
    // spelling, which normalizes to the same comparison key.
    seedStoreTags(db, 10, ["Puzzle-Platformer"]);
    seedStoreTags(db, 20, ["Puzzle-Platformer"]);
    seedStoreTags(db, 30, ["Puzzle-Platformer"]);
    seedStoreTags(db, 40, ["Action"]);
    seedCollection(db, {
      id: "uc-puzzle",
      name: "Puzzle Platformer",
      added: [50],
      removed: [20],
      filterSpec: filterSpec([{}, {}, {}, {}, { options: [5537], union: false }]),
    });
    seedCollection(db, {
      id: "uc-puzzle-or-action",
      name: "Puzzle or Action",
      filterSpec: filterSpec([{}, {}, {}, {}, { options: [5537, 19], union: true }]),
    });
    seedCollection(db, {
      id: "uc-puzzle-and-action",
      name: "Puzzle and Action",
      filterSpec: filterSpec([{}, {}, {}, {}, { options: [5537, 19], union: false }]),
    });
    seedCollection(db, {
      id: "uc-unknown-tag",
      name: "Unknown tag",
      added: [40],
      filterSpec: filterSpec([{}, {}, {}, {}, { options: [999999], union: false }]),
    });

    const puzzle = await gamesFor(app, "uc-puzzle", "?pageSize=200&sort=appId&order=asc");
    expect(puzzle.ids).toEqual([10, 30, 50]);
    expect(puzzle.body.pagination.totalItems).toBe(3);
    expect((await gamesFor(app, "uc-puzzle-or-action", "?sort=appId&order=asc")).ids).toEqual([
      10, 20, 30, 40,
    ]);
    expect((await gamesFor(app, "uc-puzzle-and-action")).ids).toEqual([]);
    expect((await gamesFor(app, "uc-unknown-tag")).ids).toEqual([40]);

    const summary = await get(app, "/api/steam-collections/uc-puzzle");
    expect((summary.json() as { data: SteamCollectionSummary }).data).toMatchObject({
      gameCount: 3,
      unappliedCriteria: [],
    });
    const unknownSummary = await get(app, "/api/steam-collections/uc-unknown-tag");
    expect(
      (unknownSummary.json() as { data: SteamCollectionSummary }).data.unappliedCriteria,
    ).toEqual(["Store tags"]);

    const detail = (await get(app, "/api/games/10")).json() as { data: GameDetail };
    expect(detail.data.steamCollections.map((collection) => collection.id)).toContain("uc-puzzle");
    expect(await previewIds(app, [collectionRule("uc-puzzle")])).toEqual({
      ids: [10, 30, 50],
      totalItems: 3,
    });
  });

  it("applies app type only to system Collections and reports unmapped system app types", async () => {
    const { db, app } = harness();
    seedGame(db, 10, { type: "game" });
    seedGame(db, 20, { type: "dlc" });
    seedGame(db, 30, { type: "application" });
    seedCollection(db, {
      id: "type-games",
      name: "Games",
      kind: "system",
      filterSpec: filterSpec(group(0, [1])),
    });
    seedCollection(db, {
      id: "type-unknown",
      name: "Unknown app type",
      kind: "system",
      filterSpec: filterSpec(group(0, [999])),
    });
    seedCollection(db, {
      id: "uc-user-apptype",
      name: "User with app type",
      filterSpec: filterSpec(group(0, [1])),
    });

    expect((await gamesFor(app, "type-games")).ids).toEqual([10]);
    expect((await gamesFor(app, "uc-user-apptype")).ids).toEqual([]);
    const unknownSummary = await get(app, "/api/steam-collections/type-unknown");
    expect(
      (unknownSummary.json() as { data: SteamCollectionSummary }).data.unappliedCriteria,
    ).toEqual(["App type"]);
  });

  it("supports play state and treats missing local data as false", async () => {
    const { db, app } = harness();
    seedGame(db, 10, { installed: 1, playtime: 0, lastPlayed: null });
    seedGame(db, 20, { installed: 1, playtime: 60, lastPlayed: 1_700_000_000 });
    seedGame(db, 30, { installed: 0, playtime: 0, lastPlayed: null });
    seedGame(db, 40, { installed: null, playtime: 0, lastPlayed: null });
    seedCollection(db, {
      id: "uc-installed",
      name: "Installed",
      filterSpec: filterSpec(group(1, [1])),
    });
    seedCollection(db, {
      id: "uc-played",
      name: "Played",
      filterSpec: filterSpec(group(1, [3])),
    });
    seedCollection(db, {
      id: "uc-unplayed",
      name: "Unplayed",
      filterSpec: filterSpec(group(1, [4])),
    });

    expect((await gamesFor(app, "uc-installed")).ids).toEqual([10, 20]);
    expect((await gamesFor(app, "uc-played")).ids).toEqual([20]);
    expect((await gamesFor(app, "uc-unplayed")).ids).toEqual([10, 30]);
  });

  it("supports ReadyToPlay from manifest state flags", async () => {
    const { db, app } = harness();
    seedGame(db, 10, { installed: 1, stateFlags: 4 });
    seedGame(db, 20, { installed: 1, stateFlags: 2 });
    seedGame(db, 30, { installed: 0, stateFlags: 4 });
    seedCollection(db, {
      id: "uc-ready",
      name: "Ready to play",
      filterSpec: filterSpec(group(1, [2])),
    });

    expect((await gamesFor(app, "uc-ready")).ids).toEqual([10]);
  });

  it("parses Steam's supported_languages audio footnote without dropping the last language", async () => {
    const { db, app } = harness();
    seedGame(db, 10, {
      supportedLanguages:
        "English<strong>*</strong><br><strong>*</strong>languages with full audio support",
    });
    seedGame(db, 20, {
      supportedLanguages:
        "Japanese, Ukrainian<br><strong>*</strong>languages with full audio support",
    });
    seedCollection(db, {
      id: "uc-english",
      name: "English",
      filterSpec: filterSpec(group(7, [0])),
    });
    seedCollection(db, {
      id: "uc-japanese",
      name: "Japanese",
      filterSpec: filterSpec(group(7, [10])),
    });
    seedCollection(db, {
      id: "uc-ukrainian",
      name: "Ukrainian",
      filterSpec: filterSpec(group(7, [26])),
    });

    expect((await gamesFor(app, "uc-english")).ids).toEqual([10]);
    expect((await gamesFor(app, "uc-japanese")).ids).toEqual([20]);
    expect((await gamesFor(app, "uc-ukrainian")).ids).toEqual([20]);
  });

  it("evaluates ValidPlatform against the host platform, including non-Linux hosts", async () => {
    const { db, app } = harness();
    seedGame(db, 10, { platforms: { windows: true } });
    seedGame(db, 20, { platforms: { mac: true } });
    seedGame(db, 30, { platforms: { linux: true } });
    seedGame(db, 40, { platforms: { windows: true, linux: true } });
    seedCollection(db, {
      id: "uc-platform",
      name: "Valid platform",
      filterSpec: filterSpec(group(1, [5])),
    });

    expect(await withHostPlatform("win32", () => gamesFor(app, "uc-platform"))).toMatchObject({
      ids: [10, 40],
    });
    expect(await withHostPlatform("darwin", () => gamesFor(app, "uc-platform"))).toMatchObject({
      ids: [20],
    });
    expect(await withHostPlatform("linux", () => gamesFor(app, "uc-platform"))).toMatchObject({
      ids: [30, 40],
    });
    expect(await withHostPlatform("freebsd", () => gamesFor(app, "uc-platform"))).toMatchObject({
      ids: [],
    });
  });

  it("supports features, language map, accessibility categories, and reports gaps deterministically", async () => {
    const { db, app } = harness();
    seedGame(db, 10, {
      categories: ["Full controller support"],
      categoryIds: [28, 64],
      controllerSupport: "full",
      supportedLanguages: "English<strong>*</strong>, French",
    });
    seedGame(db, 20, {
      categories: ["Partial controller support"],
      categoryIds: [18],
      controllerSupport: "partial",
      supportedLanguages: "German",
    });

    seedCollection(db, {
      id: "uc-controller",
      name: "Controller",
      filterSpec: filterSpec(group(2, [1])),
    });
    seedCollection(db, {
      id: "uc-lang",
      name: "English",
      filterSpec: filterSpec(group(7, [0])),
    });
    seedCollection(db, {
      id: "uc-access",
      name: "Accessible",
      filterSpec: filterSpec(group(8, [64])),
    });
    seedCollection(db, {
      id: "uc-access-mixed",
      name: "Known and unknown accessibility",
      filterSpec: filterSpec(group(8, [64, 999])),
    });
    seedCollection(db, {
      id: "uc-gap-mix",
      name: "Gaps",
      filterSpec: filterSpec([
        {},
        {},
        { options: [1, 12, 99] },
        {},
        { options: [999999] },
        { options: [4000] },
        { options: [12345] },
        { options: [999] },
        { options: [999] },
      ]),
    });

    expect((await gamesFor(app, "uc-controller")).ids).toEqual([10]);
    expect((await gamesFor(app, "uc-lang")).ids).toEqual([10]);
    expect((await gamesFor(app, "uc-access")).ids).toEqual([10]);
    expect((await gamesFor(app, "uc-access-mixed")).ids).toEqual([10]);
    expect((await gamesFor(app, "uc-gap-mix")).ids).toEqual([10]);

    const accessSummary = await get(app, "/api/steam-collections/uc-access-mixed");
    expect(
      (accessSummary.json() as { data: SteamCollectionSummary }).data.unappliedCriteria,
    ).toEqual(["Accessibility"]);

    const gapSummary = await get(app, "/api/steam-collections/uc-gap-mix");
    expect((gapSummary.json() as { data: SteamCollectionSummary }).data.unappliedCriteria).toEqual([
      "Features",
      "Steam Deck compatibility",
      "Store tags",
      "Partner subscription",
      "Friends",
      "Language",
      "Accessibility",
    ]);
  });

  it("treats unmapped language and accessibility option IDs as unapplied gaps, not false", async () => {
    const { db, app } = harness();
    seedGame(db, 10, {
      categories: ["Single-player"],
      categoryIds: [2, 64],
      supportedLanguages: "English",
    });
    seedGame(db, 20, {
      categories: ["Single-player"],
      categoryIds: [2],
      supportedLanguages: "German",
    });
    seedCollection(db, {
      id: "uc-unknown-language",
      name: "Unknown language",
      filterSpec: filterSpec([{}, {}, { options: [7] }, {}, {}, {}, {}, { options: [999] }]),
    });
    seedCollection(db, {
      id: "uc-unknown-accessibility",
      name: "Unknown accessibility",
      filterSpec: filterSpec([{}, {}, { options: [7] }, {}, {}, {}, {}, {}, { options: [999] }]),
    });

    expect((await gamesFor(app, "uc-unknown-language")).ids).toEqual([10, 20]);
    expect((await gamesFor(app, "uc-unknown-accessibility")).ids).toEqual([10, 20]);

    for (const [id, expected] of [
      ["uc-unknown-language", ["Language"]],
      ["uc-unknown-accessibility", ["Accessibility"]],
    ] as const) {
      const summary = await get(app, `/api/steam-collections/${id}`);
      expect((summary.json() as { data: SteamCollectionSummary }).data.unappliedCriteria).toEqual(
        expected,
      );
    }
  });

  it("treats missing Metadata as false for supported predicates while keeping manual pins", async () => {
    const { db, app } = harness();
    seedGame(db, 10, { metadata: false });
    seedGame(db, 20, {
      categories: ["Single-player"],
      categoryIds: [2],
      controllerSupport: "full",
      supportedLanguages: "English",
      platforms: { linux: true },
    });
    seedCollection(db, {
      id: "uc-single",
      name: "Single-player",
      added: [10],
      filterSpec: filterSpec(group(2, [7])),
    });
    seedCollection(db, {
      id: "uc-access",
      name: "Accessible",
      filterSpec: filterSpec(group(8, [64])),
    });
    seedCollection(db, {
      id: "uc-linux",
      name: "Linux",
      filterSpec: filterSpec(group(1, [5])),
    });

    expect((await gamesFor(app, "uc-single")).ids).toEqual([10, 20]);
    expect((await gamesFor(app, "uc-access")).ids).toEqual([]);
    if (process.platform === "linux") {
      expect((await gamesFor(app, "uc-linux")).ids).toEqual([20]);
    }
  });

  it("narrows with strSearchText over normalized name and App ID", async () => {
    const { db, app } = harness();
    seedGame(db, 620, { name: "Portal 2", categories: [], categoryIds: [] });
    seedGame(db, 730, { name: "Counter-Strike 2", categories: [], categoryIds: [] });
    seedCollection(db, {
      id: "uc-search-name",
      name: "Search name",
      filterSpec: filterSpec([], "  PORTAL "),
    });
    seedCollection(db, {
      id: "uc-search-id",
      name: "Search id",
      filterSpec: filterSpec([], "73"),
    });

    expect((await gamesFor(app, "uc-search-name")).ids).toEqual([620]);
    expect((await gamesFor(app, "uc-search-id")).ids).toEqual([730]);
  });

  it("reflects local and Metadata changes at read time without storing membership rows", async () => {
    const { db, app } = harness();
    seedGame(db, 10, { categories: ["Single-player"], categoryIds: [2], installed: 0 });
    seedCollection(db, {
      id: "uc-single",
      name: "Single-player",
      filterSpec: filterSpec(group(2, [7])),
    });

    expect((await gamesFor(app, "uc-single")).ids).toEqual([10]);
    const membersBefore = db.raw
      .prepare("SELECT COUNT(*) AS count FROM steam_collection_games")
      .get() as { count: number };
    expect(membersBefore.count).toBe(0);

    db.raw
      .prepare(
        "UPDATE storefront_appdetails SET categories_json = '[]', raw_store_json = '{}' WHERE app_id = 10",
      )
      .run();
    expect((await gamesFor(app, "uc-single")).ids).toEqual([]);
    const membersAfter = db.raw
      .prepare("SELECT COUNT(*) AS count FROM steam_collection_games")
      .get() as { count: number };
    expect(membersAfter.count).toBe(0);
  });

  it("includes dynamic Collections in GameDetail using the shared membership and matches their Games view", async () => {
    const { db, app } = harness();
    seedGame(db, 10, {
      name: "Alpha",
      installed: 1,
      categories: ["Single-player"],
      categoryIds: [2],
    });
    seedGame(db, 20, {
      name: "Beta",
      installed: 0,
      categories: ["Steam Achievements"],
      categoryIds: [22],
    });
    seedGame(db, 30, { name: "Gamma", installed: 0, categories: [], categoryIds: [] });
    seedCollection(db, { id: "favorite", name: "Favorites", staticAdded: [10, 30] });
    // Supported Single-player (7) plus an unknown Store tags gap: the supported
    // criterion still resolves through Best-Effort Membership.
    seedCollection(db, {
      id: "uc-ready",
      name: "Ready picks",
      filterSpec: filterSpec([
        {},
        {},
        { options: [7], union: false },
        {},
        { options: [999999], union: false },
      ]),
    });
    // Only unsupported criteria: computed matches are empty, so membership falls
    // back to added minus removed.
    seedCollection(db, {
      id: "uc-gaps",
      name: "Gaps",
      added: [20, 30],
      removed: [30],
      filterSpec: filterSpec([{}, {}, {}, {}, { options: [999999] }]),
    });

    const detailFor = async (appId: number) => {
      const response = await get(app, `/api/games/${appId}`);
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain("filterGroups");
      expect(response.body).not.toContain("nFormatVersion");
      expect(response.body).not.toContain("rawValueJson");
      const detail = (response.json() as { data: GameDetail }).data;
      for (const collection of detail.steamCollections) {
        expect(Object.keys(collection).sort()).toEqual(["id", "kind", "name"]);
      }
      return detail.steamCollections;
    };

    expect(await detailFor(10)).toEqual([
      { id: "favorite", name: "Favorites", kind: "favorite" },
      { id: "uc-ready", name: "Ready picks", kind: "user" },
    ]);
    expect(await detailFor(20)).toEqual([{ id: "uc-gaps", name: "Gaps", kind: "user" }]);
    expect(await detailFor(30)).toEqual([{ id: "favorite", name: "Favorites", kind: "favorite" }]);

    for (const collectionId of ["favorite", "uc-ready", "uc-gaps"]) {
      const members = (await gamesFor(app, collectionId)).ids;
      for (const appId of [10, 20, 30]) {
        const detailCollections = await detailFor(appId);
        expect(
          detailCollections.some((collection) => collection.id === collectionId),
          `${appId} in ${collectionId}`,
        ).toBe(members.includes(appId));
      }
    }
  });
});

describe("steamCollection Rules use Best-Effort Membership", () => {
  it("previews dynamic membership alongside static membership and matches IDs case-sensitively", async () => {
    const { db, app } = harness();
    seedGame(db, 10, { categories: ["Single-player"], categoryIds: [2] });
    seedGame(db, 20, { categories: ["Single-player"], categoryIds: [2] });
    seedGame(db, 30, { categories: ["Co-op"], categoryIds: [9] });
    seedCollection(db, { id: "favorite", name: "Favorites", staticAdded: [10, 30] });
    seedCollection(db, {
      id: "uc-single",
      name: "Single-player",
      filterSpec: filterSpec(group(2, [7])),
    });
    // A different ID that differs only by case must be distinct.
    seedCollection(db, {
      id: "uc-Single",
      name: "Case variant",
      added: [30],
      filterSpec: filterSpec([{}, {}, { options: [99] }]),
    });

    expect((await previewIds(app, [collectionRule("uc-single")])).ids).toEqual([10, 20]);
    expect((await previewIds(app, [collectionRule("favorite")])).ids).toEqual([10, 30]);
    expect((await previewIds(app, [collectionRule("uc-Single")])).ids).toEqual([30]);
    expect((await previewIds(app, [collectionRule("UC-SINGLE")])).ids).toEqual([]);
    expect((await previewIds(app, [collectionRule("uc-missing")])).ids).toEqual([]);

    // Deleting a Collection removes it from Rule evaluation for both kinds.
    db.raw.prepare("DELETE FROM steam_collections WHERE id IN ('uc-single', 'favorite')").run();
    expect((await previewIds(app, [collectionRule("uc-single")])).ids).toEqual([]);
    expect((await previewIds(app, [collectionRule("favorite")])).ids).toEqual([]);
  });

  it("agrees across preview, Collection view, saved membership, and matchCount", async () => {
    const { db, app } = harness();
    seedGame(db, 10, { categories: ["Single-player"], categoryIds: [2] });
    seedGame(db, 20, { categories: ["Single-player"], categoryIds: [2] });
    seedGame(db, 30, { categories: ["Co-op"], categoryIds: [9] });
    seedCollection(db, { id: "favorite", name: "Favorites", staticAdded: [10, 30] });
    seedCollection(db, {
      id: "uc-single",
      name: "Single-player",
      added: [30],
      removed: [10],
      filterSpec: filterSpec(group(2, [7])),
    });

    const collectionView = await gamesFor(app, "uc-single", "?pageSize=200&sort=appId&order=asc");
    expect(collectionView.ids).toEqual([20, 30]);
    expect(collectionView.body.pagination.totalItems).toBe(2);

    const preview = await previewIds(app, [collectionRule("uc-single")]);
    expect(preview).toEqual({ ids: [20, 30], totalItems: 2 });

    const saved = await createSmartCollection(app, "Dynamic picks rule", [
      collectionRule("uc-single"),
    ]);
    const savedGames = await smartCollectionGames(app, saved.id);
    expect(savedGames).toEqual({ ids: [20, 30], totalItems: 2 });
    expect(await smartCollectionMatchCount(app, saved.id)).toBe(2);

    const staticView = await gamesFor(app, "favorite", "?pageSize=200&sort=appId&order=asc");
    expect(staticView.ids).toEqual([10, 30]);
    expect(await previewIds(app, [collectionRule("favorite")])).toEqual({
      ids: [10, 30],
      totalItems: 2,
    });
  });

  it("reflects Metadata and local play-state changes on the next Rule read without membership rows", async () => {
    const { db, app } = harness();
    seedGame(db, 10, { categories: ["Single-player"], categoryIds: [2], installed: 0 });
    seedGame(db, 20, { categories: ["Single-player"], categoryIds: [2], installed: 1 });
    seedCollection(db, {
      id: "uc-single",
      name: "Single-player",
      filterSpec: filterSpec(group(2, [7])),
    });
    seedCollection(db, {
      id: "uc-installed",
      name: "Installed",
      filterSpec: filterSpec(group(1, [1])),
    });

    const installedRule = await createSmartCollection(app, "Installed rule", [
      collectionRule("uc-installed"),
    ]);
    const singleRule = await createSmartCollection(app, "Single-player rule", [
      collectionRule("uc-single"),
    ]);

    const membershipRows = () =>
      (
        db.raw
          .prepare(
            "SELECT COUNT(*) AS count FROM steam_collection_games WHERE steam_collection_id IN (?, ?)",
          )
          .get("uc-single", "uc-installed") as { count: number }
      ).count;

    expect((await previewIds(app, [collectionRule("uc-installed")])).ids).toEqual([20]);
    expect((await smartCollectionGames(app, installedRule.id)).ids).toEqual([20]);
    expect(await smartCollectionMatchCount(app, installedRule.id)).toBe(1);
    expect((await gamesFor(app, "uc-installed")).ids).toEqual([20]);
    expect(membershipRows()).toBe(0);

    // A local play-state update changes dynamic membership on the next read.
    db.raw.prepare("UPDATE games SET installed = 1 WHERE app_id = 10").run();
    expect((await previewIds(app, [collectionRule("uc-installed")])).ids).toEqual([10, 20]);
    expect((await smartCollectionGames(app, installedRule.id)).ids).toEqual([10, 20]);
    expect(await smartCollectionMatchCount(app, installedRule.id)).toBe(2);
    expect((await gamesFor(app, "uc-installed")).ids).toEqual([10, 20]);

    // A Metadata update changes dynamic membership on the next read too.
    db.raw
      .prepare(
        "UPDATE storefront_appdetails SET categories_json = '[]', raw_store_json = '{}' WHERE app_id = 10",
      )
      .run();
    expect((await previewIds(app, [collectionRule("uc-single")])).ids).toEqual([20]);
    expect((await smartCollectionGames(app, singleRule.id)).ids).toEqual([20]);
    expect(await smartCollectionMatchCount(app, singleRule.id)).toBe(1);
    expect((await gamesFor(app, "uc-single")).ids).toEqual([20]);
    expect(membershipRows()).toBe(0);
  });
});
