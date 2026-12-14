import type BetterSqlite3 from "better-sqlite3";
import { sql, type SqlBool } from "kysely";
import type { HltbConfidence } from "../../shared/hltb.ts";
import type {
  HltbLookupRun,
  HltbSourceStatus,
  HltbStatus,
  RefreshStatus,
} from "../../shared/types.ts";
import type { Logger } from "pino";
import { allSync, firstSync, queryFor } from "../db/query.ts";
import type { DatabaseSchema } from "../db/schema.ts";
import { HttpError } from "../errors.ts";
import { toIsoTimestamp as toIso } from "../timestamps.ts";
import {
  defaultHltbDatasetPath,
  loadHltbDataset,
  matchLibraryHltb,
  seedHltbDataset,
  type HltbDatasetMatchResult,
} from "./dataset.ts";
import {
  HltbBlockedError,
  HltbLiveSource,
  HltbRateLimitedError,
  type HltbLiveResult,
} from "./live.ts";

export interface HltbServiceOptions {
  db: BetterSqlite3.Database;
  logger?: Logger;
  /** `null` disables the bundled dataset; tests use a fixture path. */
  datasetPath?: string | null;
  liveSource?: HltbLiveSource | null;
  now?: () => number;
}

interface LookupRunRow {
  id: number;
  status: string;
  started_at: number;
  finished_at: number | null;
  total: number;
  done: number;
  matched: number;
  unmatched: number;
  failed: number;
  error_code: string | null;
  error_message: string | null;
}

interface LookupGame {
  app_id: number;
  name: string;
}

function toLookupRun(row: LookupRunRow): HltbLookupRun {
  return {
    id: String(row.id),
    status: row.status as RefreshStatus,
    startedAt: toIso(row.started_at) as string,
    finishedAt: toIso(row.finished_at),
    total: row.total,
    done: row.done,
    matched: row.matched,
    unmatched: row.unmatched,
    failed: row.failed,
    error:
      row.error_code === null
        ? null
        : {
            code: row.error_code,
            message: row.error_message ?? "The HLTB lookup did not finish.",
          },
  };
}

/**
 * The v2 HLTB seam service: the bundled snapshot and the explicit live lookup. It is not a Refresh source and never touches
 * `refresh_runs` or `source_state`.
 */
export class HltbService {
  private readonly db: BetterSqlite3.Database;
  private readonly logger: Logger | undefined;
  private readonly datasetPath: string | null;
  private readonly liveSource: HltbLiveSource | null;
  private readonly now: () => number;
  private closed = false;
  private activeRun: Promise<void> | null = null;

  constructor(options: HltbServiceOptions) {
    this.db = options.db;
    this.logger = options.logger;
    this.datasetPath =
      options.datasetPath === undefined ? defaultHltbDatasetPath() : options.datasetPath;
    this.liveSource = options.liveSource ?? null;
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
  }

  /** Seed the snapshot, fill missing matches, and recover interrupted runs. */
  initialize(): void {
    this.markInterruptedRuns();
    if (this.datasetPath !== null) {
      const dataset = loadHltbDataset(this.datasetPath);
      if (dataset === null) {
        this.logger?.warn({ datasetPath: this.datasetPath }, "bundled HLTB dataset unavailable");
      } else {
        const seeded = seedHltbDataset(this.db, dataset, this.now);
        this.logger?.info(
          { rows: seeded.rows, version: seeded.version, seeded: seeded.seeded },
          "bundled HLTB dataset ready",
        );
        this.matchLibrary();
      }
    }
  }

  matchLibrary(): HltbDatasetMatchResult {
    return matchLibraryHltb(this.db, this.now);
  }

  /** Clear every row, including rows for Games no longer in the Library. */
  clearAll(): void {
    this.db.prepare("DELETE FROM hltb_times").run();
  }

