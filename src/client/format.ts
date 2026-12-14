import type { OwnershipStatus, ReviewTone } from "../shared/types.ts";

const COVER_BASE = "https://cdn.akamai.steamstatic.com/steam/apps";

/** `header` is the landscape 460×215 art; `library` is the portrait capsule. */
export type CoverArt = "header" | "library";

export function coverUrl(appId: number, art: CoverArt = "header"): string {
  const file = art === "library" ? "library_600x900.jpg" : "header.jpg";
  return `${COVER_BASE}/${appId}/${file}`;
}

export function initialsFor(name: string): string {
  const words = name
    .split(/[\s:–—-]+/)
    .map((word) => word.trim())
    .filter((word) => word !== "");
  if (words.length === 0) {
    return "?";
  }
  return words
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? "")
    .join("");
}

export function hashHue(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) % 360;
  }
  return hash;
}

export function formatPlaytime(minutes: number): string {
  if (minutes <= 0) {
    return "Not played";
  }
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder === 0 ? `${hours} h` : `${hours} h ${remainder} m`;
}

/** HLTB estimates are always positive; a missing value is an em dash. */
export function formatHltbTime(minutes: number | null): string {
  return minutes === null ? "—" : formatPlaytime(minutes);
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null || bytes < 0) {
    return "—";
  }
  if (bytes < 1_000) {
    return `${bytes} B`;
  }
  const units = ["KB", "MB", "GB", "TB"] as const;
  let value = bytes / 1_000;
  let unit = 0;
  while (value >= 1_000 && unit < units.length - 1) {
    value /= 1_000;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

const DATE_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

export function formatDate(iso: string | null): string {
  if (iso === null) {
    return "—";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  return DATE_FORMAT.format(date);
}

const DATE_TIME_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});

export function formatTimestamp(iso: string | null): string {
  if (iso === null) {
    return "—";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  return `${DATE_TIME_FORMAT.format(date)} UTC`;
}

/**
 * The prototype's coarse "last played" copy for the table and the detail
 * panel. Missing timestamps keep the specification's em dash rather than the
 * prototype's "Never" (§7.3, §7.6).
 */
export function formatLastPlayed(iso: string | null, now: number = Date.now()): string {
  if (iso === null) {
    return "—";
  }
  const value = new Date(iso).getTime();
  if (Number.isNaN(value)) {
    return "—";
  }
  const days = Math.floor((now - value) / 86_400_000);
  if (days <= 0) {
    return "Today";
  }
  if (days === 1) {
    return "Yesterday";
  }
  if (days < 30) {
    return `${days} days ago`;
  }
  if (days < 365) {
    return `${Math.floor(days / 30)} mo ago`;
  }
  return `${Math.floor(days / 365)} yr ago`;
}

export function formatCount(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

/**
 * Relative time for status surfaces (§7.7). It is intentionally coarse: the
 * card answers "how fresh is this?", not "exactly when?".
 */
export function formatRelativeTime(iso: string | null, now: number = Date.now()): string {
  if (iso === null) {
    return "no data yet";
  }
  const value = new Date(iso).getTime();
  if (Number.isNaN(value)) {
    return "no data yet";
  }
  const seconds = Math.max(0, Math.floor((now - value) / 1_000));
  if (seconds < 60) {
    return "just now";
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours} h ago`;
  }
  const days = Math.floor(hours / 24);
  return `${days} d ago`;
}

export function ownershipLabel(status: OwnershipStatus): string {
  switch (status) {
    case "local_only":
      return "Local only";
    case "unknown":
      return "Unknown ownership";
    default:
      return "Owned";
  }
}

/** The detail grid's secondary line: where the Ownership evidence came from. */
export function ownershipHint(status: OwnershipStatus): string {
  switch (status) {
    case "local_only":
      return "Local evidence only";
    case "unknown":
      return "Not confirmed";
    default:
      return "Web API roster";
  }
}

/** The score shown in the detail and table Review cells; `—` when unavailable. */
export function reviewScoreLabel(score: number | null): string {
  return reviewPillLabel(score) ?? "—";
}

export function reviewTone(score: number | null): ReviewTone {
  if (score === null) {
    return "none";
  }
  if (score >= 90) {
    return "great";
  }
  if (score >= 70) {
    return "good";
  }
  if (score >= 40) {
    return "mixed";
  }
  return "bad";
}

/** Mantine colour name for a Review tone; keeps the tone visible without CSS. */
export function reviewColor(tone: ReviewTone): string {
  switch (tone) {
    case "great":
      return "green";
    case "good":
      return "teal";
    case "mixed":
      return "yellow";
    case "bad":
      return "red";
    default:
      return "gray";
  }
}

export function reviewPillLabel(score: number | null): string | null {
  return score === null ? null : `${score}%`;
}

/** Card badge tooltip: the tier and count for a Game with a review score. */
export function reviewCardLabel(tier: string | null, count: number): string {
  return `${tier ?? "—"} · ${formatCount(count)} reviews`;
}

/**
 * The Review empty state shared by the detail value and the summary line:
 * the empty copy, or `null` when there is a score to show.
 */
export function reviewAvailabilityLabel(score: number | null, count: number | null): string | null {
  if (count === 0) {
    return "No user reviews";
  }
  return score === null ? "Reviews unavailable" : null;
}

/** Detail and table line: score, tier, and count, or the empty-state copy. */
export function reviewSummaryLabel(
  score: number | null,
  tier: string | null,
  count: number | null,
): string {
  return (
    reviewAvailabilityLabel(score, count) ??
    `${score}% · ${tier ?? "—"} · ${formatCount(count ?? 0)} reviews`
  );
}

export function platformLabels(
  platforms: {
    windows?: boolean;
    mac?: boolean;
    linux?: boolean;
  } | null,
): string[] {
  if (platforms === null) {
    return [];
  }
  const labels: string[] = [];
  if (platforms.windows === true) {
    labels.push("Windows");
  }
  if (platforms.mac === true) {
    labels.push("macOS");
  }
  if (platforms.linux === true) {
    labels.push("Linux");
  }
  return labels;
}

export function dash(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  return String(value);
}
