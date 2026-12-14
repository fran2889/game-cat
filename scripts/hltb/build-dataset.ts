/**
 * Build the bundled HLTB snapshot.
 *
 * Source: `archive/hltb_dataset.csv` (the 2026-03-27 crawl used by the v2
 * research). Output: a compact TSV containing only the factual estimate data
 * needed for matching — normalized title key, release year, HLTB ID, kind, and
 * three integer-minute estimates. Names, descriptions, genres, platforms, and
 * poll counts are discarded.
 *
 * Usage: npm run data:hltb
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { hoursToMinutes, hltbMatchKey, isSteamPlatformList } from "../../src/shared/hltb.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const DEFAULT_SOURCE = resolve(REPO_ROOT, "archive/hltb_dataset.csv");
const DEFAULT_OUT = resolve(REPO_ROOT, "resources/hltb-dataset.tsv");
const META_OUT = resolve(REPO_ROOT, "resources/hltb-dataset.meta.json");
const TRANSFORM_VERSION = 2;
const DATASET_VERSION_PREFIX = "2026-03-27";

interface SourceRow {
  id: string;
  name: string;
  type: string;
  platform: string;
  releaseYear: string;
  mainStory: string;
  mainPlusSides: string;
  completionist: string;
  crawledAt: string;
}

interface OutputRow {
  key: string;
  year: number | null;
  hltbId: number;
  kind: string;
  main: number | null;
  extras: number | null;
  completionist: number | null;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function parseHours(value: string | undefined): number | null {
  const trimmed = (value ?? "").trim();
  if (trimmed === "") {
    return null;
  }
  const hours = Number.parseFloat(trimmed);
  return Number.isFinite(hours) ? hoursToMinutes(hours) : null;
}

function parseYear(value: string | undefined): number | null {
  const trimmed = (value ?? "").trim();
  if (!/^\d{4}$/.test(trimmed)) {
    return null;
  }
  const year = Number.parseInt(trimmed, 10);
  return year >= 1950 && year <= 2028 ? year : null;
}

/** Keep a usable triple by dropping a later estimate that contradicts an earlier one. */
function normalizeTriple(
  main: number | null,
  extras: number | null,
  completionist: number | null,
): { main: number | null; extras: number | null; completionist: number | null } {
  let nextMain = main;
  let nextExtras = extras;
  let nextCompletionist = completionist;
  if (nextMain !== null && nextExtras !== null && nextMain > nextExtras) {
    nextExtras = null;
  }
  if (nextExtras !== null && nextCompletionist !== null && nextExtras > nextCompletionist) {
    nextCompletionist = null;
  }
  if (nextMain !== null && nextCompletionist !== null && nextMain > nextCompletionist) {
    nextCompletionist = null;
  }
  return { main: nextMain, extras: nextExtras, completionist: nextCompletionist };
}