  status(): HltbStatus {
    const counts = firstSync<{
      withTimes: number;
      withoutTimes: number;
      exact: number;
      high: number;
      medium: number;
      lastUpdatedAt: number | null;
    }>(
      this.db,
      queryFor(this.db)
        .selectFrom("games as g")
        .leftJoin("hltb_times as h", "h.app_id", "g.app_id")
        .select(sql<number>`SUM(CASE WHEN h.app_id IS NULL THEN 0 ELSE 1 END)`.as("withTimes"))
        .select(sql<number>`SUM(CASE WHEN h.app_id IS NULL THEN 1 ELSE 0 END)`.as("withoutTimes"))
        .select(sql<number>`SUM(CASE WHEN h.confidence = 'exact' THEN 1 ELSE 0 END)`.as("exact"))
        .select(sql<number>`SUM(CASE WHEN h.confidence = 'high' THEN 1 ELSE 0 END)`.as("high"))
        .select(sql<number>`SUM(CASE WHEN h.confidence = 'medium' THEN 1 ELSE 0 END)`.as("medium"))
        .select(sql<number | null>`MAX(h.updated_at)`.as("lastUpdatedAt"))
        .compile(),
    );
    const dataset = firstSync<{ row_count: number; version: string; crawled_at: string | null }>(
      this.db,
      queryFor(this.db)
        .selectFrom("hltb_dataset_meta")
        .select(["row_count", "version", "crawled_at"])
        .where("singleton", "=", 1)
        .compile(),
    );
    const source = firstSync<{
      status: HltbSourceStatus;
      last_success_at: number | null;
      last_attempt_at: number | null;
      retry_after_at: number | null;
      last_error: string | null;
    }>(
      this.db,
      queryFor(this.db)
        .selectFrom("hltb_source_state")
        .select(["status", "last_success_at", "last_attempt_at", "retry_after_at", "last_error"])
        .where("singleton", "=", 1)
        .compile(),
    );
    const active = this.readRun(true);
    const last = this.readRun(false);
    return {
      withTimes: Number(counts?.withTimes ?? 0),
      withoutTimes: Number(counts?.withoutTimes ?? 0),
      confidence: {
        exact: Number(counts?.exact ?? 0),
        high: Number(counts?.high ?? 0),
        medium: Number(counts?.medium ?? 0),
      },
      lastUpdatedAt: toIso(counts?.lastUpdatedAt ?? null),
      dataset: {
        rows: dataset?.row_count ?? 0,
        version: dataset?.version ?? null,
        crawledAt: dataset?.crawled_at ?? null,
      },
      source: {
        status: source?.status ?? "unknown",
        lastSuccessAt: toIso(source?.last_success_at ?? null),
        lastAttemptAt: toIso(source?.last_attempt_at ?? null),
        retryAfterAt: toIso(source?.retry_after_at ?? null),
        lastError: source?.last_error ?? null,
      },
      activeLookup: active,
      lastLookup: last,
    };
  }

  private readRetryAfterAt(): number | null {
    const row = firstSync<{ retry_after_at: number | null }>(
      this.db,
      queryFor(this.db)
        .selectFrom("hltb_source_state")
        .select("retry_after_at")
        .where("singleton", "=", 1)
        .compile(),
    );
    return row?.retry_after_at ?? null;
  }

  private readRun(active: boolean): HltbLookupRun | null {
    let query = queryFor(this.db).selectFrom("hltb_lookup_runs").selectAll();
    if (active) {
      query = query.where(sql<SqlBool>`status IN ('queued', 'running')`);
    }
    const row = firstSync<LookupRunRow>(this.db, query.orderBy("id", "desc").limit(1).compile());
    return row === undefined ? null : toLookupRun(row);
  }

  lookupRun(id: number): HltbLookupRun | null {
    const row = firstSync<LookupRunRow>(
      this.db,
      queryFor(this.db).selectFrom("hltb_lookup_runs").selectAll().where("id", "=", id).compile(),
    );
    return row === undefined ? null : toLookupRun(row);
  }

