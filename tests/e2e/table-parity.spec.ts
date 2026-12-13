import { expect, test } from "@playwright/test";
import { blockExternalRequests, selectTableLayout, startTestApp, type TestApp } from "./fixture.ts";

/**
 * Table density parity (#76, T5c): the Library table sits in a bordered Paper
 * with the prototype's `verticalSpacing="sm"` / `horizontalSpacing="md"`,
 * `highlightOnHover`, `xs` selection checkboxes, and uppercase dimmed column
 * headers whose source text stays in title case.
 */

let app: TestApp;

test.beforeAll(async () => {
  app = await startTestApp({ games: 130 });
  app.seedDetail(620);
});

test.afterAll(async () => {
  await app?.close();
});

test.beforeEach(async ({ context }) => {
  await blockExternalRequests(context);
});

test("the table sits in a bordered Paper with the prototype's density", async ({ page }) => {
  await page.goto(app.url);
  await selectTableLayout(page);
  const table = page.locator(".game-table");
  await expect(table).toBeVisible();

  const card = page.locator(".table-card");
  await expect(card).toHaveClass(/mantine-Paper-root/);
  await expect(card.locator(".game-table")).toHaveCount(1);

  const metrics = await page.evaluate(() => {
    // Resolve each theme token to the value the browser would compute, rather
    // than repeating the palette in the test.
    const resolve = (property: string, value: string): string => {
      const probe = document.createElement("div");
      probe.style.setProperty(property, value);
      document.body.append(probe);
      const computed = getComputedStyle(probe).getPropertyValue(property);
      probe.remove();
      return computed;
    };

    const shell = document.querySelector(".table-card") as Element;
    const cell = document.querySelector(".game-table tbody td") as Element;
    const row = document.querySelector(".game-table tbody tr") as Element;

    return {
      radius: getComputedStyle(shell).borderRadius,
      radiusToken: "var(--mantine-radius-md)",
      border: getComputedStyle(shell).borderTopWidth,
      padding: getComputedStyle(cell).padding,
      expectedPadding: resolve("padding", "var(--mantine-spacing-sm) var(--mantine-spacing-md)"),
      resolvedRadius: resolve("border-radius", "var(--mantine-radius-md)"),
      hover: row.getAttribute("data-hover"),
    };
  });

  expect(metrics.border).toBe("1px");
  expect(metrics.padding).toBe(metrics.expectedPadding);
  // The Paper's radius is the theme's `md` token, not a local number.
  expect(metrics.radius).toBe(metrics.resolvedRadius);
  // `highlightOnHover` marks the rows so Mantine's hover rule can reach them.
  expect(metrics.hover).not.toBeNull();
});

test("selection checkboxes are the prototype's xs size", async ({ page }) => {
  await page.goto(app.url);
  await selectTableLayout(page);

  const sizes = await page.evaluate(() => {
    const boxes = document.querySelectorAll<HTMLInputElement>(".game-table input[type=checkbox]");
    return Array.from(boxes)
      .slice(0, 3)
      .map((box) => {
        const style = getComputedStyle(box);
        return { width: style.width, height: style.height };
      });
  });
  expect(sizes.length).toBe(3);
  for (const size of sizes) {
    expect(size).toEqual({ width: "16px", height: "16px" });
  }
});

test("table cells use the mockup's initials, review score, relative dates, and tag names", async ({
  page,
}) => {
  await page.goto(app.url);
  await selectTableLayout(page);
  await page.getByRole("searchbox", { name: "Search game names" }).fill("portal");

  const row = page.locator(".game-table tbody tr", { hasText: "Portal 2" });
  const thumb = row.locator(".table-thumb");
  await expect(thumb).toHaveText("P2");
  const thumbMetrics = await thumb.evaluate((element) => {
    const style = getComputedStyle(element);
    return { width: style.width, height: style.height, fontSize: style.fontSize };
  });
  expect(thumbMetrics).toEqual({ width: "30px", height: "40px", fontSize: "9px" });

  // The Review cell shows only the score; the full summary stays in the title
  // and in visually hidden cell text, the same pattern as the grid card.
  const review = row.locator("td").nth(6);
  await expect(review.locator(".review-score")).toHaveText("98%");
  await expect(review.locator(".review-score")).toHaveAttribute(
    "title",
    "98% · Overwhelmingly Positive · 1,000 reviews",
  );
  await expect(review).toHaveAccessibleName("98% · Overwhelmingly Positive · 1,000 reviews");

  // Last played is relative; a missing timestamp keeps the spec's `—`
  // (pinned in tests/e2e/library-browser.spec.ts).
  await expect(row.locator("td").nth(4)).toHaveText(/(days|mo|yr) ago|Today|Yesterday/);

  // Tags are names only; the metadata status no longer trails them.
  const tags = row.locator("td").nth(8);
  await expect(tags).toContainText("Puzzle");
  await expect(tags).not.toContainText(/\bok\b/);
});

test("column headers render uppercase and dimmed while their source text stays title case", async ({
  page,
}) => {
  await page.goto(app.url);
  await selectTableLayout(page);

  const headers = page.locator(".game-table thead th");
  await expect(headers).toHaveCount(9);
  // The source text is title case; CSS owns the prototype's casing, exactly as
  // the sidebar section headings do.
  await expect(page.getByRole("columnheader", { name: "Installed" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: /Playtime/ })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: /HLTB main/ })).toBeVisible();

  const styles = await headers.evaluateAll((cells) => {
    const resolve = (property: string, value: string): string => {
      const probe = document.createElement("div");
      probe.style.setProperty(property, value);
      document.body.append(probe);
      const computed = getComputedStyle(probe).getPropertyValue(property);
      probe.remove();
      return computed;
    };
    const expected = {
      size: resolve("font-size", "var(--mantine-font-size-xs)"),
      weight: resolve("font-weight", String(600)),
      color: resolve("color", "var(--mantine-color-dimmed)"),
    };
    return cells.slice(1).map((cell) => {
      const label = cell.querySelector(".th-label") ?? cell;
      const style = getComputedStyle(label as Element);
      return {
        transform: style.textTransform,
        size: style.fontSize,
        weight: Number(style.fontWeight),
        color: style.color,
        expected,
      };
    });
  });
  for (const style of styles) {
    expect(style.transform).toBe("uppercase");
    expect(style.size).toBe(style.expected.size);
    expect(style.weight).toBeGreaterThanOrEqual(Number(style.expected.weight));
    expect(style.color).toBe(style.expected.color);
  }
});
