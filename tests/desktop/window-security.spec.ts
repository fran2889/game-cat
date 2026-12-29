import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";
import {
  DESKTOP_APP_DIR,
  desktopEnv,
  electronExecutable,
  makeDesktopFixture,
  readOpenedUrls,
  snapshotDirectory,
  type DesktopFixture,
} from "./fixture.ts";

async function launchDesktop(fixture: DesktopFixture): Promise<{
  electronApp: ElectronApplication;
  page: Awaited<ReturnType<ElectronApplication["firstWindow"]>>;
}> {
  const electronApp = await electron.launch({
    executablePath: electronExecutable(),
    args: [DESKTOP_APP_DIR, "--data-dir", fixture.dataDir],
    env: desktopEnv(fixture.steam.root, {
      XDG_CONFIG_HOME: fixture.profileDir,
      STEAM_CAT_DESKTOP_TEST_EXTERNAL_OPEN_LOG: fixture.externalOpenLog,
    }),
  });
  await electronApp.context().route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1") {
      await route.continue();
      return;
    }
    await route.abort();
  });
  const page = await electronApp.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  return { electronApp, page };
}

async function windowCount(electronApp: ElectronApplication): Promise<number> {
  return electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
}

async function scanPortalLibrary(origin: string): Promise<void> {
  const scan = await fetch(`${origin}/api/refresh`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ scope: "library" }),
  });
  expect(scan.status).toBe(202);
  await expect
    .poll(
      async () => {
        const response = await fetch(`${origin}/api/games?search=Portal%202`);
        const body = (await response.json()) as { data: unknown[] };
        return body.data.length;
      },
      { timeout: 15_000 },
    )
    .toBe(1);
  const match = await fetch(`${origin}/api/hltb/match`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  expect(match.status).toBe(200);
}

