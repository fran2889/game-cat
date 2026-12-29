import { APP_VERSION } from "../../shared/app.ts";

/**
 * The opt-in live HLTB lookup.
 *
 * It uses the site's own unauthenticated JSON flow with an honest User-Agent,
 * serial 2 s pacing, and a short-lived token. It never impersonates a browser,
 * never uses a headless browser, and refuses every redirect, including
 * same-host ones. It confirms the Steam App ID from the game page's
 * `profile_steam`; a title-only guess is never stored.
 */

const BASE_URL = "https://howlongtobeat.com";
const MIN_REQUEST_INTERVAL_MS = 2_000;
const REQUEST_TIMEOUT_MS = 20_000;
const TOKEN_TTL_MS = 50_000;
const MAX_CANDIDATES = 5;

export interface HltbLiveMatch {
  status: "matched";
  hltbId: number;
  mainStoryMinutes: number | null;
  mainExtrasMinutes: number | null;
  completionistMinutes: number | null;
}

export interface HltbLiveNoMatch {
  status: "no_match";
}

export type HltbLiveResult = HltbLiveMatch | HltbLiveNoMatch;

export class HltbBlockedError extends Error {
  constructor(message = "How Long To Beat returned its client challenge") {
    super(message);
    this.name = "HltbBlockedError";
  }
}

export class HltbRateLimitedError extends Error {
  readonly retryAfterSeconds: number | null;

