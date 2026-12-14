import type BetterSqlite3 from "better-sqlite3";
import { normalizeNameKey } from "../../shared/names.ts";
import type { SteamCollectionKind } from "../../shared/types.ts";
import { allSync, firstSync, queryFor } from "../db/query.ts";
import type { GamesRow } from "./games.ts";

/**
 * The shared Best-Effort Membership evaluator for dynamic Steam Collections
 * (spec §2.4, ADR 0009). It is pure over its in-memory snapshot: no writes,
 * clock, network, or database access.
 */

export interface MembershipGame {
  row: GamesRow;
  categoryIds: ReadonlySet<number>;
  controllerSupport: "full" | "partial" | null;
  languages: ReadonlySet<string>;
  platforms: ReadonlySet<"windows" | "mac" | "linux">;
}

export interface MembershipCollection {
  id: string;
  name: string;
  kind: SteamCollectionKind;
  isDynamic: boolean;
  filterSpecJson: string | null;
  rawValueJson: string;
}

export interface MembershipSnapshot {
  games: readonly MembershipGame[];
  hostPlatform: "windows" | "mac" | "linux" | null;
}

export interface CollectionMembership {
  /** Computed Best-Effort Membership, limited to Library Games. */
  appIds: number[];
  appIdSet: ReadonlySet<number>;
  count: number;
  unappliedCriteria: string[];
}

/** Read every dynamic Steam Collection for Best-Effort Membership evaluation. */
export function readDynamicCollections(db: BetterSqlite3.Database): MembershipCollection[] {
  const rows = allSync<{
    id: string;
    name: string;
    kind: SteamCollectionKind;
    filter_spec_json: string | null;
    raw_value_json: string;
  }>(
    db,
    queryFor(db)
      .selectFrom("steam_collections")
      .select([
        "id as id",
        "name as name",
        "kind as kind",
        "filter_spec_json as filter_spec_json",
        "raw_value_json as raw_value_json",
      ])
      .where("is_dynamic", "=", 1)
      .orderBy("id", "asc")
      .compile(),
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    isDynamic: true,
    filterSpecJson: row.filter_spec_json,
    rawValueJson: row.raw_value_json,
  }));
}

interface FilterGroup {
  options: unknown[];
  union: boolean;
}

interface ParsedFilterSpec {
  searchText: string;
  groups: FilterGroup[];
}

const GROUP_APP_TYPE = 0;
const GROUP_PLAY_STATE = 1;
const GROUP_FEATURES = 2;
const GROUP_GENRES = 3;
const GROUP_STORE_TAGS = 4;
const GROUP_PARTNER = 5;
const GROUP_FRIENDS = 6;
const GROUP_LANGUAGES = 7;
const GROUP_ACCESSIBILITY = 8;
const GROUP_COUNT = 9;

const CRITERION_ORDER = [
  "App type",
  "Play state",
  "Features",
  "Steam Deck compatibility",
  "Store tags",
  "Partner subscription",
  "Friends",
  "Language",
  "Accessibility",
] as const;

type CriterionLabel = (typeof CRITERION_ORDER)[number];

const APP_TYPE_VALUES: Record<number, readonly string[]> = {
  1: ["game"],
  2: ["application"],
  4: ["tool"],
  2048: ["video"],
  8192: ["music", "music_album", "album"],
};

const PLAY_STATE_SUPPORTED = new Set([1, 2, 3, 4, 5]);

const CONTROLLER_FULL_OPTIONS = new Set([1]);
const CONTROLLER_PARTIAL_OPTIONS = new Set([2]);

const FEATURE_CATEGORY_IDS: Record<number, readonly number[]> = {
  1: [28],
  2: [18, 28],
  3: [31],
  4: [29],
  5: [30],
  6: [22],
  7: [2],
  8: [1, 36, 37, 27, 20, 24],
  9: [9, 38, 39],
  10: [23],
  11: [44],
  16: [55, 56],
  17: [56],
  18: [57, 58],
  19: [58],
  20: [59],
  21: [60],
  22: [61],
  23: [62],
  27: [39, 37, 24],
};