test("documented external links and installed Launch use the external-open double without writing Steam files", async () => {
  const fixture = makeDesktopFixture();
  let electronApp: ElectronApplication | undefined;
  try {
    const launched = await launchDesktop(fixture);
    electronApp = launched.electronApp;
    const { page } = launched;
    const origin = new URL(page.url()).origin;
    await scanPortalLibrary(origin);
    await page.reload();

    const portalCard = page.locator(".game-card").filter({ hasText: "Portal 2" });
    await expect(portalCard).toBeVisible();
    const steamBefore = snapshotDirectory(fixture.steam.root);

    await portalCard.locator("a.card-open").click();
    const detail = page.locator('[role="dialog"].detail-dialog');
    await expect(detail.getByRole("heading", { name: "Portal 2" })).toBeVisible();

    const hltb = detail.getByRole("link", { name: /Open on How Long To Beat/ });
    await expect(hltb).toBeVisible();
    await expect(hltb).toHaveAttribute("href", "https://howlongtobeat.com/game/7231");
    await hltb.click();
    await expect
      .poll(() => readOpenedUrls(fixture.externalOpenLog))
      .toEqual(["https://howlongtobeat.com/game/7231"]);

    const store = detail.getByRole("link", { name: "View on Steam Store" });
    await expect(store).toHaveAttribute("href", "https://store.steampowered.com/app/620/");
    await store.click();
    await expect
      .poll(() => readOpenedUrls(fixture.externalOpenLog))
      .toEqual(["https://howlongtobeat.com/game/7231", "https://store.steampowered.com/app/620/"]);

    const launch = detail.getByRole("link", { name: "Launch" });
    await expect(launch).toHaveAttribute("href", "steam://rungameid/620");
    // The handler intercepts the custom-scheme navigation, so dispatch the
    // anchor click without waiting for a navigation that must never commit.
    await launch.evaluate((element) => (element as HTMLAnchorElement).click());
    await expect
      .poll(() => page.evaluate(() => document.body.innerText.includes("Opening Steam…")))
      .toBe(true);
    await expect
      .poll(() => readOpenedUrls(fixture.externalOpenLog))
      .toEqual([
        "https://howlongtobeat.com/game/7231",
        "https://store.steampowered.com/app/620/",
        "steam://rungameid/620",
      ]);
    expect(new URL(page.url()).origin).toBe(origin);
    expect(await windowCount(electronApp)).toBe(1);

    // Non-installed Launch stays disabled with the v1 explanation and does not
    // reach the OS external-open boundary.
    await page.keyboard.press("Escape");
    await expect(detail).toHaveCount(0);
    const dotaCard = page.locator(".game-card").filter({ hasText: "Dota 2" });
    await expect(dotaCard).toBeVisible();
    await dotaCard.locator("a.card-open").click();
    const dotaDetail = page.locator('[role="dialog"].detail-dialog');
    await expect(dotaDetail.getByRole("heading", { name: "Dota 2" })).toBeVisible();
    await expect(dotaDetail.getByText("Not installed", { exact: true })).toBeVisible();
    const disabledLaunch = dotaDetail.getByRole("button", { name: "Launch" });
    await expect(disabledLaunch).toBeDisabled();
    await expect(disabledLaunch).toHaveAttribute(
      "title",
      "Install the game in Steam to launch it.",
    );
    await page.waitForTimeout(150);
    expect(readOpenedUrls(fixture.externalOpenLog)).not.toContain("steam://rungameid/570");
    await page.keyboard.press("Escape");
    await expect(dotaDetail).toHaveCount(0);

    // The Steam Web API key page link on Settings opens externally too.
    await page.goto(`${origin}/settings`);
    const apiKeyLink = page.getByRole("link", { name: "Get a Steam Web API key" });
    await expect(apiKeyLink).toBeVisible();
    await expect(apiKeyLink).toHaveAttribute("href", "https://steamcommunity.com/dev/apikey");
    await apiKeyLink.click();
    await expect
      .poll(() => readOpenedUrls(fixture.externalOpenLog))
      .toEqual([
        "https://howlongtobeat.com/game/7231",
        "https://store.steampowered.com/app/620/",
        "steam://rungameid/620",
        "https://steamcommunity.com/dev/apikey",
      ]);
    expect(new URL(page.url()).origin).toBe(origin);
    expect(await windowCount(electronApp)).toBe(1);

    // Steam files are untouched by Launch and the link handoffs.
    expect(snapshotDirectory(fixture.steam.root)).toEqual(steamBefore);

    const openedBeforeDenied = readOpenedUrls(fixture.externalOpenLog);
    const windowsBeforeDenied = await windowCount(electronApp);

    // A main-frame navigation away from the steam-cat origin is denied.
    await page.evaluate(() => {
      window.setTimeout(() => {
        window.location.href = "https://evil.example/phish";
      }, 0);
    });
    await page.waitForTimeout(300);
    expect(new URL(page.url()).origin).toBe(origin);
    expect(readOpenedUrls(fixture.externalOpenLog)).toEqual(openedBeforeDenied);

    // Disallowed schemes, origins, ports, credentials, queries, extra paths,
    // and malformed destinations are denied and never create a window.
    await page.evaluate(() => {
      const targets = [
        "https://evil.example/",
        "http://store.steampowered.com/app/620/",
        "file:///etc/passwd",
        "data:text/html,<h1>denied</h1>",
        "https://[::1",
        "not a url",
        "https://store.steampowered.com/app/620/?utm=1",
        "https://store.steampowered.com/app/620/reviews/",
        "https://store.steampowered.com:444/app/620/",
        "https://user:pass@store.steampowered.com/app/620/",
        "steam://rungameid/not-a-number",
        "steam://rungameid/620/extra",
        "steam://rungameid:444/620",
      ];
      for (const target of targets) {
        try {
          window.open(target, "_blank");
        } catch {
          // Chromium rejects malformed URLs before they reach the main process.
        }
      }
    });
    await page.waitForTimeout(300);
    expect(await windowCount(electronApp)).toBe(windowsBeforeDenied);
    expect(readOpenedUrls(fixture.externalOpenLog)).toEqual(openedBeforeDenied);

    // Same-window navigation to an allowlisted external destination is denied
    // in the shell and handed to the OS external-open boundary instead.
    await page.evaluate(() => {
      const anchor = document.createElement("a");
      anchor.href = "https://store.steampowered.com/app/570/";
      anchor.textContent = "same-window external";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
    });
    await expect
      .poll(() => readOpenedUrls(fixture.externalOpenLog))
      .toEqual([...openedBeforeDenied, "https://store.steampowered.com/app/570/"]);
    expect(new URL(page.url()).origin).toBe(origin);
    expect(await windowCount(electronApp)).toBe(windowsBeforeDenied);
  } finally {
    if (electronApp !== undefined) {
      await electronApp.close().catch(() => {});
    }
    fixture.dispose();
  }
});

test("onboarding hands the Steam Web API key link to the external-open double", async () => {
  const fixture = makeDesktopFixture({ apiKey: false });
  let electronApp: ElectronApplication | undefined;
  try {
    const launched = await launchDesktop(fixture);
    electronApp = launched.electronApp;
    const { page } = launched;
    const origin = new URL(page.url()).origin;
    await expect(page).toHaveURL(/\/onboarding$/);
    await expect(page.getByRole("heading", { name: "Connect your Steam library" })).toBeVisible();

    const apiKeyLink = page.getByRole("link", { name: "Get a Steam Web API key" });
    await expect(apiKeyLink).toHaveAttribute("href", "https://steamcommunity.com/dev/apikey");
    await apiKeyLink.click();
    await expect
      .poll(() => readOpenedUrls(fixture.externalOpenLog))
      .toEqual(["https://steamcommunity.com/dev/apikey"]);
    expect(new URL(page.url()).origin).toBe(origin);
    expect(await windowCount(electronApp)).toBe(1);
  } finally {
    if (electronApp !== undefined) {
      await electronApp.close().catch(() => {});
    }
    fixture.dispose();
  }
});
