import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openAppDatabase, type AppDatabase } from "../../src/server/db/database.ts";
import {
  defaultHltbDatasetMetaPath,
  loadHltbDataset,
  matchLibraryHltb,
  seedHltbDataset,
  type LoadedHltbDataset,
} from "../../src/server/hltb/dataset.ts";

const dirs: string[] = [];
const databases: AppDatabase[] = [];

afterEach(() => {
  while (databases.length > 0) {
    databases.pop()?.close();
  }
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "steam-cat-hltb-dataset-"));
  dirs.push(dir);
  return dir;
}

function database(dataDir = tempDir()): AppDatabase {
  const db = openAppDatabase({ dataDir, steamWebApiConfigured: false });
  databases.push(db);
  return db;
}

function writeDataset(
  dir: string,
  rows: string,
  meta: Record<string, unknown> = {
    version: "test-v1",
    source: "fixture",
    sourceCrawl: "2026-01-02T03:04:05Z",
    transformVersion: 1,
    rows: rows.trim().split("\n").length - 1,
    bytes: rows.length,
    sha256: "sha",
    generatedAt: "2026-01-02T03:04:05Z",
    notes: "fixture",
  },
  stem = "fixture.tsv",
): { datasetPath: string; metaPath: string } {
  const datasetPath = join(dir, stem);
  const metaPath = defaultHltbDatasetMetaPath(datasetPath);
  writeFileSync(datasetPath, rows, "utf8");
  writeFileSync(metaPath, JSON.stringify(meta), "utf8");
  return { datasetPath, metaPath };
}

const HEADER =
  "match_key\trelease_year\thltb_id\tkind\tmain_story_minutes\tmain_extras_minutes\tcompletionist_minutes\n";

function dataset(rows: LoadedHltbDataset["rows"], version = "test-v1"): LoadedHltbDataset {
  return {
    meta: {
      version,
      source: "fixture",
      sourceCrawl: "2026-01-02T03:04:05Z",
      transformVersion: 1,
      rows: rows.length,
      bytes: 0,
      sha256: "sha",
      generatedAt: "2026-01-02T03:04:05Z",
      notes: "fixture",
    },
    rows,
  };
}

function insertGame(
  db: AppDatabase,
  appId: number,
  name: string,
  releaseYear: number | null = null,
  nameSource = "storefront",
): void {
  db.raw
    .prepare(
      `INSERT INTO games (app_id, name, name_key, name_source, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?, 1, 1)`,
    )
    .run(appId, name, name.toLowerCase(), nameSource);
  if (releaseYear !== null) {
    db.raw
      .prepare(
        "INSERT INTO storefront_appdetails (app_id, release_year, updated_at) VALUES (?, ?, 1)",
      )
      .run(appId, releaseYear);
  }
}