  constructor(retryAfterSeconds: number | null) {
    super("How Long To Beat rate-limited the request");
    this.name = "HltbRateLimitedError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class HltbUnavailableError extends Error {
  constructor(message: string, options: { cause?: unknown } = {}) {
    super(message, options);
    this.name = "HltbUnavailableError";
  }
}

export interface HltbLiveSourceOptions {
  fetch?: typeof globalThis.fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  nowMs?: () => number;
  userAgent?: string;
}

interface SearchRow {
  game_id?: unknown;
  game_name?: unknown;
  game_type?: unknown;
  comp_main?: unknown;
  comp_plus?: unknown;
  comp_100?: unknown;
  release_world?: unknown;
}

function asPositiveInt(value: unknown): number | null {
  const parsed = typeof value === "string" ? Number.parseInt(value, 10) : value;
  return typeof parsed === "number" && Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function secondsToMinutes(value: unknown): number | null {
  const seconds = typeof value === "string" ? Number.parseFloat(value) : value;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  const minutes = Math.round(seconds / 60);
  return minutes > 0 && minutes <= 100_000 ? minutes : null;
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

function nextData(html: string): unknown {
  const match = html.match(
    /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/,
  );
  if (match === null) {
    return undefined;
  }
  try {
    return JSON.parse(match[1]!);
  } catch {
    return undefined;
  }
}

function gameRecord(data: unknown): Record<string, unknown> | undefined {
  const props = (data as { props?: { pageProps?: { game?: { data?: { game?: unknown } } } } })
    ?.props;
  const game = props?.pageProps?.game?.data?.game;
  if (Array.isArray(game)) {
    return (game[0] as Record<string, unknown> | undefined) ?? undefined;
  }
  return typeof game === "object" && game !== null ? (game as Record<string, unknown>) : undefined;
}

function parseRetryAfter(value: string | null, nowMs: number): number | null {
  if (value === null || value.trim() === "") {
    return null;
  }
  const seconds = Number.parseInt(value, 10);
  if (Number.isSafeInteger(seconds) && seconds >= 0) {
    return seconds;
  }
  const date = Date.parse(value);
  if (Number.isNaN(date)) {
    return null;
  }
  return Math.max(0, Math.ceil((date - nowMs) / 1_000));
}

export class HltbLiveSource {
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly nowMs: () => number;
  private readonly userAgent: string;
  private lastRequestAt = 0;
  private token: { value: string; expiresAt: number } | null = null;

  constructor(options: HltbLiveSourceOptions = {}) {
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.sleep =
      options.sleep ??
      ((milliseconds) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.userAgent = options.userAgent ?? `steam-cat/${APP_VERSION} (local Steam library app)`;
  }

  private async pace(): Promise<void> {
    const now = this.nowMs();
    const wait = this.lastRequestAt === 0 ? 0 : this.lastRequestAt + MIN_REQUEST_INTERVAL_MS - now;
    if (wait > 0) {
      await this.sleep(wait);
    }
    this.lastRequestAt = this.nowMs();
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    await this.pace();
    let response: Response;
    try {
      response = await this.fetchImpl(`${BASE_URL}${path}`, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          "User-Agent": this.userAgent,
          Referer: `${BASE_URL}/`,
          ...(init.headers ?? {}),
        },
      });
    } catch (error) {
      throw new HltbUnavailableError("How Long To Beat could not be reached", { cause: error });
    }
    if (response.status === 429) {
      throw new HltbRateLimitedError(
        parseRetryAfter(response.headers.get("retry-after"), this.nowMs()),
      );
    }
    if (response.status === 403) {
      throw new HltbBlockedError();
    }
    if (!response.ok) {
      throw new HltbUnavailableError(`How Long To Beat returned HTTP ${response.status}`);
    }
    return response;
  }

  private async text(path: string, init: RequestInit = {}): Promise<string> {
    const response = await this.request(path, init);
    const body = await response.text();
    if (body.includes("<title>Client Challenge</title>")) {
      throw new HltbBlockedError();
    }
    return body;
  }

  private async getToken(): Promise<string> {
    const now = this.nowMs();
    if (this.token !== null && now < this.token.expiresAt) {
      return this.token.value;
    }
    const body = await this.text(`/api/search/site/init?t=${now}`, {
      headers: { Accept: "application/json" },
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new HltbBlockedError("How Long To Beat init did not return JSON");
    }
    const value = (parsed as { token?: unknown }).token;
    if (typeof value !== "string" || value === "") {
      throw new HltbBlockedError("How Long To Beat init returned no token");
    }
    this.token = { value, expiresAt: now + TOKEN_TTL_MS };
    return value;
  }

  private async search(name: string): Promise<SearchRow[]> {
    const token = await this.getToken();
    const terms = name
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
      .split(" ")
      .filter((term) => term !== "")
      .slice(0, 10);
    if (terms.length === 0) {
      return [];
    }
    const body = await this.text("/api/search/site", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Origin: BASE_URL,
        "x-auth-token": token,
      },
      body: JSON.stringify({
        searchType: "games",
        searchTerms: terms,
        searchPage: 1,
        size: 20,
        searchOptions: {
          games: {
            userId: 0,
            platform: "",
            sortCategory: "popular",
            rangeCategory: "main",
            rangeTime: { min: 0, max: 0 },
            gameplay: { perspective: "", flow: "", genre: "", difficulty: "" },
            rangeYear: { min: "", max: "" },
            modifier: "hide_dlc",
          },
          users: { sortCategory: "postcount" },
          lists: { sortCategory: "follows" },
          filter: "",
          sort: 0,
          randomizer: 0,
        },
        useCache: true,
      }),
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new HltbBlockedError("How Long To Beat search did not return JSON");
    }
    const rows = (parsed as { data?: unknown }).data;
    return Array.isArray(rows) ? (rows as SearchRow[]) : [];
  }

  private async detail(hltbId: number): Promise<Record<string, unknown> | undefined> {
    const body = await this.text(`/game/${hltbId}`, {
      headers: { Accept: "text/html,application/xhtml+xml" },
    });
    return gameRecord(nextData(body));
  }

  async lookup(appId: number, name: string): Promise<HltbLiveResult> {
    const rows = await this.search(name);
    const candidates = rows
      .filter(
        (row) =>
          row.game_type === "game" &&
          asPositiveInt(row.game_id) !== null &&
          secondsToMinutes(row.comp_main) !== null,
      )
      .slice(0, MAX_CANDIDATES);

    for (const row of candidates) {
      const hltbId = asPositiveInt(row.game_id)!;
      const record = await this.detail(hltbId);
      const profileSteam = asPositiveInt(record?.["profile_steam"]);
      if (profileSteam !== appId) {
        continue;
      }
      const main = secondsToMinutes(record?.["comp_main"]);
      const extras = secondsToMinutes(record?.["comp_plus"]);
      const completionist = secondsToMinutes(record?.["comp_100"]);
      const triple = normalizeTriple(main, extras, completionist);
      if (triple.main === null && triple.extras === null && triple.completionist === null) {
        return { status: "no_match" };
      }
      return {
        status: "matched",
        hltbId,
        mainStoryMinutes: triple.main,
        mainExtrasMinutes: triple.extras,
        completionistMinutes: triple.completionist,
      };
    }
    return { status: "no_match" };
  }
}
