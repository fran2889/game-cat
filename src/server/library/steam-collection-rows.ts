import type BetterSqlite3 from "better-sqlite3";
import type { SteamCollectionKind } from "../../shared/types.ts";
import { allSync, queryFor } from "../db/query.ts";

/**
 * Shared Steam Collection row selection and mapping. The repository, the Rule
 * Library, Game detail, and Best-Effort Membership all read the same columns
 * and map them into the same shape.
 */

export interface SteamCollectionDbRow {
  id: string;
  name: string;
  kind: SteamCollectionKind;
  is_dynamic: number;
  filter_spec_json: string | null;
  raw_value_json: string;
}

export interface SteamCollectionRow {
  id: string;
  name: string;
  kind: SteamCollectionKind;
  isDynamic: boolean;
  filterSpecJson: string | null;
  rawValueJson: string;
}

export function collectionSelect(db: BetterSqlite3.Database) {
  return queryFor(db)
    .selectFrom("steam_collections as c")
    .select([
      "c.id as id",
      "c.name as name",
      "c.kind as kind",
      "c.is_dynamic as is_dynamic",
      "c.filter_spec_json as filter_spec_json",
      "c.raw_value_json as raw_value_json",
    ]);
}

export function fromCollectionDbRow(row: SteamCollectionDbRow): SteamCollectionRow {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    isDynamic: row.is_dynamic === 1,
    filterSpecJson: row.filter_spec_json,
    rawValueJson: row.raw_value_json,
  };
}

function readCollections(
  db: BetterSqlite3.Database,
  options: { dynamicOnly: boolean; orderBy: "id" | "name" },
): SteamCollectionRow[] {
  let query = collectionSelect(db);
  if (options.dynamicOnly) {
    query = query.where("c.is_dynamic", "=", 1);
  }
  if (options.orderBy === "id") {
    query = query.orderBy("c.id", "asc");
  } else {
    query = query.orderBy("c.name", "asc").orderBy("c.id", "asc");
  }
  return allSync<SteamCollectionDbRow>(db, query.compile()).map(fromCollectionDbRow);
}

/** Read every dynamic Steam Collection ordered by id. */
export function readDynamicCollections(db: BetterSqlite3.Database): SteamCollectionRow[] {
  return readCollections(db, { dynamicOnly: true, orderBy: "id" });
}

/** Read every Steam Collection ordered by name, then id. */
export function readAllCollections(db: BetterSqlite3.Database): SteamCollectionRow[] {
  return readCollections(db, { dynamicOnly: false, orderBy: "name" });
}
