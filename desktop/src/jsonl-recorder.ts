import { appendFileSync } from "node:fs";

/**
 * Best-effort JSONL test recorder used by desktop update seams. Recorder
 * failures must never affect the application lifecycle.
 */
export function createJsonlRecorder(
  filePath: string | undefined,
): (event: Record<string, unknown>) => void {
  if (filePath === undefined) {
    return () => {};
  }
  return (event) => {
    try {
      appendFileSync(filePath, `${JSON.stringify(event)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
    } catch {
      // Test recording must never affect the app lifecycle.
    }
  };
}