const DECK_COMPAT_OPTIONS = new Set([12, 13, 14, 15]);

/** Description fallbacks for fixtures that only carry `categories_json`. */
const CATEGORY_DESCRIPTION_IDS: Record<string, readonly number[]> = {
  "multi-player": [1],
  "single-player": [2],
  "co-op": [9],
  "partial controller support": [18],
  mmo: [20],
  "steam achievements": [22],
  "steam cloud": [23],
  "shared/split screen": [24],
  "cross-platform multiplayer": [27],
  "full controller support": [28],
  "steam trading cards": [29],
  "steam workshop": [30],
  "vr supported": [31],
  "online multi-player": [36],
  "local multi-player": [37],
  "online co-op": [38],
  "shared/split screen co-op": [39],
  "remote play together": [44],
  "dualshock controller support": [55, 56],
  "dualsense controller support": [57, 58],
  "steam input api support": [59],
  "steam input api": [59],
  "gamepad recommended": [60],
  "hdr available": [61],
  "family sharing": [62],
  "adjustable text size": [64],
  "subtitle options": [65],
  "color alternatives": [66],
  "camera comfort": [67],
  "custom volume controls": [68],
  "stereo sound": [69],
  "surround sound": [70],
  "playable without timed input": [74],
  "adjustable difficulty": [78],
  "save anytime": [79],
};

/**
 * Steam's language index order (ELanguage). Each index maps to the aliases a
 * storefront `supported_languages` string or SteamSpy `languages` list uses.
 */
const LANGUAGE_ALIASES: Record<number, readonly string[]> = {
  0: ["english"],
  1: ["german", "deutsch"],
  2: ["french", "français", "francais"],
  3: ["italian", "italiano"],
  4: ["koreana", "korean", "한국어"],
  5: ["spanish", "spanish - spain", "español", "espanol"],
  6: ["schinese", "simplified chinese", "chinese (simplified)"],
  7: ["tchinese", "traditional chinese", "chinese (traditional)"],
  8: ["russian", "русский"],
  9: ["thai", "ไทย"],
  10: ["japanese", "日本語"],
  11: ["portuguese", "portuguese - portugal", "português", "portugues"],
  12: ["polish", "polski"],
  13: ["danish", "dansk"],
  14: ["dutch", "nederlands"],
  15: ["finnish", "suomi"],
  16: ["norwegian", "norsk"],
  17: ["swedish", "svenska"],
  18: ["hungarian", "magyar"],
  19: ["czech", "čeština", "cestina"],
  20: ["romanian", "română", "romana"],
  21: ["turkish", "türkçe", "turkce"],
  22: ["brazilian", "portuguese - brazil", "brazilian portuguese", "português - brasil"],
  23: ["bulgarian", "български"],
  24: ["greek", "ελληνικά"],
  25: ["arabic", "العربية"],
  26: ["ukrainian", "українська"],
  27: ["latam", "spanish - latin america", "spanish (latin america)"],
  28: ["vietnamese", "tiếng việt"],
  29: ["sc_schinese"],
  30: ["indonesian", "bahasa indonesia"],
  31: ["malay", "bahasa melayu"],
};

