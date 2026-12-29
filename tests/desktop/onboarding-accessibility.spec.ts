import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";
import { expectNoSeriousA11yViolations } from "../e2e/a11y.ts";
import {
  DESKTOP_APP_DIR,
  desktopEnv,
  electronExecutable,
  makeDesktopFixture,
  type DesktopFixture,
} from "./fixture.ts";

async function launchDesktop(
  fixture: DesktopFixture,
  extraEnv: Record<string, string> = {},
): Promise<{ app: ElectronApplication; externalRequests: string[] }> {
  const app = await electron.launch({
    executablePath: electronExecutable(),
    args: [DESKTOP_APP_DIR, "--data-dir", fixture.dataDir],
    env: desktopEnv(fixture.steam.root, {
      XDG_CONFIG_HOME: fixture.profileDir,
      STEAM_CAT_DESKTOP_TEST_EXTERNAL_OPEN_LOG: fixture.externalOpenLog,
      ...extraEnv,
    }),
  });
  const externalRequests: string[] = [];
  await app.context().route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1") {
      await route.continue();
      return;
    }
    externalRequests.push(route.request().url());
    await route.abort();
  });
  return { app, externalRequests };
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`request to ${url} failed with ${response.status}: ${text}`);
  }
  return (JSON.parse(text) as { data: T }).data;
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
        const games = await apiJson<Array<{ name: string }>>(
          `${origin}/api/games?search=Portal%202`,
        );
        return games.map((game) => game.name);
      },
      { timeout: 15_000 },
    )
    .toEqual(["Portal 2"]);
}

test("onboarding completes inside the desktop window offline and opens the Library", async () => {
  const fixture = makeDesktopFixture({ apiKey: false });
  let app: ElectronApplication | undefined;
  try {
    const launched = await launchDesktop(fixture, {
      STEAM_CAT_DESKTOP_TEST_OFFLINE_REFRESH: "1",
    });
    app = launched.app;
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");

    await expect(page).toHaveURL(/\/onboarding$/);
    await expect(page.getByRole("heading", { name: "Connect your Steam library" })).toBeVisible();
    await expectNoSeriousA11yViolations(page, "Desktop onboarding", { legacyMode: true });

    await page.getByLabel("Steam Web API key").fill("desktop-onboarding-key");
    await page.getByRole("button", { name: "Scan library" }).click();

    await expect(page).toHaveURL(/\/$/);
    const card = page.locator(".game-card").filter({ hasText: "Portal 2" });
    await expect(card).toBeVisible({ timeout: 15_000 });

    const origin = new URL(page.url()).origin;
    const statusResponse = await fetch(`${origin}/api/status`);
    expect(statusResponse.status).toBe(200);
    const config = await apiJson<{
      steamApiKeySet: boolean;
      steamApiKeySource: string;
      dataDir: string;
    }>(`${origin}/api/config`);
    expect(config).toMatchObject({
      steamApiKeySet: true,
      steamApiKeySource: "file",
      dataDir: fixture.dataDir,
    });
    const games = await apiJson<Array<{ name: string }>>(`${origin}/api/games?search=Portal%202`);
    expect(games.map((game) => game.name)).toEqual(["Portal 2"]);

    expect(
      launched.externalRequests.every(
        (url) => new URL(url).hostname === "cdn.akamai.steamstatic.com",
      ),
    ).toBe(true);
  } finally {
    if (app !== undefined) {
      await app.close().catch(() => {});
    }
    fixture.dispose();
  }
});

test("the Electron window preserves axe accessibility and keyboard focus behavior", async () => {
  const fixture = makeDesktopFixture();
  let app: ElectronApplication | undefined;
  try {
    const launched = await launchDesktop(fixture);
    app = launched.app;
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    const origin = new URL(page.url()).origin;
    await scanPortalLibrary(origin);
    await page.reload();

    const portalCard = page.locator(".game-card").filter({ hasText: "Portal 2" });
    await expect(portalCard).toBeVisible();
    await expectNoSeriousA11yViolations(page, "Desktop Library grid", { legacyMode: true });

    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("/");
    const search = page.getByRole("searchbox", { name: "Search game names" });
    await expect(search).toBeFocused();
    await page.keyboard.type("portal");
    await expect(page.locator(".game-card")).toHaveCount(1);
    await expect(portalCard).toBeVisible();

    const gridRadio = page.getByRole("radio", { name: "Grid view" });
    await gridRadio.focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("radio", { name: "Table view" })).toBeChecked();
    await page.locator(".game-table").waitFor({ state: "visible" });
    await page.keyboard.press("ArrowLeft");
    await expect(gridRadio).toBeChecked();

    const cardLink = portalCard.locator("a.card-open");
    await cardLink.focus();
    await page.keyboard.press("Enter");
    const detail = page.locator('[role="dialog"].detail-dialog');
    await expect(detail).toBeVisible();
    await expect(detail.getByRole("heading", { name: "Portal 2" })).toBeVisible();
    await expectNoSeriousA11yViolations(page, "Desktop Game detail dialog", { legacyMode: true });
    expect(
      await page.evaluate(() => {
        const dialog = document.querySelector('[role="dialog"].detail-dialog');
        return dialog?.contains(document.activeElement) ?? false;
      }),
    ).toBe(true);
    await page.keyboard.press("Escape");
    await expect(detail).toHaveCount(0);

    expect(
      launched.externalRequests.every(
        (url) => new URL(url).hostname === "cdn.akamai.steamstatic.com",
      ),
    ).toBe(true);
  } finally {
    if (app !== undefined) {
      await app.close().catch(() => {});
    }
    fixture.dispose();
  }
});
