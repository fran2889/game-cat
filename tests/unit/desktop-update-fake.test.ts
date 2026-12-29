import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FakeUpdateProvider,
  parseFakeUpdateConfig,
  type FakeUpdateConfig,
} from "../../desktop/src/update-fake.ts";
import type { UpdateProviderEvent } from "../../desktop/src/update-controller.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "steam-cat-fake-update-"));
  tempDirs.push(dir);
  return dir;
}

describe("fake update provider test seam", () => {
  it("parses deterministic scenarios and defaults unknown kinds safely", () => {
    const config = parseFakeUpdateConfig({
      kind: "downloaded",
      version: "9.9.9",
      dialogChoice: "restart",
      recorder: "/tmp/example-recorder.jsonl",
    });
    expect(config).toMatchObject({
      kind: "downloaded",
      version: "9.9.9",
      manifestSigned: true,
      manifestSignatureVerified: true,
      artifactSignatureVerified: true,
      platformVerificationAvailable: true,
      dialogChoice: "restart",
      recorder: "/tmp/example-recorder.jsonl",
    });
    expect(parseFakeUpdateConfig({ kind: "unsigned-manifest" })).toMatchObject({
      manifestSigned: false,
      manifestSignatureVerified: false,
    });
    expect(parseFakeUpdateConfig({ kind: "unverified-artifact" })).toMatchObject({
      manifestSigned: true,
      manifestSignatureVerified: true,
      artifactSignatureVerified: false,
    });
    expect(parseFakeUpdateConfig({ kind: "nonsense" })).toBeNull();
    expect(
      parseFakeUpdateConfig({ kind: "offline", feedUrl: "http://updates.example.test" }),
    ).toBeNull();
    expect(parseFakeUpdateConfig({ kind: "offline", signatureVerified: false })).toMatchObject({
      manifestSignatureVerified: false,
    });
  });

  it("records only a generic GET request and emits downloaded evidence", async () => {
    const dir = tempDir();
    const recorder = join(dir, "events.jsonl");
    const config: FakeUpdateConfig = parseFakeUpdateConfig({
      kind: "downloaded",
      version: "2.0.0",
      recorder,
      feedUrl: "https://updates.example.test/steam-cat",
      dialogChoice: "later",
    })!;
    const provider = new FakeUpdateProvider({ config, recorderPath: recorder });
    const events: UpdateProviderEvent[] = [];
    provider.onEvent((event) => events.push(event));

    await provider.checkForUpdates({ automatic: true });
    expect(events).toEqual([
      {
        type: "update-available",
        version: "2.0.0",
        manifestSigned: true,
        manifestSignatureVerified: true,
        platformVerificationAvailable: true,
      },
    ]);
    await provider.downloadUpdate();
    expect(events[1]).toEqual({
      type: "update-downloaded",
      version: "2.0.0",
      manifestSigned: true,
      manifestSignatureVerified: true,
      platformVerificationAvailable: true,
      artifactSignatureVerified: true,
    });
    provider.quitAndInstall();

    const records = readFileSync(recorder, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(records[0]).toMatchObject({
      type: "check",
      automatic: true,
      request: {
        method: "GET",
        url: "https://updates.example.test/steam-cat",
        headers: { accept: "*/*" },
        body: null,
      },
    });
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "download", version: "2.0.0" }),
        expect.objectContaining({ type: "quit-and-install", version: "2.0.0" }),
      ]),
    );
    const serialized = JSON.stringify(records);
    for (const forbidden of [
      "desktop-e2e-key",
      "account-under-test",
      "steamApiKey",
      "smartCollection",
      "library",
    ]) {
      expect(serialized.toLowerCase()).not.toContain(forbidden.toLowerCase());
    }
  });

  it("emits a safe offline error without downloading", async () => {
    const config = parseFakeUpdateConfig({ kind: "offline" })!;
    const provider = new FakeUpdateProvider({ config });
    const events: UpdateProviderEvent[] = [];
    provider.onEvent((event) => events.push(event));
    await provider.checkForUpdates({ automatic: true });
    expect(events).toEqual([expect.objectContaining({ type: "error", code: "ENOTFOUND" })]);
  });

  it("supports simulated install failure without invoking the host quit callback", () => {
    const config = parseFakeUpdateConfig({ kind: "downloaded", installFails: true })!;
    expect(config.installFails).toBe(true);
    let quitCalls = 0;
    const provider = new FakeUpdateProvider({
      config,
      onQuitAndInstall: () => {
        quitCalls += 1;
      },
    });
    const events: UpdateProviderEvent[] = [];
    provider.onEvent((event) => events.push(event));
    provider.quitAndInstall();
    expect(events).toEqual([
      expect.objectContaining({ type: "error", code: "ERR_UPDATER_INSTALL_FAILED" }),
    ]);
    expect(quitCalls).toBe(0);
  });
});
