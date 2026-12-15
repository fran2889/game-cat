import type { WebContents } from "electron";

const STEAM_STORE_APP_PATH = /^\/app\/\d+\/?$/;
const HLTB_GAME_PATH = /^\/game\/\d+\/?$/;
const STEAM_RUN_GAME_PATH = /^\/\d+$/;

/**
 * Only the documented external destinations leave the desktop shell. The
 * renderer itself never receives Node or shell access.
 */
export function isAllowedExternalUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    return false;
  }
  if (url.protocol === "https:") {
    if (url.port !== "") {
      return false;
    }
    switch (url.hostname) {
      case "store.steampowered.com":
        return STEAM_STORE_APP_PATH.test(url.pathname);
      case "steamcommunity.com":
        return url.pathname === "/dev/apikey";
      case "howlongtobeat.com":
        return HLTB_GAME_PATH.test(url.pathname);
      default:
        return false;
    }
  }
  if (url.protocol === "steam:") {
    return url.hostname === "rungameid" && STEAM_RUN_GAME_PATH.test(url.pathname);
  }
  return false;
}

/** True only for the exact loopback origin of this running game-cat server. */
export function isGameCatUrl(raw: string, origin: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  const expected = new URL(origin);
  return (
    url.protocol === "http:" &&
    expected.protocol === "http:" &&
    url.hostname === expected.hostname &&
    url.port === expected.port &&
    url.origin === expected.origin
  );
}

/** Safe diagnostic label: scheme and host only, never paths or query strings. */
export function describeDeniedTarget(raw: string): string {
  try {
    const url = new URL(raw);
    return `${url.protocol}//${url.hostname}`;
  } catch {
    return "invalid-url";
  }
}

export interface WindowSecurityOptions {
  origin: string;
  openExternal(url: string): Promise<void> | void;
  onDenied?(description: string): void;
}

/**
 * Keep the window on the game-cat loopback origin. Allowlisted Steam/HLTB
 * destinations are handed to the OS external-open boundary; everything else,
 * including new windows and webviews, is denied.
 */
export function attachWindowSecurity(contents: WebContents, options: WindowSecurityOptions): void {
  const handleExternal = (target: string): void => {
    if (!isAllowedExternalUrl(target)) {
      options.onDenied?.(describeDeniedTarget(target));
      return;
    }
    void Promise.resolve(options.openExternal(target)).catch((error: unknown) => {
      options.onDenied?.(`external-open-failed:${(error as Error).message}`);
    });
  };

  const guardNavigation = (event: { preventDefault(): void }, target: string): void => {
    if (isGameCatUrl(target, options.origin)) {
      return;
    }
    event.preventDefault();
    handleExternal(target);
  };

  contents.on("will-navigate", (event, target) => {
    guardNavigation(event, target);
  });
  contents.on("will-redirect", (event, target) => {
    guardNavigation(event, target);
  });
  contents.setWindowOpenHandler(({ url }) => {
    handleExternal(url);
    return { action: "deny" };
  });
  contents.on("will-attach-webview", (event) => {
    event.preventDefault();
  });
}