describe("loadHltbDataset", () => {
  it("reads the TSV and its meta file", () => {
    const dir = tempDir();
    const { datasetPath } = writeDataset(
      dir,
      `${HEADER}portal 2\t2011\t7231\tgame\t512\t826\t1378\n`,
    );
    const loaded = loadHltbDataset(datasetPath);
    expect(loaded?.meta.version).toBe("test-v1");
    expect(loaded?.rows).toEqual([
      {
        matchKey: "portal 2",
        releaseYear: 2011,
        hltbId: 7231,
        kind: "game",
        mainStoryMinutes: 512,
        mainExtrasMinutes: 826,
        completionistMinutes: 1378,
      },
    ]);
  });

  it("skips malformed lines without failing the snapshot", () => {
    const dir = tempDir();
    const { datasetPath } = writeDataset(
      dir,
      [
        HEADER.trim(),
        "",
        "too\tfew\tcolumns",
        "\t2011\t1\tgame\t60\t",
        "bad id\t2011\t0\tgame\t60\t",
        "bad key\t2011\tnope\tgame\t60\t",
        "valid\t2011\t7\tgame\t\t90\t",
        "",
      ].join("\n"),
    );
    const loaded = loadHltbDataset(datasetPath);
    expect(loaded?.rows).toEqual([
      {
        matchKey: "valid",
        releaseYear: 2011,
        hltbId: 7,
        kind: "game",
        mainStoryMinutes: null,
        mainExtrasMinutes: 90,
        completionistMinutes: null,
      },
    ]);
  });

  it("normalizes contradictory triples and drops rows without a valid estimate", () => {
    const dir = tempDir();
    const { datasetPath } = writeDataset(
      dir,
      [
        HEADER.trim(),
        "contradictory\t2011\t10\tgame\t900\t800\t700",
        "partial\t9999\t11\tgame\t\t0\t100001",
        "valid\t2011\t12\tgame\t100000\t\t",
      ].join("\n"),
    );
    const loaded = loadHltbDataset(datasetPath);
    expect(loaded?.rows).toEqual([
      {
        matchKey: "contradictory",
        releaseYear: 2011,
        hltbId: 10,
        kind: "game",
        mainStoryMinutes: 900,
        mainExtrasMinutes: null,
        completionistMinutes: null,
      },
      {
        matchKey: "valid",
        releaseYear: 2011,
        hltbId: 12,
        kind: "game",
        mainStoryMinutes: 100_000,
        mainExtrasMinutes: null,
        completionistMinutes: null,
      },
    ]);
  });

  it("returns null when the snapshot or meta is missing or malformed", () => {
    const dir = tempDir();
    expect(loadHltbDataset(join(dir, "missing.tsv"))).toBeNull();

    const noMeta = writeDataset(dir, `${HEADER}portal 2\t2011\t7231\tgame\t512\t\t\n`);
    rmSync(noMeta.metaPath);
    expect(loadHltbDataset(noMeta.datasetPath)).toBeNull();

    const badMeta = writeDataset(dir, `${HEADER}portal 2\t2011\t7231\tgame\t512\t\t\n`, {
      version: 1,
    });
    expect(loadHltbDataset(badMeta.datasetPath)).toBeNull();

    const brokenJson = join(dir, "broken.tsv");
    writeFileSync(brokenJson, HEADER);
    writeFileSync(join(dir, "broken.meta.json"), "{not json");
    expect(loadHltbDataset(brokenJson)).toBeNull();

    const unreadable = join(dir, "directory.tsv");
    mkdirSync(unreadable);
    writeFileSync(join(dir, "directory.meta.json"), JSON.stringify({ version: "x", rows: 0 }));
    expect(loadHltbDataset(unreadable)).toBeNull();
  });

  it("derives the meta path for any dataset extension", () => {
    expect(defaultHltbDatasetMetaPath("/data/hltb-dataset.tsv")).toBe(
      "/data/hltb-dataset.meta.json",
    );
    expect(defaultHltbDatasetMetaPath("/data/snapshot.csv")).toBe("/data/snapshot.meta.json");
    expect(defaultHltbDatasetMetaPath("/data.v1/snapshot")).toBe("/data.v1/snapshot.meta.json");
  });
});

describe("seedHltbDataset", () => {
  const rows = [
    {
      matchKey: "portal 2",
      releaseYear: 2011,
      hltbId: 7231,
      kind: "game",
      mainStoryMinutes: 512,
      mainExtrasMinutes: 826,
      completionistMinutes: 1378,
    },
  ];

  it("seeds once per version and reseeds atomically on a version change", () => {
    const db = database();
    let now = 100;
    const first = seedHltbDataset(db.raw, dataset(rows), () => now);
    expect(first).toEqual({ seeded: true, rows: 1, version: "test-v1" });
    expect(
      db.raw
        .prepare("SELECT version, row_count, source, crawled_at, seeded_at FROM hltb_dataset_meta")
        .get(),
    ).toEqual({
      version: "test-v1",
      row_count: 1,
      source: "fixture",
      crawled_at: "2026-01-02T03:04:05Z",
      seeded_at: 100,
    });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM hltb_dataset").get()).toEqual({ n: 1 });

    now = 200;
    const second = seedHltbDataset(db.raw, dataset(rows), () => now);
    expect(second).toEqual({ seeded: false, rows: 1, version: "test-v1" });
    expect(db.raw.prepare("SELECT seeded_at FROM hltb_dataset_meta").get()).toEqual({
      seeded_at: 100,
    });

    const nextRows = [
      ...rows,
      {
        matchKey: "mystery game",
        releaseYear: 2024,
        hltbId: 9001,
        kind: "game",
        mainStoryMinutes: 60,
        mainExtrasMinutes: null,
        completionistMinutes: null,
      },
    ];
    const third = seedHltbDataset(db.raw, dataset(nextRows, "test-v2"), () => now);
    expect(third).toEqual({ seeded: true, rows: 2, version: "test-v2" });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM hltb_dataset").get()).toEqual({ n: 2 });
    expect(
      db.raw.prepare("SELECT version, row_count, seeded_at FROM hltb_dataset_meta").get(),
    ).toEqual({ version: "test-v2", row_count: 2, seeded_at: 200 });
  });

  it("leaves the previous snapshot intact when a reseed fails", () => {
    const db = database();
    seedHltbDataset(db.raw, dataset(rows), () => 100);
    const broken = dataset(
      [
        ...rows,
        {
          matchKey: "broken",
          releaseYear: 2024,
          hltbId: 9001,
          kind: "game",
          mainStoryMinutes: 0,
          mainExtrasMinutes: null,
          completionistMinutes: null,
        },
      ],
      "test-v2",
    );
    expect(() => seedHltbDataset(db.raw, broken, () => 200)).toThrow(/CHECK constraint failed/);
    expect(db.raw.prepare("SELECT hltb_id FROM hltb_dataset").all()).toEqual([{ hltb_id: 7231 }]);
    expect(
      db.raw.prepare("SELECT version, row_count, seeded_at FROM hltb_dataset_meta").get(),
    ).toEqual({ version: "test-v1", row_count: 1, seeded_at: 100 });
  });
});

