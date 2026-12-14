import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type BetterSqlite3 from "better-sqlite3";
import { sql, type SqlBool } from "kysely";
import {
  chooseHltbCandidate,
  hltbMatchKey,
  type HltbCandidate,
  type HltbMatchDecision,
} from "../../shared/hltb.ts";
import { allSync, queryFor } from "../db/query.ts";

export interface HltbDatasetMeta {
  version: string;
  source: string;
  sourceCrawl: string | null;
  transformVersion: number;
  rows: number;
  bytes: number;
  sha256: string;
  generatedAt: string;
  notes: string;
}

export interface HltbDatasetRow extends HltbCandidate {
  matchKey: string;
}

export interface LoadedHltbDataset {
  meta: HltbDatasetMeta;
  rows: HltbDatasetRow[];
}

export interface HltbDatasetMatchResult {
  considered: number;
  matched: number;
}

export interface HltbDatasetSeeded {
  seeded: boolean;
  rows: number;
  version: string;
}

/** The bundled snapshot next to the package's `resources/` directory. */
export function defaultHltbDatasetPath(): string {
  return resolve(import.meta.dirname, "../../../resources/hltb-dataset.tsv");
}

export function defaultHltbDatasetMetaPath(datasetPath = defaultHltbDatasetPath()): string {
  const slash = Math.max(datasetPath.lastIndexOf("/"), datasetPath.lastIndexOf("\\"));
  const dot = datasetPath.lastIndexOf(".");
  const stem = dot > slash ? datasetPath.slice(0, dot) : datasetPath;
  return `${stem}.meta.json`;
}

function parseIntOrNull(value: string | undefined): number | null {
  const trimmed = (value ?? "").trim();
  if (trimmed === "") {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function parseMinutesOrNull(value: string | undefined): number | null {
  const parsed = parseIntOrNull(value);
  return parsed !== null && parsed >= 1 && parsed <= 100_000 ? parsed : null;
}

function parseReleaseYearOrNull(value: string | undefined): number | null {
  const parsed = parseIntOrNull(value);
  return parsed !== null && parsed >= 1000 && parsed <= 9999 ? parsed : null;
}

function normalizeTriple(
  main: number | null,
  extras: number | null,
  completionist: number | null,
): { main: number | null; extras: number | null; completionist: number | null } {
  let nextExtras = extras;
  let nextCompletionist = completionist;
  if (main !== null && nextExtras !== null && main > nextExtras) {
    nextExtras = null;
  }
  if (nextExtras !== null && nextCompletionist !== null && nextExtras > nextCompletionist) {
    nextCompletionist = null;
  }
  if (main !== null && nextCompletionist !== null && main > nextCompletionist) {
    nextCompletionist = null;
  }
  return { main, extras: nextExtras, completionist: nextCompletionist };
}

/**
 * Read the compact TSV and its meta file. A missing or malformed snapshot is a
 * skipped feature, not a startup failure: snapshot matching is skipped and the
 * live lookup can still fill gaps.
 */
export function loadHltbDataset(
  datasetPath = defaultHltbDatasetPath(),
  metaPath = defaultHltbDatasetMetaPath(datasetPath),
): LoadedHltbDataset | null {
  if (!existsSync(datasetPath) || !existsSync(metaPath)) {
    return null;
  }
  let meta: HltbDatasetMeta;
  try {
    meta = JSON.parse(readFileSync(metaPath, "utf8")) as HltbDatasetMeta;
  } catch {
    return null;
  }
  if (typeof meta.version !== "string" || typeof meta.rows !== "number") {
    return null;
  }

  let text: string;
  try {
    text = readFileSync(datasetPath, "utf8");
  } catch {
    return null;
  }

  const rows: HltbDatasetRow[] = [];
  const lines = text.split("\n");
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined || line === "") {
      continue;
    }
    const cells = line.split("\t");
    if (cells.length < 7) {
      continue;
    }
    const matchKey = cells[0]!;
    const hltbId = parseIntOrNull(cells[2]);
    if (matchKey === "" || hltbId === null || hltbId <= 0 || hltbId > 2_147_483_647) {
      continue;
    }
    const triple = normalizeTriple(
      parseMinutesOrNull(cells[4]),
      parseMinutesOrNull(cells[5]),
      parseMinutesOrNull(cells[6]),
    );
    if (triple.main === null && triple.extras === null && triple.completionist === null) {
      continue;
    }
    rows.push({
      matchKey,
      hltbId,
      releaseYear: parseReleaseYearOrNull(cells[1]),
      kind: cells[3]?.trim() || "game",
      mainStoryMinutes: triple.main,
      mainExtrasMinutes: triple.extras,
      completionistMinutes: triple.completionist,
    });
  }
  return { meta, rows };
}