function normalizeLanguageToken(value: string): string {
  return value
    .normalize("NFC")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\*/g, "")
    .replace(/\s*[-–—]\s*/g, " - ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeCategoryDescription(value: string): string {
  return normalizeNameKey(value.replace(/[\/]/g, "/"));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonObject(raw: string | null): Record<string, unknown> | null {
  if (raw === null) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseCategoryIds(rawStore: Record<string, unknown> | null): Set<number> {
  const ids = new Set<number>();
  const categories = rawStore?.categories;
  if (Array.isArray(categories)) {
    for (const entry of categories) {
      if (!isObject(entry)) {
        continue;
      }
      const id =
        typeof entry.id === "number"
          ? entry.id
          : typeof entry.id === "string" && /^\d+$/.test(entry.id)
            ? Number.parseInt(entry.id, 10)
            : null;
      if (id !== null && Number.isSafeInteger(id) && id > 0) {
        ids.add(id);
      }
    }
  }
  return ids;
}

function addDescriptionCategoryIds(
  ids: Set<number>,
  rawStore: Record<string, unknown> | null,
  categoriesJson: string | null,
): void {
  const descriptions: string[] = [];
  const rawCategories = rawStore?.categories;
  if (Array.isArray(rawCategories)) {
    for (const entry of rawCategories) {
      if (isObject(entry) && typeof entry.description === "string") {
        descriptions.push(entry.description);
      }
    }
  }
  if (categoriesJson !== null) {
    try {
      const parsed: unknown = JSON.parse(categoriesJson);
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          if (typeof entry === "string") {
            descriptions.push(entry);
          }
        }
      }
    } catch {
      // Malformed stored JSON is treated as no category Metadata.
    }
  }
  for (const description of descriptions) {
    const mapped = CATEGORY_DESCRIPTION_IDS[normalizeCategoryDescription(description)];
    if (mapped !== undefined) {
      for (const id of mapped) {
        ids.add(id);
      }
    }
  }
}

function parseControllerSupport(
  rawStore: Record<string, unknown> | null,
  categoryIds: ReadonlySet<number>,
): "full" | "partial" | null {
  const raw = rawStore?.controller_support;
  if (typeof raw === "string") {
    const normalized = raw.trim().toLowerCase();
    if (normalized === "full") {
      return "full";
    }
    if (normalized === "partial") {
      return "partial";
    }
  }
  if (categoryIds.has(28)) {
    return "full";
  }
  if (categoryIds.has(18)) {
    return "partial";
  }
  return null;
}

function parseLanguageTokens(value: unknown, out: Set<string>): void {
  if (typeof value === "string") {
    for (const token of value.split(",")) {
      const normalized = normalizeLanguageToken(token);
      if (normalized !== "") {
        out.add(normalized);
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry === "string") {
        const normalized = normalizeLanguageToken(entry);
        if (normalized !== "") {
          out.add(normalized);
        }
      }
    }
  }
}

function parsePlatforms(raw: string | null): Set<"windows" | "mac" | "linux"> {
  const result = new Set<"windows" | "mac" | "linux">();
  const parsed = parseJsonObject(raw);
  if (parsed === null) {
    return result;
  }
  for (const name of ["windows", "mac", "linux"] as const) {
    if (parsed[name] === true) {
      result.add(name);
    }
  }
  return result;
}

function hostPlatform(): "windows" | "mac" | "linux" | null {
  if (process.platform === "win32") {
    return "windows";
  }
  if (process.platform === "darwin") {
    return "mac";
  }
  return process.platform === "linux" ? "linux" : null;
}

type MembershipRow = GamesRow & {
  raw_store_json: string | null;
  raw_steamspy_json: string | null;
};

const MEMBERSHIP_SELECT = (db: BetterSqlite3.Database) =>
  queryFor(db)
    .selectFrom("v_games_hltb as vg")
    .leftJoin("storefront_appdetails as sf", "sf.app_id", "vg.app_id")
    .leftJoin("steamspy_appdetails as sp", "sp.app_id", "vg.app_id")
    .selectAll("vg")
    .select(["sf.raw_store_json as raw_store_json", "sp.raw_steamspy_json as raw_steamspy_json"]);

function toMembershipGame(row: MembershipRow): MembershipGame {
  const rawStore = parseJsonObject(row.raw_store_json);
  const rawSteamspy = parseJsonObject(row.raw_steamspy_json);
  const categoryIds = parseCategoryIds(rawStore);
  addDescriptionCategoryIds(categoryIds, rawStore, row.categories_json);
  if (rawStore?.vr_supported === true) {
    categoryIds.add(31);
  }
  const languages = new Set<string>();
  parseLanguageTokens(rawStore?.supported_languages, languages);
  parseLanguageTokens(rawStore?.languages, languages);
  parseLanguageTokens(rawSteamspy?.languages, languages);
  return {
    row,
    categoryIds,
    controllerSupport: parseControllerSupport(rawStore, categoryIds),
    languages,
    platforms: parsePlatforms(row.platforms_json),
  };
}

