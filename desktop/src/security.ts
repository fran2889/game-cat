const STEAM_STORE_APP_PATH = /^\/app\/[1-9]\d*\/?$/;
const HLTB_GAME_PATH = /^\/game\/[1-9]\d*$/;
const STEAM_RUN_GAME_PATH = /^\/[1-9]\d*$/;

/**
 * Only the documented external destinations leave the desktop shell. The
 * renderer itself never receives Node or shell access.
 */
export function isAllowedExternalUrl(raw: string): boolean {
  if (raw !== raw.trim() || /[\u0000-\u001f\u007f]/.test(raw)) {
    return false;
  }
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
    return (
      url.hostname === "rungameid" && url.port === "" && STEAM_RUN_GAME_PATH.test(url.pathname)
    );
  }
  return false;
}

/** True only for the exact loopback origin of this running steam-cat server. */
export function isSteamCatUrl(raw: string, origin: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  const expected = new URL(origin);
  return (
    url.username === "" &&
    url.password === "" &&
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
    return `${url.protocol}//${url.host}`;
  } catch {
    return "invalid-url";
  }
}

export interface WindowSecurityOptions {
  origin: string;
  openExternal(url: string): Promise<void> | void;
  onDenied?(description: string): void;
}

interface NavigationEvent {
  preventDefault(): void;
  readonly url: string;
  readonly isMainFrame?: boolean;
}

interface SecurityContents {
  on(
    event: "will-navigate" | "will-redirect",
    listener: (details: NavigationEvent) => void,
  ): unknown;
  on(event: "will-frame-navigate", listener: (details: NavigationEvent) => void): unknown;
  on(event: "will-attach-webview", listener: (event: { preventDefault(): void }) => void): unknown;
  setWindowOpenHandler(handler: (details: { url: string }) => { action: "deny" }): void;
}

/**
 * Keep the window on the steam-cat loopback origin. Allowlisted Steam/HLTB
 * destinations are handed to the OS external-open boundary; everything else,
 * including new windows and webviews, is denied.
 */
export function attachWindowSecurity(contents: unknown, options: WindowSecurityOptions): void {
  const target = contents as SecurityContents;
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
    if (isSteamCatUrl(target, options.origin)) {
      return;
    }
    event.preventDefault();
    handleExternal(target);
  };

  target.on("will-navigate", (details) => {
    guardNavigation(details, details.url);
  });
  target.on("will-redirect", (details) => {
    guardNavigation(details, details.url);
  });
  target.on("will-frame-navigate", (details) => {
    // Main-frame navigation is handled by will-navigate. Subframes may only
    // stay on the steam-cat origin; they never open external destinations.
    if (details.isMainFrame === true || isSteamCatUrl(details.url, options.origin)) {
      return;
    }
    details.preventDefault();
    options.onDenied?.(describeDeniedTarget(details.url));
  });
  target.setWindowOpenHandler(({ url }) => {
    handleExternal(url);
    return { action: "deny" };
  });
  target.on("will-attach-webview", (event) => {
    event.preventDefault();
  });
}
