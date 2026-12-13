import { formatCount } from "./format.ts";
import type { PageHeading } from "./page-heading.tsx";
import { NEW_COLLECTION_NAME } from "./smart-handoff.ts";

export interface EditorHeadingInput {
  name: string;
  ruleCount: number;
  /** `validateRules` found a problem; the editor makes no preview request. */
  invalid: boolean;
  /** The preview request failed. */
  failed: boolean;
  /** The preview's total, or `null` before the first preview arrives. */
  matchCount: number | null;
}

/**
 * The editor's contribution to the shell breadcrumb (#90).
 *
 * Invalid rules and a failed preview have no trustworthy match count, so the
 * crumb says so rather than keeping the last successful number. Kept out of the
 * component so every state is unit-testable.
 */
export function editorHeading({
  name,
  ruleCount,
  invalid,
  failed,
  matchCount,
}: EditorHeadingInput): PageHeading {
  const unavailable = invalid || failed;
  const matches = unavailable ? null : matchCount;
  const matchesLabel = unavailable ? "—" : matchCount === null ? "…" : formatCount(matchCount);
  return {
    title: name.trim() === "" ? NEW_COLLECTION_NAME : name.trim(),
    subtitle: `${formatCount(ruleCount)} ${ruleCount === 1 ? "rule" : "rules"} · ${matchesLabel} ${
      matches === 1 ? "match" : "matches"
    }`,
  };
}