/** Read the one Library projection dynamic membership evaluates against. */
export function readMembershipSnapshot(db: BetterSqlite3.Database): MembershipSnapshot {
  const rows = allSync<MembershipRow>(db, MEMBERSHIP_SELECT(db).compile());
  return { games: rows.map(toMembershipGame), hostPlatform: hostPlatform() };
}

/**
 * Read the membership projection for one Game. Game detail only needs to test
 * that Game, so it does not load the whole Library snapshot.
 */
export function readMembershipSnapshotForGame(
  db: BetterSqlite3.Database,
  appId: number,
): MembershipSnapshot {
  const row = firstSync<MembershipRow>(
    db,
    MEMBERSHIP_SELECT(db).where("vg.app_id", "=", appId).compile(),
  );
  return {
    games: row === undefined ? [] : [toMembershipGame(row)],
    hostPlatform: hostPlatform(),
  };
}

function parseFilterSpec(raw: string | null): ParsedFilterSpec {
  const parsed = parseJsonObject(raw);
  if (parsed === null || parsed.nFormatVersion !== 2) {
    return { searchText: "", groups: [] };
  }
  const rawGroups = Array.isArray(parsed.filterGroups) ? parsed.filterGroups : [];
  const groups: FilterGroup[] = [];
  for (let index = 0; index < GROUP_COUNT; index += 1) {
    const group = rawGroups[index];
    if (!isObject(group)) {
      groups.push({ options: [], union: false });
      continue;
    }
    groups.push({
      options: Array.isArray(group.rgOptions) ? group.rgOptions : [],
      union: group.bAcceptUnion === true,
    });
  }
  return {
    searchText: typeof parsed.strSearchText === "string" ? parsed.strSearchText : "",
    groups,
  };
}

function parseAppIds(raw: Record<string, unknown>, key: "added" | "removed"): Set<number> {
  const ids = new Set<number>();
  const value = raw[key];
  if (!Array.isArray(value)) {
    return ids;
  }
  for (const candidate of value) {
    if (typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate > 0) {
      ids.add(candidate);
    }
  }
  return ids;
}

interface OptionEvaluation {
  supported: Array<(game: MembershipGame) => boolean>;
  unsupported: CriterionLabel[];
}