describe("matchLibraryHltb", () => {
  function seeded(): AppDatabase {
    const db = database();
    seedHltbDataset(
      db.raw,
      dataset([
        {
          matchKey: "portal 2",
          releaseYear: 2011,
          hltbId: 7231,
          kind: "game",
          mainStoryMinutes: 512,
          mainExtrasMinutes: 826,
          completionistMinutes: 1378,
        },
        {
          matchKey: "portal 2",
          releaseYear: 2016,
          hltbId: 9999,
          kind: "game",
          mainStoryMinutes: 900,
          mainExtrasMinutes: null,
          completionistMinutes: null,
        },
        {
          matchKey: "mystery game",
          releaseYear: null,
          hltbId: 9001,
          kind: "game",
          mainStoryMinutes: 60,
          mainExtrasMinutes: null,
          completionistMinutes: null,
        },
        {
          matchKey: "old game",
          releaseYear: 1993,
          hltbId: 9002,
          kind: "game",
          mainStoryMinutes: 100,
          mainExtrasMinutes: null,
          completionistMinutes: null,
        },
      ]),
    );
    return db;
  }

  it("fills a unique exact-year match as high and skips a far year", () => {
    const db = seeded();
    insertGame(db, 620, "Portal 2", 2011);
    insertGame(db, 700, "Old Game", 2016);
    insertGame(db, 701, "Portal 2", 2010);
    insertGame(db, 702, "Mystery Game", null);

    expect(matchLibraryHltb(db.raw, () => 500)).toEqual({ considered: 4, matched: 3 });
    expect(
      db.raw
        .prepare(
          "SELECT app_id, hltb_id, confidence, method, main_story_minutes FROM hltb_times ORDER BY app_id",
        )
        .all(),
    ).toEqual([
      {
        app_id: 620,
        hltb_id: 7231,
        confidence: "high",
        method: "dataset",
        main_story_minutes: 512,
      },
      {
        app_id: 701,
        hltb_id: 7231,
        confidence: "medium",
        method: "dataset",
        main_story_minutes: 512,
      },
      {
        app_id: 702,
        hltb_id: 9001,
        confidence: "medium",
        method: "dataset",
        main_story_minutes: 60,
      },
    ]);
  });

  it("skips placeholder names and never overwrites an existing row", () => {
    const db = seeded();
    insertGame(db, 620, "Portal 2", 2011, "placeholder");
    insertGame(db, 621, "Portal 2", 2011);
    insertGame(db, 622, "Mystery Game", null);
    db.raw
      .prepare(
        `INSERT INTO hltb_times
           (app_id, hltb_id, main_story_minutes, confidence, method, created_at, updated_at)
         VALUES (621, 42, 300, 'exact', 'steam_app_id', 1, 1)`,
      )
      .run();

    expect(matchLibraryHltb(db.raw, () => 500)).toEqual({ considered: 1, matched: 1 });
    expect(
      db.raw.prepare("SELECT app_id, hltb_id, confidence FROM hltb_times ORDER BY app_id").all(),
    ).toEqual([
      { app_id: 621, hltb_id: 42, confidence: "exact" },
      { app_id: 622, hltb_id: 9001, confidence: "medium" },
    ]);
  });

  it("is idempotent and counts only newly inserted rows", () => {
    const db = seeded();
    insertGame(db, 620, "Portal 2", 2011);
    expect(matchLibraryHltb(db.raw, () => 500)).toEqual({ considered: 1, matched: 1 });
    expect(matchLibraryHltb(db.raw, () => 600)).toEqual({ considered: 0, matched: 0 });
  });
});
