/**
 * Shared API and domain contracts.
 *
 * Only wire-facing shapes belong here: both the Fastify server and the React
 * client import this module. Database rows and Steam parser internals stay in
 * the server tree.
 */

import type { HltbConfidence, HltbTimes } from "./hltb.ts";

export type LogLevel = "trace" | "debug" | "info" | "warn" | "error" | "fatal";

export const LOG_LEVELS: readonly LogLevel[] = ["trace", "debug", "info", "warn", "error", "fatal"];

export const STEAM_STATES = ["ready", "not_found", "no_account", "error"] as const;
export type SteamState = (typeof STEAM_STATES)[number];

/** The Metadata sources, in their documented order (§6.1). */
export const METADATA_SOURCE_NAMES = ["steamspy", "storefront", "steam_reviews"] as const;
export type MetadataSourceName = (typeof METADATA_SOURCE_NAMES)[number];

export type SourceName = "steam_local" | "steam_web_api" | MetadataSourceName;

export const SOURCE_ORDER: readonly SourceName[] = [
  "steam_local",
  "steam_web_api",
  ...METADATA_SOURCE_NAMES,
];

export const SOURCE_STATUSES = [
  "unknown",
  "ok",
  "partial",
  "empty",
  "stale",
  "not_configured",
  "invalid_key",
  "rate_limited",
  "blocked",
  "offline",
  "error",
] as const;
export type SourceStatus = (typeof SOURCE_STATUSES)[number];

export const OWNERSHIP_STATES = [
  "unknown",
  "ok",
  "partial",
  "empty",
  "not_configured",
  "invalid_key",
  "rate_limited",
  "error",
] as const;
export type OwnershipState = (typeof OWNERSHIP_STATES)[number];

export const LIBRARY_SCAN_STATUSES = ["never", "ok", "partial", "failed"] as const;
export type LibraryScanStatus = (typeof LIBRARY_SCAN_STATUSES)[number];

export const OWNERSHIP_STATUSES = ["owned", "local_only", "unknown"] as const;
export type OwnershipStatus = (typeof OWNERSHIP_STATUSES)[number];

/** The documented `GET /api/games` sort whitelist. */
export const GAME_SORTS = [
  "name",
  "playtime",
  "lastPlayed",
  "releaseYear",
  "metacritic",
  "hltbMain",
  "appId",
] as const;
export type GameSort = (typeof GAME_SORTS)[number];
export type GameOrder = "asc" | "desc";

/** The four client view kinds that own a layout and a selection. */
export type ViewKind = "library" | "installed" | "smart" | "steam";

export type ReviewTone = "great" | "good" | "mixed" | "bad" | "none";

export type MetadataSourceStatus =
  | "ok"
  | "unavailable"
  | "missing"
  | "stale"
  | "error"
  | "not_configured"
  | "invalid_key"
  | "rate_limited"
  | "blocked"
  | "offline"
  | "unknown";

export interface GameTag {
  name: string;
  votes: number;
}

export interface TagSummary {
  name: string;
  gameCount: number;
}

export const PLATFORMS = ["windows", "mac", "linux"] as const;
export type Platform = (typeof PLATFORMS)[number];

export type GamePlatforms = Partial<Record<Platform, boolean>>;

export interface GameMetadataStatus {
  tagsStatus: string;
  storeStatus: string;
  reviewStatus: string;
  tagsFetchedAt?: string | null;
  storeFetchedAt?: string | null;
  reviewFetchedAt?: string | null;
}

export interface GameSummary {
  appId: number;
  name: string;
  ownershipStatus: OwnershipStatus;
  installed: boolean | null;
  playtimeMinutes: number;
  lastPlayedAt: string | null;
  releaseYear: number | null;
  metacriticScore: number | null;
  reviewScore: number | null;
  reviewTier: string | null;
  reviewCount: number | null;
  type: string | null;
  platforms: GamePlatforms | null;
  tags: GameTag[];
  /** User-owned HLTB Time; `null` when the Game has no Match. */
  hltb: HltbTimes | null;
  metadata: GameMetadataStatus;
}

export interface GameDetail extends GameSummary {
  releaseDateRaw: string | null;
  developers: string[];
  publishers: string[];
  genres: string[];
  categories: string[];
  steamCollections: Array<{ id: string; name: string; kind: string }>;
  sizeOnDiskBytes: number | null;
}

export const STEAM_COLLECTION_KINDS = [
  "favorite",
  "hidden",
  "user",
  "tag",
  "system",
  "other",
] as const;
export type SteamCollectionKind = (typeof STEAM_COLLECTION_KINDS)[number];

/** Read-only Steam Collection metadata; never contains a filterSpec. */
export interface SteamCollectionSummary {
  id: string;
  name: string;
  kind: SteamCollectionKind;
  isDynamic: boolean;
  /** Static membership count, or the computed Best-Effort Membership count. */
  gameCount: number;
  /** Deduplicated human-readable gaps; `[]` for static or fully applied filters. */
  unappliedCriteria: string[];
}

export interface SteamCollectionsResponse {
  data: SteamCollectionSummary[];
  pagination: Pagination;
}

export interface SteamCollectionGamesResponse {
  data: GameSummary[];
  pagination: Pagination;
  meta: { dataAsOf: string | null; dynamic: boolean };
}

