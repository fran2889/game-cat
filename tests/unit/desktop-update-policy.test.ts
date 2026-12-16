import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  evaluateUpdateDownload,
  evaluateUpdateDownloaded,
  hasWindowsPublisherName,
  parseEmbeddedUpdatePolicy,
  resolveUpdateMode,
  sanitizeUpdateErrorMessage,
  validateUpdateFeedUrl,
} from "../../desktop/src/update-policy.ts";
import {
  DEFAULT_UPDATE_PREFERENCES,
  loadUpdatePreferences,
  preferencesFilePath,
  saveUpdatePreferences,
} from "../../desktop/src/update-preferences.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "game-cat-update-prefs-"));
  tempDirs.push(dir);
  return dir;
}

describe("desktop update mode detection", () => {
  const installed = {
    isPackaged: true,
    appPath: "/opt/game-cat/resources/app.asar",
    resourcesPath: "/opt/game-cat/resources",
    execPath: "/opt/game-cat/game-cat",
    disableForTests: false,
    fakeProviderRequested: false,
  };

  it("enables real checks only for installed packaged builds", () => {
    expect(resolveUpdateMode(installed)).toMatchObject({ mode: "real" });
  });

  it("disables development builds and the desktop stage", () => {
    expect(
      resolveUpdateMode({ ...installed, isPackaged: false, appPath: "/opt/game-cat/app" }),
    ).toMatchObject({ mode: "disabled", reason: "development-build" });
    expect(
      resolveUpdateMode({
        ...installed,
        appPath: "/repo/desktop/build/app",
        resourcesPath: "/repo/desktop/build/app",
        execPath: "/repo/desktop/node_modules/electron/dist/electron",
      }),
    ).toMatchObject({ mode: "disabled" });
  });

  it.each([
    "/repo/desktop/build/artifacts/linux-unpacked/game-cat",
    "/repo/desktop/build/artifacts/mac-arm64/game-cat.app/Contents/MacOS/game-cat",
    "/repo/desktop/build/artifacts/win-unpacked/game-cat.exe",
  ])("disables unpacked packaging output %s even when Electron reports packaged", (execPath) => {
    expect(
      resolveUpdateMode({
        ...installed,
        appPath: execPath.replace(/[^/]+$/, "resources/app.asar"),
        resourcesPath: execPath.replace(/[^/]+$/, "resources"),
        execPath,
      }),
    ).toMatchObject({ mode: "disabled", reason: "unpacked-build" });
  });

  it("honors the explicit test disable seam before anything else", () => {
    expect(
      resolveUpdateMode({
        ...installed,
        disableForTests: true,
        fakeProviderRequested: true,
      }),
    ).toMatchObject({ mode: "disabled", reason: "test-disable" });
  });

  it("allows the explicit fake provider test seam in unpacked builds", () => {
    expect(
      resolveUpdateMode({
        ...installed,
        isPackaged: false,
        fakeProviderRequested: true,
      }),
    ).toMatchObject({ mode: "fake" });
  });
});

describe("desktop update feed URL validation", () => {
  it("accepts HTTPS generic feed base URLs and normalizes trailing slashes", () => {
    expect(validateUpdateFeedUrl("https://updates.example.test/game-cat/")).toEqual({
      ok: true,
      url: "https://updates.example.test/game-cat",
    });
    expect(validateUpdateFeedUrl("https://updates.example.test/game-cat")).toEqual({
      ok: true,
      url: "https://updates.example.test/game-cat",
    });
  });

  it.each([
    ["plain HTTP", "http://updates.example.test/game-cat", /https/i],
    ["loopback HTTP", "http://127.0.0.1:8080/game-cat", /https/i],
    ["file scheme", "file:///tmp/feed", /https/i],
    ["invalid URL", "not a url", /valid/i],
    ["credentials", "https://user:pass@updates.example.test/game-cat", /credentials/i],
  ])("rejects %s", (_label, raw, message) => {
    const result = validateUpdateFeedUrl(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toMatch(message);
    }
  });
});

