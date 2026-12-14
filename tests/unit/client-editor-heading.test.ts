import { describe, expect, it } from "vitest";
import { editorHeading } from "../../src/client/editor-heading.ts";

describe("editor breadcrumb heading", () => {
  it("uses the draft name, or the new-collection fallback when it is blank", () => {
    expect(
      editorHeading({
        name: "  Co-op classics ",
        ruleCount: 0,
        invalid: false,
        failed: false,
        matchCount: 130,
      }).title,
    ).toBe("Co-op classics");
    expect(
      editorHeading({
        name: "   ",
        ruleCount: 0,
        invalid: false,
        failed: false,
        matchCount: 130,
      }).title,
    ).toBe("New Smart Collection");
  });

  it("formats the live rule and match counts with singular forms", () => {
    expect(
      editorHeading({
        name: "Saved",
        ruleCount: 0,
        invalid: false,
        failed: false,
        matchCount: 130,
      }).subtitle,
    ).toBe("0 rules · 130 matches");
    expect(
      editorHeading({
        name: "Saved",
        ruleCount: 1,
        invalid: false,
        failed: false,
        matchCount: 1,
      }).subtitle,
    ).toBe("1 rule · 1 match");
    expect(
      editorHeading({
        name: "Saved",
        ruleCount: 2,
        invalid: false,
        failed: false,
        matchCount: 0,
      }).subtitle,
    ).toBe("2 rules · 0 matches");
  });

  it("shows a pending preview as an ellipsis", () => {
    expect(
      editorHeading({
        name: "Saved",
        ruleCount: 0,
        invalid: false,
        failed: false,
        matchCount: null,
      }).subtitle,
    ).toBe("0 rules · … matches");
  });

  it("drops the count when the rules are invalid or the preview failed", () => {
    expect(
      editorHeading({
        name: "Saved",
        ruleCount: 1,
        invalid: true,
        failed: false,
        matchCount: 130,
      }).subtitle,
    ).toBe("1 rule · — matches");
    expect(
      editorHeading({
        name: "Saved",
        ruleCount: 1,
        invalid: false,
        failed: true,
        matchCount: 130,
      }).subtitle,
    ).toBe("1 rule · — matches");
    expect(
      editorHeading({
        name: "Saved",
        ruleCount: 1,
        invalid: true,
        failed: true,
        matchCount: null,
      }).subtitle,
    ).toBe("1 rule · — matches");
  });
});
