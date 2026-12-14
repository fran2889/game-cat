import { describe, expect, it } from "vitest";
import {
  activeHltbLookupId,
  hltbLookupDeferred,
  hltbRetryAt,
} from "../../src/client/hltb-lookup.ts";
import type { HltbStatus } from "../../src/shared/types.ts";

function status(overrides: Partial<HltbStatus> = {}): HltbStatus {
  return {
    withTimes: 0,
    withoutTimes: 0,
    confidence: { exact: 0, high: 0, medium: 0 },
    lastUpdatedAt: null,
    dataset: { rows: 0, version: null, crawledAt: null },
    source: {
      status: "unknown",
      lastSuccessAt: null,
      lastAttemptAt: null,
      retryAfterAt: null,
      lastError: null,
    },
    activeLookup: null,
    lastLookup: null,
    ...overrides,
  };
}

const run = {
  id: "7",
  status: "running" as const,
  startedAt: "2026-12-14T10:00:00Z",
  finishedAt: null,
  total: 2,
  done: 1,
  matched: 1,
  unmatched: 0,
  failed: 0,
  error: null,
};

describe("activeHltbLookupId", () => {
  it("returns the active run so a reload keeps polling", () => {
    expect(activeHltbLookupId(status({ activeLookup: run }))).toBe("7");
  });

  it("returns null when no lookup is active or status is absent", () => {
    expect(activeHltbLookupId(status())).toBeNull();
    expect(activeHltbLookupId(null)).toBeNull();
  });
});

describe("hltbRetryAt", () => {
  it("parses the recorded timestamp", () => {
    const deferred = status({
      source: { ...status().source, retryAfterAt: "2026-12-14T10:15:00Z" },
    });
    expect(hltbRetryAt(deferred)).toBe(Date.parse("2026-12-14T10:15:00Z"));
  });

  it("returns null for a missing or unparseable value", () => {
    expect(hltbRetryAt(status())).toBeNull();
    expect(
      hltbRetryAt(status({ source: { ...status().source, retryAfterAt: "not-a-date" } })),
    ).toBeNull();
  });
});

describe("hltbLookupDeferred", () => {
  const deferred = status({
    source: { ...status().source, retryAfterAt: "2026-12-14T10:15:00Z" },
  });

  it("is true before the deadline and false at or after it", () => {
    expect(hltbLookupDeferred(deferred, Date.parse("2026-12-14T10:14:59Z"))).toBe(true);
    expect(hltbLookupDeferred(deferred, Date.parse("2026-12-14T10:15:00Z"))).toBe(false);
    expect(hltbLookupDeferred(deferred, Date.parse("2026-12-14T10:16:00Z"))).toBe(false);
  });

  it("is false without a recorded deadline", () => {
    expect(hltbLookupDeferred(status(), Date.now())).toBe(false);
    expect(hltbLookupDeferred(null, Date.now())).toBe(false);
  });
});