describe("desktop update signature policy", () => {
  const verified = {
    manifestSigned: true,
    manifestSignatureVerified: true,
    platformVerificationAvailable: true,
  };

  it("allows a signed, verified manifest when platform verification is available", () => {
    expect(evaluateUpdateDownload(verified)).toEqual({ allowed: true });
    expect(evaluateUpdateDownloaded({ ...verified, artifactSignatureVerified: true })).toEqual({
      allowed: true,
    });
  });

  it.each([
    [
      "unsigned manifest",
      { ...verified, manifestSigned: false },
      "ERR_UPDATER_MANIFEST_NOT_SIGNED",
    ],
    [
      "unverified manifest signature",
      { ...verified, manifestSignatureVerified: false },
      "ERR_UPDATER_MANIFEST_SIGNATURE_INVALID",
    ],
    [
      "unavailable platform verification",
      { ...verified, platformVerificationAvailable: false },
      "ERR_UPDATER_PLATFORM_VERIFICATION_UNAVAILABLE",
    ],
  ])("refuses %s before download", (_label, input, code) => {
    expect(evaluateUpdateDownload(input)).toMatchObject({ allowed: false, code });
  });

  it("refuses a downloaded artifact whose signature is unverified", () => {
    expect(
      evaluateUpdateDownloaded({ ...verified, artifactSignatureVerified: false }),
    ).toMatchObject({ allowed: false, code: "ERR_UPDATER_ARTIFACT_SIGNATURE_UNVERIFIED" });
  });

  it("sanitizes update errors to safe single-line metadata", () => {
    const error = new Error("first line\nsecond line with details");
    (error as Error & { code: string }).code = "ENOTFOUND";
    expect(sanitizeUpdateErrorMessage(error)).toEqual({
      code: "ENOTFOUND",
      message: "first line",
    });
    expect(sanitizeUpdateErrorMessage("not an error object")).toEqual({
      message: "not an error object",
    });
    expect(sanitizeUpdateErrorMessage(new Error("\u0000".repeat(5)))).toEqual({
      message: "update error",
    });
  });
});

describe("embedded update policy parsing", () => {
  it("parses a valid policy and fails closed on malformed ones", () => {
    expect(
      parseEmbeddedUpdatePolicy({
        schemaVersion: 1,
        updateManifestSigned: true,
        updateManifestPublicKey: "-----BEGIN PUBLIC KEY-----\nkey\n-----END PUBLIC KEY-----",
        platformVerification: "linux-signed-manifest-sha512",
      }),
    ).toMatchObject({
      updateManifestSigned: true,
      platformVerification: "linux-signed-manifest-sha512",
    });
    expect(parseEmbeddedUpdatePolicy({})).toBeNull();
    expect(parseEmbeddedUpdatePolicy({ schemaVersion: 2 })).toBeNull();
    expect(
      parseEmbeddedUpdatePolicy({
        schemaVersion: 1,
        updateManifestSigned: true,
        updateManifestPublicKey: null,
        platformVerification: "made-up",
      }),
    ).toBeNull();
  });

  it("detects a Windows publisher name in app-update.yml", () => {
    expect(hasWindowsPublisherName("provider: generic\npublisherName: CN=Example\n")).toBe(true);
    expect(hasWindowsPublisherName("provider: generic\npublisherName: [CN=Example]\n")).toBe(true);
    expect(hasWindowsPublisherName("provider: generic\npublisherName:\n  - CN=Example\n")).toBe(
      true,
    );
    expect(hasWindowsPublisherName("provider: generic\nurl: https://example.test\n")).toBe(false);
  });
});

describe("desktop update preferences", () => {
  it("defaults to automatic checks enabled and parses persisted preferences safely", () => {
    const dir = tempDir();
    const path = preferencesFilePath(dir);
    expect(path).toBe(join(dir, "preferences.json"));
    expect(loadUpdatePreferences(path)).toEqual({ preferences: DEFAULT_UPDATE_PREFERENCES });

    writeFileSync(path, `${JSON.stringify({ automaticUpdateChecks: false })}\n`);
    expect(loadUpdatePreferences(path)).toEqual({
      preferences: { automaticUpdateChecks: false },
    });

    writeFileSync(path, `${JSON.stringify({ automaticUpdateChecks: "false", ignored: true })}\n`);
    expect(loadUpdatePreferences(path).preferences).toEqual(DEFAULT_UPDATE_PREFERENCES);

    writeFileSync(path, "{not-json");
    const corrupt = loadUpdatePreferences(path);
    expect(corrupt.preferences).toEqual(DEFAULT_UPDATE_PREFERENCES);
    expect(corrupt.warning).toEqual(expect.any(String));
  });

  it("writes preferences only to the Electron profile file with restrictive permissions", () => {
    const dir = tempDir();
    const path = preferencesFilePath(join(dir, "user-data"));
    const dataConfig = join(dir, "data-dir-config.json");
    writeFileSync(dataConfig, '{"steamApiKey":"placeholder"}\n', { mode: 0o600 });
    const before = readFileSync(dataConfig, "utf8");

    saveUpdatePreferences(path, { automaticUpdateChecks: false });
    expect(loadUpdatePreferences(path).preferences).toEqual({ automaticUpdateChecks: false });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(dataConfig, "utf8")).toBe(before);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ automaticUpdateChecks: false });
  });
});