  startLookup(appIds?: readonly number[]): HltbLookupRun {
    if (this.liveSource === null) {
      throw new HttpError(409, "HLTB_LOOKUP_DISABLED", "HLTB live lookup is not configured.");
    }
    if (this.readRun(true) !== null) {
      throw new HttpError(409, "HLTB_LOOKUP_IN_PROGRESS", "An HLTB lookup is already running.");
    }
    const at = this.now();
    const retryAfterAt = this.readRetryAfterAt();
    if (retryAfterAt !== null && retryAfterAt > at) {
      throw new HttpError(
        409,
        "HLTB_LOOKUP_DEFERRED",
        `How Long To Beat asked for a pause until ${toIso(retryAfterAt)}.`,
        { details: { retryAfterAt: toIso(retryAfterAt) } },
      );
    }
    const games = this.selectLookupGames(appIds);
    const info = this.db
      .prepare(`INSERT INTO hltb_lookup_runs (status, started_at, total) VALUES ('queued', ?, ?)`)
      .run(at, games.length);
    const id = Number(info.lastInsertRowid);
    // The source keeps its last recorded health until this run has an outcome;
    // queueing is not a partial failure.
    this.db
      .prepare(
        `UPDATE hltb_source_state
            SET last_attempt_at = ?, retry_after_at = NULL
          WHERE singleton = 1`,
      )
      .run(at);
    const run = this.lookupRun(id)!;
    const job = this.runLookup(id, games).catch((error: unknown) => {
      this.logger?.warn({ runId: id, err: error }, "HLTB lookup failed");
    });
    this.activeRun = job;
    void job;
    return run;
  }

  /** Test seam: resolve after the active background loop settles. */
  async whenIdle(): Promise<void> {
    await this.activeRun;
  }

  private selectLookupGames(appIds?: readonly number[]): LookupGame[] {
    let query = queryFor(this.db)
      .selectFrom("games as g")
      .select(["g.app_id as app_id", "g.name as name"])
      .where(sql<SqlBool>`NOT EXISTS (SELECT 1 FROM hltb_times h WHERE h.app_id = g.app_id)`)
      .where("g.name_source", "!=", "placeholder");
    if (appIds !== undefined && appIds.length > 0) {
      query = query.where("g.app_id", "in", [...appIds]);
    }
    return allSync<LookupGame>(this.db, query.orderBy("g.app_id", "asc").limit(5_000).compile());
  }

