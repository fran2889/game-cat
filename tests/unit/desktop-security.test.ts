import { describe, expect, it } from "vitest";
import {
  attachWindowSecurity,
  describeDeniedTarget,
  isAllowedExternalUrl,
  isSteamCatUrl,
} from "../../desktop/src/security.ts";

const ORIGIN = "http://127.0.0.1:54321";

describe("desktop external-link allowlist", () => {
  it.each([
    "https://store.steampowered.com/app/620/",
    "https://store.steampowered.com/app/620",
    "https://steamcommunity.com/dev/apikey",
    "https://howlongtobeat.com/game/7231",
    "steam://rungameid/620",
  ])("allows the documented destination %s", (url) => {
    expect(isAllowedExternalUrl(url)).toBe(true);
  });

  it.each([
    ["empty", ""],
    ["not a URL", "not a URL"],
    ["malformed URL", "https://[::1"],
    ["leading whitespace", " https://store.steampowered.com/app/620/"],
    ["trailing newline", "https://store.steampowered.com/app/620/\n"],
    ["Steam Store over http", "http://store.steampowered.com/app/620/"],
    ["Steam API key page over http", "http://steamcommunity.com/dev/apikey"],
    ["HLTB over http", "http://howlongtobeat.com/game/7231"],
    ["file scheme", "file:///etc/passwd"],
    ["javascript scheme", "javascript:alert(1)"],
    ["mailto scheme", "mailto:player@example.test"],
    ["unlisted HTTPS origin", "https://example.test/app/620/"],
    ["Steam Store lookalike host", "https://store.steampowered.com.example.test/app/620/"],
    ["Steam Store subdomain", "https://beta.store.steampowered.com/app/620/"],
    ["Steam Store extra path", "https://store.steampowered.com/app/620/reviews/"],
    ["Steam Store non-numeric app id", "https://store.steampowered.com/app/portal-2/"],
    ["Steam Store missing app id", "https://store.steampowered.com/app/"],
    ["Steam Store zero app id", "https://store.steampowered.com/app/0/"],
    ["Steam Store leading-zero app id", "https://store.steampowered.com/app/0620/"],
    ["Steam Store query", "https://store.steampowered.com/app/620/?utm_source=test"],
    ["Steam Store fragment", "https://store.steampowered.com/app/620/#reviews"],
    ["Steam Store credentials", "https://user:pass@store.steampowered.com/app/620/"],
    ["Steam Store non-default port", "https://store.steampowered.com:444/app/620/"],
    ["Steam API key extra path", "https://steamcommunity.com/dev/apikey/extra"],
    ["Steam API key trailing slash", "https://steamcommunity.com/dev/apikey/"],
    ["Steam API key query", "https://steamcommunity.com/dev/apikey?x=1"],
    ["Steam API key fragment", "https://steamcommunity.com/dev/apikey#top"],
    ["Steam API key credentials", "https://user@steamcommunity.com/dev/apikey"],
    ["Steam API key non-default port", "https://steamcommunity.com:444/dev/apikey"],
    ["HLTB extra path", "https://howlongtobeat.com/game/7231/reviews"],
    ["HLTB trailing slash", "https://howlongtobeat.com/game/7231/"],
    ["HLTB non-numeric id", "https://howlongtobeat.com/game/portal-2"],
    ["HLTB missing id", "https://howlongtobeat.com/game/"],
    ["HLTB zero id", "https://howlongtobeat.com/game/0"],
    ["HLTB leading-zero id", "https://howlongtobeat.com/game/07231"],
    ["HLTB query", "https://howlongtobeat.com/game/7231?x=1"],
    ["HLTB fragment", "https://howlongtobeat.com/game/7231#x"],
    ["HLTB credentials", "https://user:pass@howlongtobeat.com/game/7231"],
    ["HLTB non-default port", "https://howlongtobeat.com:444/game/7231"],
    ["steam malformed scheme", "steam:/rungameid/620"],
    ["steam wrong verb", "steam://run/620"],
    ["steam missing app id", "steam://rungameid/"],
    ["steam non-numeric app id", "steam://rungameid/portal-2"],
    ["steam zero app id", "steam://rungameid/0"],
    ["steam leading-zero app id", "steam://rungameid/0620"],
    ["steam extra path", "steam://rungameid/620/extra"],
    ["steam trailing slash", "steam://rungameid/620/"],
    ["steam query", "steam://rungameid/620?x=1"],
    ["steam fragment", "steam://rungameid/620#x"],
    ["steam credentials", "steam://user@rungameid/620"],
    ["steam port", "steam://rungameid:444/620"],
  ])("denies %s", (_label, url) => {
    expect(isAllowedExternalUrl(url)).toBe(false);
  });
});

describe("desktop steam-cat origin guard", () => {
  it.each(["http://127.0.0.1:54321/", "http://127.0.0.1:54321/games/620?tab=about#top"])(
    "accepts the exact loopback origin %s",
    (url) => {
      expect(isSteamCatUrl(url, ORIGIN)).toBe(true);
    },
  );

  it.each([
    ["HTTPS", "https://127.0.0.1:54321/"],
    ["different port", "http://127.0.0.1:54322/"],
    ["localhost hostname", "http://localhost:54321/"],
    ["external host", "https://example.test/"],
    ["credentials", "http://user:pass@127.0.0.1:54321/"],
    ["file scheme", "file:///etc/passwd"],
    ["steam scheme", "steam://rungameid/620"],
    ["malformed", "not a URL"],
  ])("rejects %s", (_label, url) => {
    expect(isSteamCatUrl(url, ORIGIN)).toBe(false);
  });
});

