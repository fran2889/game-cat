import { describe, expect, it } from "vitest";
import { defaultDataDir } from "../../src/server/config/paths.ts";
import { desktopUserDataPath } from "../../desktop/src/profile.ts";

describe("desktop wrapper profile path", () => {
  const cases: Array<{
    label: string;
    platform: NodeJS.Platform;
    homedir: string;
    env: NodeJS.ProcessEnv;
    appData: string;
    expectedProfile: string;
    expectedV1: string;
  }> = [
    {
      label: "Linux",
      platform: "linux",
      homedir: "/home/tester",
      env: { XDG_DATA_HOME: "/home/tester/data", XDG_CONFIG_HOME: "/home/tester/config" },
      appData: "/home/tester/config",
      expectedProfile: "/home/tester/config/steam-cat-desktop",
      expectedV1: "/home/tester/data/steam-cat",
    },
    {
      label: "macOS",
      platform: "darwin",
      homedir: "/Users/tester",
      env: {},
      appData: "/Users/tester/Library/Application Support",
      expectedProfile: "/Users/tester/Library/Application Support/steam-cat-desktop",
      expectedV1: "/Users/tester/Library/Application Support/steam-cat",
    },
    {
      label: "Windows",
      platform: "win32",
      homedir: "C:\\Users\\tester",
      env: {
        APPDATA: "C:\\Users\\tester\\AppData\\Roaming",
        LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local",
      },
      appData: "C:\\Users\\tester\\AppData\\Roaming",
      expectedProfile: "C:\\Users\\tester\\AppData\\Roaming\\steam-cat-desktop",
      expectedV1: "C:\\Users\\tester\\AppData\\Local\\steam-cat",
    },
  ];

  it.each(cases)(
    "keeps $label wrapper userData separate from the v1 default data directory",
    ({ platform, homedir, env, appData, expectedProfile, expectedV1 }) => {
      const profile = desktopUserDataPath(appData);
      const v1 = defaultDataDir(platform, env, homedir);
      expect(profile).toBe(expectedProfile);
      expect(v1).toBe(expectedV1);
      expect(profile).not.toBe(v1);
    },
  );

  it("uses the canonical v1 Windows default fallback without LOCALAPPDATA", () => {
    expect(defaultDataDir("win32", {}, "C:\\Users\\tester")).toBe(
      "C:\\Users\\tester\\AppData\\Local\\steam-cat",
    );
  });
});