function evaluateOption(
  groupIndex: number,
  option: unknown,
  kind: SteamCollectionKind,
  host: "windows" | "mac" | "linux" | null,
): { predicate?: (game: MembershipGame) => boolean; gap?: CriterionLabel } {
  switch (groupIndex) {
    case GROUP_APP_TYPE: {
      if (kind !== "system") {
        return {};
      }
      if (typeof option !== "number" || !Number.isInteger(option)) {
        return { gap: "App type" };
      }
      const types = APP_TYPE_VALUES[option];
      if (types === undefined) {
        return { gap: "App type" };
      }
      return {
        predicate: (game) => {
          const type = game.row.type?.trim().toLowerCase();
          return type !== undefined && type !== null && types.includes(type);
        },
      };
    }
    case GROUP_PLAY_STATE: {
      if (
        typeof option !== "number" ||
        !Number.isInteger(option) ||
        !PLAY_STATE_SUPPORTED.has(option)
      ) {
        return { gap: "Play state" };
      }
      switch (option) {
        case 1:
          return { predicate: (game) => game.row.installed === 1 };
        case 2:
          return {
            predicate: (game) =>
              game.row.installed === 1 &&
              (game.row.state_flags === null || (game.row.state_flags & 4) === 4),
          };
        case 3:
          return {
            predicate: (game) =>
              (game.row.last_played_at !== null && game.row.last_played_at > 0) ||
              game.row.playtime_minutes > 0,
          };
        case 4:
          return {
            predicate: (game) =>
              game.row.installed !== null &&
              !(game.row.last_played_at !== null && game.row.last_played_at > 0) &&
              game.row.playtime_minutes <= 0,
          };
        case 5:
          return {
            predicate: (game) => {
              if (game.platforms.size === 0) {
                return false;
              }
              return host === null ? true : game.platforms.has(host);
            },
          };
        default:
          return { gap: "Play state" };
      }
    }
    case GROUP_FEATURES: {
      if (typeof option !== "number" || !Number.isInteger(option)) {
        return { gap: "Features" };
      }
      if (DECK_COMPAT_OPTIONS.has(option)) {
        return { gap: "Steam Deck compatibility" };
      }
      if (CONTROLLER_FULL_OPTIONS.has(option)) {
        return {
          predicate: (game) => game.controllerSupport === "full" || game.categoryIds.has(28),
        };
      }
      if (CONTROLLER_PARTIAL_OPTIONS.has(option)) {
        return {
          predicate: (game) =>
            game.controllerSupport === "full" ||
            game.controllerSupport === "partial" ||
            game.categoryIds.has(28) ||
            game.categoryIds.has(18),
        };
      }
      const categoryIds = FEATURE_CATEGORY_IDS[option];
      if (categoryIds === undefined) {
        return { gap: "Features" };
      }
      return {
        predicate: (game) => categoryIds.some((id) => game.categoryIds.has(id)),
      };
    }
    case GROUP_STORE_TAGS:
      return { gap: "Store tags" };
    case GROUP_PARTNER:
      return { gap: "Partner subscription" };
    case GROUP_FRIENDS:
      return { gap: "Friends" };
    case GROUP_LANGUAGES: {
      if (typeof option !== "number" || !Number.isInteger(option)) {
        return { gap: "Language" };
      }
      const aliases = LANGUAGE_ALIASES[option];
      if (aliases === undefined) {
        return { gap: "Language" };
      }
      const normalizedAliases = aliases.map(normalizeLanguageToken);
      return {
        predicate: (game) => normalizedAliases.some((alias) => game.languages.has(alias)),
      };
    }
    case GROUP_ACCESSIBILITY: {
      if (typeof option !== "number" || !Number.isInteger(option) || option <= 0) {
        return { gap: "Accessibility" };
      }
      return { predicate: (game) => game.categoryIds.has(option) };
    }
    default:
      return {};
  }
}

function evaluateGroup(
  groupIndex: number,
  group: FilterGroup,
  kind: SteamCollectionKind,
  host: "windows" | "mac" | "linux" | null,
): OptionEvaluation {
  const evaluation: OptionEvaluation = { supported: [], unsupported: [] };
  if (groupIndex === GROUP_GENRES) {
    // The legacy genre group is inert in Steam's matcher; it imposes no constraint.
    return evaluation;
  }
  if (groupIndex === GROUP_APP_TYPE && kind !== "system") {
    // Steam ignores the app-type group for ordinary dynamic Collections.
    return evaluation;
  }
  for (const option of group.options) {
    const result = evaluateOption(groupIndex, option, kind, host);
    if (result.predicate !== undefined) {
      evaluation.supported.push(result.predicate);
    }
    if (result.gap !== undefined) {
      evaluation.unsupported.push(result.gap);
    }
  }
  return evaluation;
}

function orderedUnapplied(labels: ReadonlySet<CriterionLabel>): string[] {
  return CRITERION_ORDER.filter((label) => labels.has(label));
}

interface CompiledMembership {
  collectionId: string;
  added: ReadonlySet<number>;
  removed: ReadonlySet<number>;
  hasConstraint: boolean;
  hasSearch: boolean;
  searchText: string;
  groupPredicates: Array<(game: MembershipGame) => boolean>;
  unappliedCriteria: string[];
}