describe("desktop denied-target diagnostics", () => {
  it("logs scheme and host only, never paths, queries, or credentials", () => {
    expect(describeDeniedTarget("https://user:pass@evil.example/secret?key=value#frag")).toBe(
      "https://evil.example",
    );
    expect(describeDeniedTarget("steam://rungameid/620?key=value")).toBe("steam://rungameid");
    expect(describeDeniedTarget("not a URL")).toBe("invalid-url");
  });
});

interface FakeWindowSecurity {
  contents: Parameters<typeof attachWindowSecurity>[0];
  emit(event: string, ...args: unknown[]): void;
  openWindow(url: string): unknown;
}

function createFakeContents(): FakeWindowSecurity {
  const listeners = new Map<string, (...args: unknown[]) => void>();
  let windowOpenHandler: ((details: { url: string }) => unknown) | null = null;
  const contents = {
    on(event: string, listener: (...args: unknown[]) => void) {
      listeners.set(event, listener);
      return contents;
    },
    setWindowOpenHandler(handler: (details: { url: string }) => unknown) {
      windowOpenHandler = handler;
    },
  };
  return {
    contents: contents as unknown as Parameters<typeof attachWindowSecurity>[0],
    emit(event, ...args) {
      listeners.get(event)?.(...args);
    },
    openWindow(url) {
      return windowOpenHandler?.({ url });
    },
  };
}

function eventDetails(url: string, extra: Record<string, unknown> = {}) {
  const state = { prevented: false };
  return {
    url,
    preventDefault() {
      state.prevented = true;
    },
    state,
    ...extra,
  };
}

describe("desktop window navigation and window guards", () => {
  it("keeps same-origin navigation and denies/open-externalizes main-frame navigation", () => {
    const fake = createFakeContents();
    const opened: string[] = [];
    const denied: string[] = [];
    attachWindowSecurity(fake.contents, {
      origin: ORIGIN,
      openExternal: (url) => {
        opened.push(url);
      },
      onDenied: (description) => denied.push(description),
    });

    const sameOrigin = eventDetails(`${ORIGIN}/games/620`);
    fake.emit("will-navigate", sameOrigin);
    expect(sameOrigin.state.prevented).toBe(false);

    const allowedExternal = eventDetails("https://store.steampowered.com/app/620/");
    fake.emit("will-navigate", allowedExternal);
    expect(allowedExternal.state.prevented).toBe(true);
    expect(opened).toEqual(["https://store.steampowered.com/app/620/"]);

    const disallowed = eventDetails("https://example.test/phish");
    fake.emit("will-navigate", disallowed);
    expect(disallowed.state.prevented).toBe(true);
    expect(opened).toEqual(["https://store.steampowered.com/app/620/"]);
    expect(denied).toEqual(["https://example.test"]);
  });

  it("guards redirects the same way as navigation", () => {
    const fake = createFakeContents();
    const opened: string[] = [];
    const denied: string[] = [];
    attachWindowSecurity(fake.contents, {
      origin: ORIGIN,
      openExternal: (url) => {
        opened.push(url);
      },
      onDenied: (description) => denied.push(description),
    });

    const allowedRedirect = eventDetails("https://howlongtobeat.com/game/7231");
    fake.emit("will-redirect", allowedRedirect);
    expect(allowedRedirect.state.prevented).toBe(true);
    expect(opened).toEqual(["https://howlongtobeat.com/game/7231"]);

    const deniedRedirect = eventDetails("http://127.0.0.1:54322/steal");
    fake.emit("will-redirect", deniedRedirect);
    expect(deniedRedirect.state.prevented).toBe(true);
    expect(denied).toEqual(["http://127.0.0.1:54322"]);
  });

  it("denies subframe navigation away from the steam-cat origin", () => {
    const fake = createFakeContents();
    const opened: string[] = [];
    const denied: string[] = [];
    attachWindowSecurity(fake.contents, {
      origin: ORIGIN,
      openExternal: (url) => {
        opened.push(url);
      },
      onDenied: (description) => denied.push(description),
    });

    const frameExternal = eventDetails("https://example.test/widget", { isMainFrame: false });
    fake.emit("will-frame-navigate", frameExternal);
    expect(frameExternal.state.prevented).toBe(true);
    expect(opened).toEqual([]);
    expect(denied).toEqual(["https://example.test"]);

    const frameSameOrigin = eventDetails(`${ORIGIN}/frame`, { isMainFrame: false });
    fake.emit("will-frame-navigate", frameSameOrigin);
    expect(frameSameOrigin.state.prevented).toBe(false);
  });

  it("denies unexpected windows and externalizes only allowlisted window opens", () => {
    const fake = createFakeContents();
    const opened: string[] = [];
    const denied: string[] = [];
    attachWindowSecurity(fake.contents, {
      origin: ORIGIN,
      openExternal: (url) => {
        opened.push(url);
      },
      onDenied: (description) => denied.push(description),
    });

    expect(fake.openWindow("https://store.steampowered.com/app/620/")).toEqual({
      action: "deny",
    });
    expect(fake.openWindow("https://example.test/")).toEqual({ action: "deny" });
    expect(fake.openWindow(`${ORIGIN}/games/620`)).toEqual({ action: "deny" });
    expect(opened).toEqual(["https://store.steampowered.com/app/620/"]);
    expect(denied).toEqual(["https://example.test", ORIGIN]);
  });

  it("denies webview attachment", () => {
    const fake = createFakeContents();
    attachWindowSecurity(fake.contents, {
      origin: ORIGIN,
      openExternal: () => {},
    });

    const webview = eventDetails("https://example.test/");
    fake.emit("will-attach-webview", webview, {}, {});
    expect(webview.state.prevented).toBe(true);
  });
});