/**
 * Seed the snapshot once per dataset version. The reference table is replaced
 * atomically, never merged: the bundled file is the only source.
 */
export function seedHltbDataset(
  db: BetterSqlite3.Database,
  dataset: LoadedHltbDataset,
  now: () => number = () => Math.floor(Date.now() / 1000),
): HltbDatasetSeeded {
  const current = db
    .prepare("SELECT version, row_count FROM hltb_dataset_meta WHERE singleton = 1")
    .get() as { version: string; row_count: number } | undefined;
  if (current !== undefined && current.version === dataset.meta.version) {
    return { seeded: false, rows: current.row_count, version: current.version };
  }

  const insert = db.prepare(
    `INSERT INTO hltb_dataset
       (hltb_id, match_key, release_year, kind,
        main_story_minutes, main_extras_minutes, completionist_minutes)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const seededAt = now();
  db.transaction(() => {
    db.prepare("DELETE FROM hltb_dataset").run();
    for (const row of dataset.rows) {
      insert.run(
        row.hltbId,
        row.matchKey,
        row.releaseYear,
        row.kind,
        row.mainStoryMinutes,
        row.mainExtrasMinutes,
        row.completionistMinutes,
      );
    }
    db.prepare(
      `INSERT INTO hltb_dataset_meta
         (singleton, version, source, crawled_at, seeded_at, row_count)
       VALUES (1, ?, ?, ?, ?, ?)
       ON CONFLICT(singleton) DO UPDATE SET
         version = excluded.version,
         source = excluded.source,
         crawled_at = excluded.crawled_at,
         seeded_at = excluded.seeded_at,
         row_count = excluded.row_count`,
    ).run(
      dataset.meta.version,
      dataset.meta.source,
      dataset.meta.sourceCrawl,
      seededAt,
      dataset.rows.length,
    );
  })();
  return { seeded: true, rows: dataset.rows.length, version: dataset.meta.version };
}

interface UnmatchedGame {
  app_id: number;
  name: string;
  release_year: number | null;
}

type DatasetCandidate = HltbCandidate;

/** * Fill HLTB Time for Games that have none, using the bundled snapshot.
 *
 * Matching is title-first: the normalized title is the lookup key, and when
 * several HLTB records share it the closest release year wins. A gap over
 * `HLTB_MAX_YEAR_DISTANCE`, or several candidates with no Steam year, is left
 * to the explicit live lookup. Existing rows are never overwritten, regardless
 * of how they were written.
 */
export function matchLibraryHltb(
  db: BetterSqlite3.Database,
  now: () => number = () => Math.floor(Date.now() / 1000),
): HltbDatasetMatchResult {
  const games = allSync<UnmatchedGame>(
    db,
    queryFor(db)
      .selectFrom("games as g")
      .leftJoin("storefront_appdetails as sf", "sf.app_id", "g.app_id")
      .select(["g.app_id as app_id", "g.name as name", "sf.release_year as release_year"])
      .where("g.name_source", "!=", "placeholder")
      .where(sql<SqlBool>`NOT EXISTS (SELECT 1 FROM hltb_times h WHERE h.app_id = g.app_id)`)
      .compile(),
  );

  const selectCandidates = db.prepare(
    `SELECT hltb_id AS hltbId, release_year AS releaseYear, kind,
            main_story_minutes AS mainStoryMinutes,
            main_extras_minutes AS mainExtrasMinutes,
            completionist_minutes AS completionistMinutes
     FROM hltb_dataset
     WHERE match_key = ?
     ORDER BY hltb_id`,
  );
  const insert = db.prepare(
    `INSERT OR IGNORE INTO hltb_times
       (app_id, hltb_id, main_story_minutes, main_extras_minutes, completionist_minutes,
        confidence, method, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'dataset', ?, ?)`,
  );
  const at = now();
  let matched = 0;
  db.transaction(() => {
    for (const game of games) {
      const key = hltbMatchKey(game.name);
      if (key === "") {
        continue;
      }
      const candidates = selectCandidates.all(key) as DatasetCandidate[];
      const decision: HltbMatchDecision | null = chooseHltbCandidate(candidates, game.release_year);
      if (decision === null) {
        continue;
      }
      const result = insert.run(
        game.app_id,
        decision.candidate.hltbId,
        decision.candidate.mainStoryMinutes,
        decision.candidate.mainExtrasMinutes,
        decision.candidate.completionistMinutes,
        decision.confidence,
        at,
        at,
      );
      if (result.changes > 0) {
        matched += 1;
      }
    }
  })();
  return { considered: games.length, matched };
}