  private async runLookup(id: number, games: readonly LookupGame[]): Promise<void> {
    if (this.liveSource === null) {
      return;
    }
    this.db.prepare(`UPDATE hltb_lookup_runs SET status = 'running' WHERE id = ?`).run(id);
    let matched = 0;
    let unmatched = 0;
    let failed = 0;
    let consecutiveFailures = 0;
    let done = 0;
    let runError: { code: string; message: string } | null = null;
    let sourceError: {
      status: HltbSourceStatus;
      retryAfterAt: number | null;
      message: string;
    } | null = null;

    const finish = (status: "succeeded" | "partial" | "failed"): void => {
      const finishedAt = this.now();
      this.db
        .prepare(
          `UPDATE hltb_lookup_runs SET
             status = ?, finished_at = ?, done = ?, matched = ?, unmatched = ?, failed = ?,
             error_code = ?, error_message = ?
           WHERE id = ?`,
        )
        .run(
          status,
          finishedAt,
          done,
          matched,
          unmatched,
          failed,
          runError?.code ?? null,
          runError?.message ?? null,
          id,
        );
      if (sourceError === null) {
        this.db
          .prepare(
            `UPDATE hltb_source_state SET
               status = ?, last_success_at = ?, last_attempt_at = ?, retry_after_at = NULL,
               last_error = NULL
             WHERE singleton = 1`,
          )
          .run(status === "succeeded" ? "ok" : "partial", finishedAt, finishedAt);
      } else {
        this.db
          .prepare(
            `UPDATE hltb_source_state SET status = ?, last_attempt_at = ?, retry_after_at = ?,
               last_error = ?
             WHERE singleton = 1`,
          )
          .run(sourceError.status, finishedAt, sourceError.retryAfterAt, sourceError.message);
      }
      this.logger?.info(
        { runId: id, status, total: games.length, done, matched, unmatched, failed },
        "HLTB lookup finished",
      );
    };

    try {
      for (const game of games) {
        if (this.closed) {
          // The next startup marks the still-running record INTERRUPTED; SQLite
          // may already be closed by the time an in-flight request returns.
          return;
        }
        let result: HltbLiveResult;
        try {
          result = await this.liveSource.lookup(game.app_id, game.name);
          consecutiveFailures = 0;
        } catch (error) {
          if (this.closed) {
            return;
          }
          if (error instanceof HltbRateLimitedError) {
            done += 1;
            runError = {
              code: "HLTB_RATE_LIMITED",
              message: "How Long To Beat rate-limited the lookup. Retry later.",
            };
            sourceError = {
              status: "rate_limited",
              retryAfterAt: this.now() + (error.retryAfterSeconds ?? 60),
              message: runError.message,
            };
            finish("partial");
            return;
          }
          if (error instanceof HltbBlockedError) {
            done += 1;
            runError = {
              code: "HLTB_BLOCKED",
              message: "How Long To Beat returned its client challenge. The lookup stopped.",
            };
            sourceError = {
              status: "blocked",
              retryAfterAt: this.now() + 900,
              message: runError.message,
            };
            finish("partial");
            return;
          }
          failed += 1;
          consecutiveFailures += 1;
          done += 1;
          if (consecutiveFailures >= 5) {
            runError = {
              code: "HLTB_UNAVAILABLE",
              message: "How Long To Beat was unavailable. The lookup stopped.",
            };
            sourceError = {
              status: "error",
              retryAfterAt: null,
              message: runError.message,
            };
            finish("partial");
            return;
          }
          continue;
        }

        if (this.closed) {
          return;
        }

        if (result.status === "matched") {
          const at = this.now();
          const inserted = this.db
            .prepare(
              `INSERT OR IGNORE INTO hltb_times
                 (app_id, hltb_id, main_story_minutes, main_extras_minutes, completionist_minutes,
                  confidence, method, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, 'exact', 'steam_app_id', ?, ?)`,
            )
            .run(
              game.app_id,
              result.hltbId,
              result.mainStoryMinutes,
              result.mainExtrasMinutes,
              result.completionistMinutes,
              at,
              at,
            );
          // A snapshot match from a Refresh that finished during the request
          // already owns the row; INSERT OR IGNORE kept it, so this run did
          // not store a live match.
          if (inserted.changes > 0) {
            matched += 1;
          }
        } else {
          unmatched += 1;
        }
        done += 1;
        // One small row update per Game. A live lookup is paced at seconds per Game, so the
        // Refresh engine's 25-item batching would hide progress for minutes.
        this.db
          .prepare(
            `UPDATE hltb_lookup_runs SET done = ?, matched = ?, unmatched = ?, failed = ?
             WHERE id = ?`,
          )
          .run(done, matched, unmatched, failed, id);
      }
      finish(failed === 0 ? "succeeded" : "partial");
    } catch (error) {
      runError = { code: "HLTB_LOOKUP_FAILED", message: "The HLTB lookup failed." };
      sourceError = {
        status: "error",
        retryAfterAt: null,
        message: runError.message,
      };
      this.logger?.warn({ runId: id, err: error }, "HLTB lookup failed");
      finish("failed");
    } finally {
      this.activeRun = null;
    }
  }

  private markInterruptedRuns(): void {
    this.db
      .prepare(
        `UPDATE hltb_lookup_runs SET
           status = 'failed', finished_at = ?, error_code = 'INTERRUPTED',
           error_message = 'The HLTB lookup was interrupted by a restart.'
         WHERE status IN ('queued', 'running')`,
      )
      .run(this.now());
  }

  close(): void {
    this.closed = true;
  }
}