export interface Pagination {
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

/** The four storefront-backed Rule value pickers (§4.3). */
export type RuleValueField = "genre" | "category" | "developer" | "publisher";

export interface RuleValue {
  value: string;
  gameCount: number;
}

export interface RuleValuesResponse {
  data: RuleValue[];
  pagination: Pagination;
}

export interface GamesResponse {
  data: GameSummary[];
  pagination: Pagination;
  meta: { dataAsOf: string | null };
}

export interface TagsResponse {
  data: TagSummary[];
  pagination: Pagination;
}

export interface GameDetailResponse {
  data: GameDetail;
}

export const REFRESH_SCOPES = ["library", "ownership", "metadata", "all"] as const;
export type RefreshScope = (typeof REFRESH_SCOPES)[number];

export const REFRESH_MODES = ["fetch", "full"] as const;
export type RefreshMode = (typeof REFRESH_MODES)[number];

export const REFRESH_STATUSES = ["queued", "running", "succeeded", "partial", "failed"] as const;
export type RefreshStatus = (typeof REFRESH_STATUSES)[number];

/** The documented `appIds` selection cap (§4.4). */
export const MAX_REFRESH_APP_IDS = 5_000;

export interface ErrorDetail {
  code: string;
  message: string;
  details?: Record<string, unknown>;
  requestId?: string;
}

export interface ErrorResponse {
  error: ErrorDetail;
}

export interface SteamAccount {
  steamId64: string;
  accountId: string;
  personaName: string;
}

export interface RefreshRun {
  id: string;
  scope: RefreshScope;
  mode: RefreshMode | null;
  status: RefreshStatus;
  startedAt: string;
  finishedAt: string | null;
  total: number | null;
  done: number;
  appIds: number[] | null;
  stats: {
    sources: Record<
      MetadataSourceName,
      { candidates: number; done: number; failed: number; skipped: number }
    >;
  } | null;
  error: ErrorDetail | null;
}

export interface SourceHealth {
  name: SourceName;
  status: SourceStatus;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  retryAfterAt: string | null;
  lastError: string | null;
}

export const HLTB_SOURCE_STATUSES = [
  "unknown",
  "ok",
  "partial",
  "rate_limited",
  "blocked",
  "offline",
  "error",
] as const;
export type HltbSourceStatus = (typeof HLTB_SOURCE_STATUSES)[number];

export interface HltbLookupRun {
  id: string;
  status: RefreshStatus;
  startedAt: string;
  finishedAt: string | null;
  total: number;
  done: number;
  matched: number;
  unmatched: number;
  failed: number;
  error: ErrorDetail | null;
}

export interface HltbStatus {
  /** Library Games with at least one HLTB estimate. */
  withTimes: number;
  /** Library Games with no HLTB Time. */
  withoutTimes: number;
  confidence: Record<HltbConfidence, number>;
  lastUpdatedAt: string | null;
  dataset: {
    rows: number;
    version: string | null;
    crawledAt: string | null;
  };
  source: {
    status: HltbSourceStatus;
    lastSuccessAt: string | null;
    lastAttemptAt: string | null;
    retryAfterAt: string | null;
    lastError: string | null;
  };
  activeLookup: HltbLookupRun | null;
  lastLookup: HltbLookupRun | null;
}

export interface Status {
  app: {
    version: string;
    dbSchemaVersion: number;
  };
  steam: {
    state: SteamState;
    root: string | null;
    /** Several local Accounts and no unique MostRecent; the picker is required. */
    ambiguous: boolean;
    account: SteamAccount | null;
  };
  ownership: {
    state: OwnershipState;
    /** Owned Games. */
    gameCount: number;
    /** Library-wide Ownership flags, used by the Library status surface. */
    counts: {
      owned: number;
      localOnly: number;
      unknown: number;
    };
    lastSuccessAt: string | null;
    lastAttemptAt: string | null;
    error: ErrorDetail | null;
  };
  library: {
    gameCount: number;
    installedCount: number;
    lastScanAt: string | null;
    lastScanStatus: LibraryScanStatus;
  };
  metadata: {
    tags: Record<"ok" | "missing" | "stale" | "error", number>;
    store: Record<"ok" | "unavailable" | "missing" | "stale" | "error", number>;
    reviews: Record<"ok" | "unavailable" | "missing" | "stale" | "error", number>;
    lastSuccessAt: string | null;
  };
  sources: SourceHealth[];
  hltb: HltbStatus;
  activeRefresh: RefreshRun | null;
  lastRefresh: RefreshRun | null;
}

export interface StatusResponse {
  data: Status;
}

/** Public configuration. Never contains the Steam Web API key. */
export const STEAM_API_KEY_SOURCES = ["file", "env", "none"] as const;
export type SteamApiKeySource = (typeof STEAM_API_KEY_SOURCES)[number];

export interface Config {
  dataDir: string;
  steamRoot: string | null;
  steamId64: string | null;
  port: number;
  listeningUrl: string;
  openBrowser: boolean;
  logLevel: LogLevel;
  steamApiKeySet: boolean;
  steamApiKeySource: SteamApiKeySource;
}

export interface ConfigResponse {
  data: Config;
  meta?: Record<string, unknown>;
}

export interface ConfigPatchResponse {
  data: Config;
  meta: { restartRequired: boolean };
}

export interface SteamAccountsResponse {
  data: SteamAccount[];
  pagination: Pagination;
}

export const ERROR_CODES = {
  malformedJson: "MALFORMED_JSON",
  hostNotAllowed: "HOST_NOT_ALLOWED",
  originNotAllowed: "ORIGIN_NOT_ALLOWED",
  notFound: "NOT_FOUND",
  payloadTooLarge: "PAYLOAD_TOO_LARGE",
  unsupportedMediaType: "UNSUPPORTED_MEDIA_TYPE",
  validationError: "VALIDATION_ERROR",
  internalError: "INTERNAL_ERROR",
} as const;