function main(): void {
  const sourceArg = process.argv.find((arg) => arg.startsWith("--source="));
  const outArg = process.argv.find((arg) => arg.startsWith("--out="));
  const source = sourceArg === undefined ? DEFAULT_SOURCE : resolve(sourceArg.slice(9));
  const out = outArg === undefined ? DEFAULT_OUT : resolve(outArg.slice(6));
  const metaOut = out === DEFAULT_OUT ? META_OUT : out.replace(/\.tsv$/, ".meta.json");

  if (!existsSync(source)) {
    throw new Error(`source CSV not found: ${source}`);
  }

  const text = readFileSync(source, "utf8").replace(/^\uFEFF/, "");
  const [header, ...data] = parseCsv(text);
  if (header === undefined) {
    throw new Error("source CSV is empty");
  }
  const index = new Map(header.map((name, position) => [name.trim().toLowerCase(), position]));
  const required = [
    "id",
    "name",
    "type",
    "platform",
    "release_year",
    "main_story",
    "main_plus_sides",
    "completionist",
  ];
  for (const column of required) {
    if (!index.has(column)) {
      throw new Error(`source CSV is missing the ${column} column`);
    }
  }

  const rows = new Map<number, OutputRow>();
  let skippedNoKey = 0;
  let skippedNoPlatform = 0;
  let skippedNoTime = 0;
  let skippedDuplicate = 0;
  let crawl: string | null = null;

  for (const cells of data) {
    if (cells.length < header.length) {
      continue;
    }
    const sourceRow: SourceRow = {
      id: cells[index.get("id")!] ?? "",
      name: cells[index.get("name")!] ?? "",
      type: cells[index.get("type")!] ?? "",
      platform: cells[index.get("platform")!] ?? "",
      releaseYear: cells[index.get("release_year")!] ?? "",
      mainStory: cells[index.get("main_story")!] ?? "",
      mainPlusSides: cells[index.get("main_plus_sides")!] ?? "",
      completionist: cells[index.get("completionist")!] ?? "",
      crawledAt: cells[index.get("crawled_at")!] ?? "",
    };
    if (crawl === null && sourceRow.crawledAt !== "") {
      crawl = sourceRow.crawledAt;
    }

    const key = hltbMatchKey(sourceRow.name);
    if (key === "") {
      skippedNoKey += 1;
      continue;
    }
    const hltbId = Number.parseInt(sourceRow.id, 10);
    if (!Number.isSafeInteger(hltbId) || hltbId <= 0) {
      continue;
    }
    const triple = normalizeTriple(
      parseHours(sourceRow.mainStory),
      parseHours(sourceRow.mainPlusSides),
      parseHours(sourceRow.completionist),
    );
    if (triple.main === null && triple.extras === null && triple.completionist === null) {
      skippedNoTime += 1;
      continue;
    }
    // Steam means PC/Mac/Linux. Drop console-, mobile-, and browser-only rows at build time.
    if (!isSteamPlatformList(sourceRow.platform)) {
      skippedNoPlatform += 1;
      continue;
    }
    if (rows.has(hltbId)) {
      skippedDuplicate += 1;
      continue;
    }
    rows.set(hltbId, {
      key,
      year: parseYear(sourceRow.releaseYear),
      hltbId,
      kind: sourceRow.type.trim() === "" ? "game" : sourceRow.type.trim(),
      main: triple.main,
      extras: triple.extras,
      completionist: triple.completionist,
    });
  }

  const sorted = [...rows.values()].sort((left, right) => {
    if (left.key !== right.key) {
      return left.key < right.key ? -1 : 1;
    }
    if (left.year !== right.year) {
      if (left.year === null) return 1;
      if (right.year === null) return -1;
      return left.year - right.year;
    }
    return left.hltbId - right.hltbId;
  });

  const lines = [
    "match_key\trelease_year\thltb_id\tkind\tmain_story_minutes\tmain_extras_minutes\tcompletionist_minutes",
    ...sorted.map((row) =>
      [
        row.key,
        row.year ?? "",
        row.hltbId,
        row.kind,
        row.main ?? "",
        row.extras ?? "",
        row.completionist ?? "",
      ].join("\t"),
    ),
  ];
  const content = `${lines.join("\n")}\n`;
  const hash = createHash("sha256").update(content).digest("hex");

  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, content, "utf8");

  const meta = {
    version: `${DATASET_VERSION_PREFIX}-v${TRANSFORM_VERSION}`,
    source: source.replace(`${REPO_ROOT}/`, ""),
    sourceCrawl: crawl,
    transformVersion: TRANSFORM_VERSION,
    rows: sorted.length,
    bytes: Buffer.byteLength(content),
    sha256: hash,
    notes:
      "Factual HLTB estimate data only: normalized title key, release year, HLTB ID, kind, and three integer-minute estimates. Rows whose platform list has no exact PC, Mac, Linux, or PC VR entry are dropped. Names, descriptions, genres, platform text, poll counts, and source URLs are omitted.",
  };
  writeFileSync(metaOut, `${JSON.stringify(meta, null, 2)}\n`, "utf8");

  console.log(
    `hltb dataset: ${sorted.length} rows, ${(meta.bytes / 1_000_000).toFixed(2)} MB -> ${out}`,
  );
  console.log(
    `  skipped: ${skippedNoKey} no key, ${skippedNoPlatform} no Steam platform, ` +
      `${skippedNoTime} no time, ${skippedDuplicate} dup`,
  );
  console.log(`  meta: ${metaOut} (${meta.version}, ${hash.slice(0, 12)})`);
}

main();