function compileMembership(
  host: MembershipSnapshot["hostPlatform"],
  collection: MembershipCollection,
): CompiledMembership {
  const raw = parseJsonObject(collection.rawValueJson);
  const added = raw === null ? new Set<number>() : parseAppIds(raw, "added");
  const removed = raw === null ? new Set<number>() : parseAppIds(raw, "removed");

  if (!collection.isDynamic) {
    // Static Collections use their stored `added` membership and ignore
    // `removed`, matching the Steam client.
    return {
      collectionId: collection.id,
      added,
      removed: new Set(),
      hasConstraint: false,
      hasSearch: false,
      searchText: "",
      groupPredicates: [],
      unappliedCriteria: [],
    };
  }

  const spec = parseFilterSpec(collection.filterSpecJson);
  const gaps = new Set<CriterionLabel>();
  const groupPredicates: Array<(game: MembershipGame) => boolean> = [];
  let hasSupportedOption = false;

  for (let index = 0; index < spec.groups.length; index += 1) {
    const group = spec.groups[index]!;
    const evaluation = evaluateGroup(index, group, collection.kind, host);
    for (const gap of evaluation.unsupported) {
      gaps.add(gap);
    }
    if (evaluation.supported.length === 0) {
      continue;
    }
    hasSupportedOption = true;
    const supported = evaluation.supported;
    groupPredicates.push((game) =>
      group.union
        ? supported.some((predicate) => predicate(game))
        : supported.every((predicate) => predicate(game)),
    );
  }

  const searchText = normalizeNameKey(spec.searchText);
  const hasSearch = searchText !== "";
  return {
    collectionId: collection.id,
    added,
    removed,
    hasConstraint: hasSupportedOption || hasSearch,
    hasSearch,
    searchText,
    groupPredicates,
    unappliedCriteria: orderedUnapplied(gaps),
  };
}

/**
 * Compute Best-Effort Membership for many Collections over one shared snapshot
 * in one pass. Search normalization is shared across Collections.
 */
export function evaluateMemberships(
  snapshot: MembershipSnapshot,
  collections: readonly MembershipCollection[],
): Map<string, CollectionMembership> {
  const entries = collections.map((collection) => {
    const compiled = compileMembership(snapshot.hostPlatform, collection);
    return {
      compiled,
      appIds: [] as number[],
      appIdSet: new Set<number>(),
    };
  });
  const hasAnySearch = entries.some((entry) => entry.compiled.hasSearch);

  for (const game of snapshot.games) {
    const appId = game.row.app_id;
    const appIdText = hasAnySearch ? String(appId) : "";
    let normalizedName: string | undefined;
    for (const entry of entries) {
      const { compiled, appIds, appIdSet } = entry;
      if (compiled.removed.has(appId)) {
        continue;
      }
      let included = compiled.added.has(appId);
      if (!included && compiled.hasConstraint) {
        if (compiled.hasSearch) {
          normalizedName ??= normalizeNameKey(game.row.name);
          if (
            !normalizedName.includes(compiled.searchText) &&
            !appIdText.includes(compiled.searchText)
          ) {
            continue;
          }
        }
        included = compiled.groupPredicates.every((predicate) => predicate(game));
      }
      if (included) {
        appIds.push(appId);
        appIdSet.add(appId);
      }
    }
  }

  const results = new Map<string, CollectionMembership>();
  for (const { compiled, appIds, appIdSet } of entries) {
    results.set(compiled.collectionId, {
      appIds,
      appIdSet,
      count: appIds.length,
      unappliedCriteria: compiled.unappliedCriteria,
    });
  }
  return results;
}

/**
 * Compute one Collection's membership. Static Collection behavior is handled
 * by the repository's stored membership rows; this preserves the same result
 * for callers that only need a single Collection.
 */
export function evaluateMembership(
  snapshot: MembershipSnapshot,
  collection: MembershipCollection,
): CollectionMembership {
  const membership = evaluateMemberships(snapshot, [collection]).get(collection.id);
  if (membership === undefined) {
    throw new Error(`Membership for Collection ${collection.id} was not evaluated.`);
  }
  return membership;
}
