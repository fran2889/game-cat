import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createJsonlRecorder } from "../../desktop/src/jsonl-recorder.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "steam-cat-jsonl-recorder-"));
  tempDirs.push(dir);
  return dir;
}

describe("desktop JSONL test recorder", () => {
  it("appends one JSON object per line with restrictive permissions", () => {
    const path = join(tempDir(), "events.jsonl");
    const record = createJsonlRecorder(path);
    record({ type: "check", automatic: true });
    record({ type: "log", event: { event: "update-error", message: "offline" } });

    expect(
      readFileSync(path, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    ).toEqual([
      { type: "check", automatic: true },
      { type: "log", event: { event: "update-error", message: "offline" } },
    ]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("is a no-op without a path and swallows write failures", () => {
    expect(() => createJsonlRecorder(undefined)({ type: "ignored" })).not.toThrow();
    const unwritable = join(tempDir(), "missing-dir", "events.jsonl");
    expect(() => createJsonlRecorder(unwritable)({ type: "ignored" })).not.toThrow();
  });
});
