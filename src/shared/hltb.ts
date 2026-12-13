/**
 * HLTB Time and HLTB Match rules shared by the server, the dataset builder, and
 * the client. The matcher is pure so the bundled snapshot and the live lookup
 * use one ranking rule.
 */

export const HLTB_CONFIDENCES = ["exact", "high", "medium"] as const;
export type HltbConfidence = (typeof HLTB_CONFIDENCES)[number];

export const HLTB_METHODS = ["dataset", "steam_app_id"] as const;
export type HltbMethod = (typeof HLTB_METHODS)[number];

/** The three HLTB estimates, in integer minutes. */
export interface HltbTimes {
  mainStoryMinutes: number | null;
  mainExtrasMinutes: number | null;
  completionistMinutes: number | null;
  confidence: HltbConfidence;
  hltbId: number | null;
  hltbUrl: string | null;
  updatedAt: string;
}

export const HLTB_MINUTES_MIN = 1;
export const HLTB_MINUTES_MAX = 100_000;
export const HLTB_MAX_YEAR_DISTANCE = 3;

/** Exact HLTB platform tokens that mean a Steam-relevant platform. */
const STEAM_PLATFORM_TOKENS = new Set(["pc", "pc vr", "mac", "linux"]);

/**
 * True when an HLTB platform list contains PC, Mac, Linux, or PC VR.
 *
 * Exact tokens only: "Amstrad CPC", "NEC PC-98", and "Windows Phone" are not
 * Steam platforms and must not be mistaken for "PC".
 */
export function isSteamPlatformList(platform: string): boolean {
  return platform.split(",").some((entry) => STEAM_PLATFORM_TOKENS.has(entry.trim().toLowerCase()));
}

const ROMAN_VALUES: Readonly<Record<string, number>> = {
  ii: 2,
  iii: 3,
  iv: 4,
  vi: 6,
  vii: 7,
  viii: 8,
  ix: 9,
  xi: 11,
  xii: 12,
  xiii: 13,
  xiv: 14,
  xv: 15,
  xvi: 16,
  xvii: 17,
  xviii: 18,
  xix: 19,
  xx: 20,
};

/**
 * Normalize a Game or HLTB title for dataset matching.
 *
 * NFKD, strip marks, lowercase, `&` to `and`, punctuation to space, multi-letter
 * Roman numerals to Arabic, then drop a leading article. Deliberately not the
 * v1 `name_key`: this key is only for HLTB matching, never for display or Rule
 * text.
 */
export function hltbMatchKey(name: string): string {
  const base = name
    .replace(/[™®©℠℗]/g, " ")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

  const tokens = base
    .split(" ")
    .filter((token) => token !== "")
    .map((token) => {
      const value = ROMAN_VALUES[token];
      return value === undefined ? token : String(value);
    });

  if (tokens.length > 1 && (tokens[0] === "the" || tokens[0] === "a" || tokens[0] === "an")) {
    tokens.shift();
  }
  return tokens.join(" ");
}

export interface HltbCandidate {
  hltbId: number;
  releaseYear: number | null;
  kind: string;
  mainStoryMinutes: number | null;
  mainExtrasMinutes: number | null;
  completionistMinutes: number | null;
}

export interface HltbMatchDecision {
  candidate: HltbCandidate;
  confidence: Exclude<HltbConfidence, "exact">;
  /** `null` when the Game or the chosen row has no year. */
  yearDistance: number | null;
  /** True when more than one candidate shared the closest distance. */
  ambiguous: boolean;
}

function hasAnyTime(candidate: HltbCandidate): boolean {
  return (
    candidate.mainStoryMinutes !== null ||
    candidate.mainExtrasMinutes !== null ||
    candidate.completionistMinutes !== null
  );
}

function distance(candidate: HltbCandidate, steamYear: number): number {
  return candidate.releaseYear === null
    ? Number.POSITIVE_INFINITY
    : Math.abs(candidate.releaseYear - steamYear);
}

function timeCount(candidate: HltbCandidate): number {
  return [
    candidate.mainStoryMinutes,
    candidate.mainExtrasMinutes,
    candidate.completionistMinutes,
  ].filter((value) => value !== null).length;
}

function rankCandidates(candidates: readonly HltbCandidate[], steamYear: number): HltbCandidate[] {
  return [...candidates].sort((left, right) => {
    const leftDistance = distance(left, steamYear);
    const rightDistance = distance(right, steamYear);
    if (leftDistance !== rightDistance) {
      return leftDistance - rightDistance;
    }
    const leftGame = left.kind === "game" ? 0 : 1;
    const rightGame = right.kind === "game" ? 0 : 1;
    if (leftGame !== rightGame) {
      return leftGame - rightGame;
    }
    const leftTimes = timeCount(left);
    const rightTimes = timeCount(right);
    if (leftTimes !== rightTimes) {
      return rightTimes - leftTimes;
    }
    return left.hltbId - right.hltbId;
  });
}

/**
 * Title-first dataset matching.
 *
 * A single candidate is accepted by title alone. With several candidates the
 * closest release year wins; a tie keeps the best row but marks the Match
 * ambiguous. A gap of more than `HLTB_MAX_YEAR_DISTANCE` is treated as a
 * different game and left to the live lookup. Multiple candidates with no
 * Steam year cannot be anchored and are also left to the live lookup.
 */
export function chooseHltbCandidate(
  candidates: readonly HltbCandidate[],
  steamYear: number | null,
): HltbMatchDecision | null {
  const usable = candidates.filter(hasAnyTime);
  if (usable.length === 0) {
    return null;
  }

  if (usable.length === 1) {
    const candidate = usable[0]!;
    const yearDistance =
      steamYear === null || candidate.releaseYear === null
        ? null
        : Math.abs(candidate.releaseYear - steamYear);
    if (yearDistance !== null && yearDistance > HLTB_MAX_YEAR_DISTANCE) {
      return null;
    }
    return {
      candidate,
      confidence: yearDistance === 0 ? "high" : "medium",
      yearDistance,
      ambiguous: false,
    };
  }

  if (steamYear === null) {
    return null;
  }

  const ranked = rankCandidates(usable, steamYear);
  const best = ranked[0]!;
  const bestDistance = distance(best, steamYear);
  if (bestDistance > HLTB_MAX_YEAR_DISTANCE) {
    return null;
  }
  const tied = ranked.filter((candidate) => distance(candidate, steamYear) === bestDistance);
  return {
    candidate: best,
    confidence: bestDistance === 0 && tied.length === 1 ? "high" : "medium",
    yearDistance: Number.isFinite(bestDistance) ? bestDistance : null,
    ambiguous: tied.length > 1,
  };
}

/** The documented HLTB page URL for an HLTB game ID. */
export function hltbUrl(hltbId: number | null): string | null {
  return hltbId === null ? null : `https://howlongtobeat.com/game/${hltbId}`;
}

/** Convert HLTB decimal hours to the stored integer minutes. */
export function hoursToMinutes(hours: number): number | null {
  if (!Number.isFinite(hours) || hours <= 0) {
    return null;
  }
  const minutes = Math.round(hours * 60);
  return minutes >= HLTB_MINUTES_MIN && minutes <= HLTB_MINUTES_MAX ? minutes : null;
}
