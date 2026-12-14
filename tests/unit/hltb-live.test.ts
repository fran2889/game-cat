import { describe, expect, it } from "vitest";
import {
  HltbBlockedError,
  HltbLiveSource,
  HltbRateLimitedError,
} from "../../src/server/hltb/live.ts";

const SEARCH_ROW = {
  game_id: 7231,
  game_name: "Portal 2",
  game_type: "game",
  comp_main: 30957,
  comp_plus: 49562,
  comp_100: 82704,
};

function detailPage(profileSteam: number | string): string {
  const data = {
    props: {
      pageProps: {
        game: {
          data: {
            game: {
              game_id: 7231,
              profile_steam: profileSteam,
              comp_main: 30957,
              comp_plus: 49562,
              comp_100: 82704,
            },
          },
        },
      },
    },
  };
  return `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></body></html>`;
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function sourceWith(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): HltbLiveSource {
  return new HltbLiveSource({
    fetch: (input, init) => Promise.resolve(handler(String(input), init)),
    sleep: () => Promise.resolve(),
    nowMs: () => 0,
  });
}

describe("HltbLiveSource", () => {
  it("follows token -> search -> detail and confirms the Steam App ID", async () => {
    const urls: string[] = [];
    const source = sourceWith((url) => {
      urls.push(url);
      if (url.includes("/init")) {
        return json({ token: "test-token" });
      }
      if (url.endsWith("/api/search/site")) {
        return json({ data: [SEARCH_ROW] });
      }
      return new Response(detailPage(620), {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    });

    await expect(source.lookup(620, "Portal 2")).resolves.toEqual({
      status: "matched",
      hltbId: 7231,
      mainStoryMinutes: 516,
      mainExtrasMinutes: 826,
      completionistMinutes: 1378,
    });
    expect(urls).toHaveLength(3);
    expect(urls[1]).toBe("https://howlongtobeat.com/api/search/site");
    expect(urls[2]).toBe("https://howlongtobeat.com/game/7231");
  });

  it("sends Unicode title terms instead of treating them as empty", async () => {
    const bodies: unknown[] = [];
    const source = sourceWith((url, init) => {
      if (url.includes("/init")) return json({ token: "test-token" });
      if (url.endsWith("/api/search/site")) {
        bodies.push(JSON.parse(String(init?.body)));
        return json({ data: [SEARCH_ROW] });
      }
      return new Response(detailPage(620), {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    });

    await source.lookup(620, "Ведьмак 3 — 狂野狩猎");

    expect(bodies).toEqual([
      expect.objectContaining({ searchTerms: ["ведьмак", "3", "狂野狩猎"] }),
    ]);
  });

  it("does not store a title-only match", async () => {
    const source = sourceWith((url) => {
      if (url.includes("/init")) return json({ token: "test-token" });
      if (url.endsWith("/api/search/site")) return json({ data: [SEARCH_ROW] });
      return new Response(detailPage(999), {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    });

    await expect(source.lookup(620, "Portal 2")).resolves.toEqual({ status: "no_match" });
  });

  it("raises a rate-limit error and carries Retry-After", async () => {
    const source = sourceWith(
      () => new Response("", { status: 429, headers: { "retry-after": "90" } }),
    );
    await expect(source.lookup(620, "Portal 2")).rejects.toMatchObject({
      name: "HltbRateLimitedError",
      retryAfterSeconds: 90,
    } satisfies Partial<HltbRateLimitedError>);
  });

  it("computes an HTTP-date Retry-After from the injected clock", async () => {
    const now = Date.parse("2026-12-14T10:00:00Z");
    const source = new HltbLiveSource({
      fetch: () =>
        Promise.resolve(
          new Response("", {
            status: 429,
            headers: { "retry-after": "Mon, 14 Dec 2026 10:01:30 GMT" },
          }),
        ),
      sleep: () => Promise.resolve(),
      nowMs: () => now,
    });
    await expect(source.lookup(620, "Portal 2")).rejects.toMatchObject({
      name: "HltbRateLimitedError",
      retryAfterSeconds: 90,
    });
  });

  it("raises a blocked error for the Fastly challenge page", async () => {
    const source = sourceWith(
      () =>
        new Response("<html><head><title>Client Challenge</title></head></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    );
    await expect(source.lookup(620, "Portal 2")).rejects.toBeInstanceOf(HltbBlockedError);
  });
});
