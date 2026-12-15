import type BetterSqlite3 from "better-sqlite3";
import { sql } from "kysely";
import type {
  SteamCollectionGamesResponse,
  SteamCollectionSummary,
  SteamCollectionsResponse,
} from "../../shared/types.ts";
import { allSync, firstSync, queryFor } from "../db/query.ts";
import {
  evaluateCollectionMembership,
  evaluateCollectionMemberships,
  membershipFor,
  readMembershipSnapshot,
  type CollectionMembership,
} from "./best-effort-membership.ts";
import { pagination } from "./pagination.ts";
import {
  applyGameOrder,
  readDataAsOf,
  readTagsForGames,
  toGameSummary,
  type GameOrder,
  type GamesRow,
  type GameSort,
} from "./games.ts";
import { pageMatches } from "./rule-library.ts";
import {
  collectionSelect,
  fromCollectionDbRow,
  type SteamCollectionDbRow,
  type SteamCollectionRow,
} from "./steam-collection-rows.ts";

/**
 * Read-only queries over the mirrored Steam Collections (spec §4.3, §7.5).
 * Nothing here writes, and `filter_spec_json` never reaches a response.
 */

interface CollectionDbRow extends SteamCollectionDbRow {
  game_count: number;
}

interface CollectionRow extends SteamCollectionRow {
  gameCount: number;
}

export interface SteamCollectionsQuery {
  page: number;
  pageSize: number;
}

export interface SteamCollectionGamesQuery extends SteamCollectionsQuery {
  sort: GameSort;
  order: GameOrder;
}

function fromDb(row: CollectionDbRow): CollectionRow {
  return {
    ...fromCollectionDbRow(row),
    gameCount: Number(row.game_count),
  };
}

function staticSummary(row: CollectionRow): SteamCollectionSummary {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    isDynamic: false,
    gameCount: row.gameCount,
    unappliedCriteria: [],
  };
}

function dynamicSummary(
  row: CollectionRow,
  membership: CollectionMembership,
): SteamCollectionSummary {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    isDynamic: true,
    gameCount: membership.count,
    unappliedCriteria: membership.unappliedCriteria,
  };
}

const COLLECTION_SELECT = (db: BetterSqlite3.Database) =>
  collectionSelect(db).select(
    sql<number>`(SELECT COUNT(*) FROM steam_collection_games g
      WHERE g.steam_collection_id = c.id)`.as("game_count"),
  );

export class SteamCollectionsRepository {
  constructor(private readonly db: BetterSqlite3.Database) {}

  list(query: SteamCollectionsQuery): SteamCollectionsResponse {
    const count = firstSync<{ count: number }>(
      this.db,
      queryFor(this.db)
        .selectFrom("steam_collections")
        .select((expression) => expression.fn.countAll().as("count"))
        .compile(),
    );
    const total = Number(count?.count ?? 0);
    const rows = allSync<CollectionDbRow>(
      this.db,
      COLLECTION_SELECT(this.db)
        .orderBy("c.name", "asc")
        .orderBy("c.id", "asc")
        .limit(query.pageSize)
        .offset((query.page - 1) * query.pageSize)
        .compile(),
    ).map(fromDb);

    const dynamicRows = rows.filter((row) => row.isDynamic);
    const memberships =
      dynamicRows.length === 0
        ? new Map<string, CollectionMembership>()
        : evaluateCollectionMemberships(readMembershipSnapshot(this.db), dynamicRows);

    return {
      data: rows.map((row) => {
        if (!row.isDynamic) {
          return staticSummary(row);
        }
        return dynamicSummary(row, membershipFor(memberships, row.id));
      }),
      pagination: pagination(query.page, query.pageSize, total),
    };
  }

  get(id: string): SteamCollectionSummary | null {
    const row = this.readRow(id);
    if (row === null) {
      return null;
    }
    if (!row.isDynamic) {
      return staticSummary(row);
    }
    const membership = evaluateCollectionMembership(readMembershipSnapshot(this.db), row);
    return dynamicSummary(row, membership);
  }

  games(id: string, query: SteamCollectionGamesQuery): SteamCollectionGamesResponse | null {
    const row = this.readRow(id);
    if (row === null) {
      return null;
    }
    if (row.isDynamic) {
      const snapshot = readMembershipSnapshot(this.db);
      const membership = evaluateCollectionMembership(snapshot, row);
      const matched = snapshot.games
        .filter((game) => membership.appIdSet.has(game.row.app_id))
        .map((game) => game.row);
      const paged = pageMatches(this.db, matched, {
        page: query.page,
        pageSize: query.pageSize,
        sort: query.sort,
        order: query.order,
      });
      return {
        ...paged,
        meta: { dataAsOf: readDataAsOf(this.db), dynamic: true },
      };
    }

    const count = firstSync<{ count: number }>(
      this.db,
      queryFor(this.db)
        .selectFrom("steam_collection_games")
        .select((expression) => expression.fn.countAll().as("count"))
        .where("steam_collection_id", "=", id)
        .compile(),
    );
    const total = Number(count?.count ?? 0);
    const gamesQuery = applyGameOrder(
      queryFor(this.db)
        .selectFrom("v_games_hltb as vg")
        .innerJoin("steam_collection_games as scg", "scg.app_id", "vg.app_id")
        .selectAll("vg")
        .where("scg.steam_collection_id", "=", id),
      query.sort,
      query.order,
      "vg.app_id",
    );
    const rows = allSync<GamesRow>(
      this.db,
      gamesQuery
        .limit(query.pageSize)
        .offset((query.page - 1) * query.pageSize)
        .compile(),
    );
    const tags = readTagsForGames(
      this.db,
      rows.map((row) => row.app_id),
    );

    return {
      data: rows.map((row) => toGameSummary(row, tags.get(row.app_id) ?? [])),
      pagination: pagination(query.page, query.pageSize, total),
      meta: { dataAsOf: readDataAsOf(this.db), dynamic: false },
    };
  }

  private readRow(id: string): CollectionRow | null {
    const row = firstSync<CollectionDbRow>(
      this.db,
      COLLECTION_SELECT(this.db).where("c.id", "=", id).compile(),
    );
    return row === undefined ? null : fromDb(row);
  }
}
