import type { HltbStatus } from "../shared/types.ts";

/**
 * Pure helpers for the Settings HLTB card. The page may mount while a lookup
 * it did not start is already running, so the active run comes from `Status`,
 * not only from the POST response.
 */

/** The lookup to poll: a locally started run or the active run from Status. */
export function activeHltbLookupId(hltb: HltbStatus | null | undefined): string | null {
  return hltb?.activeLookup?.id ?? null;
}

/** The recorded source backoff as epoch milliseconds, or `null`. */
export function hltbRetryAt(hltb: HltbStatus | null | undefined): number | null {
  const value = hltb?.source.retryAfterAt;
  if (value === null || value === undefined) {
    return null;
  }
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
}

/** True while the recorded rate-limit or block deadline is still ahead. */
export function hltbLookupDeferred(
  hltb: HltbStatus | null | undefined,
  now: number,
): boolean {
  const at = hltbRetryAt(hltb);
  return at !== null && at > now;
}
