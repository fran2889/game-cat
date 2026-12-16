import { describe, expect, it } from "vitest";
import {
  desktopUserDataPath,
  electronAppDataPath,
  v1DefaultDataDir,
  type DefaultDataDirInput,
} from "../../desktop/src/profile.ts";

describe("desktop wrapper profile path", () => {
  const cases: Array<{
    label: string;
    input: DefaultDataDirInput;
    expectedProfile: string;
    expectedV1: string;
  }> = [
    {
      label: "Linux",
      input: {
        platform: "linux",
        homedir: "/home/tester",
        env: { XDG_DATA_HOME: "/home/tester/data", XDG_CONFIG_HOME: "/home/tester/config" },
      },
      expectedProfile: "/home/tester/config/game-cat-desktop",
      expectedV1: "/home/tester/data/game-cat",
    },
    {
      label: "macOS",
      input: { platform: "darwin", homedir: "/Users/tester", env: {} },
      expectedProfile: "/Users/tester/Library/Application Support/game-cat-desktop",
      expectedV1: "/Users/tester/Library/Application Support/game-cat",
    },
    {
      label: "Windows",
      input: {
        platform: "win32",
        homedir: "C:\\Users\\tester",
        env: {
          APPDATA: "C:\\Users\\tester\\AppData\\Roaming",
          LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local",
        },
      },
      expectedProfile: "C:\\Users\\tester\\AppData\\Roaming\\game-cat-desktop",
      expectedV1: "C:\\Users\\tester\\AppData\\Local\\game-cat",
    },
  ];

  it.each(cases)(
    "keeps $label wrapper userData separate from the v1 default data directory",
    ({ input, expectedProfile, expectedV1 }) => {
      const appData = electronAppDataPath(input);
      const profile = desktopUserDataPath(appData);
      const v1 = v1DefaultDataDir(input);
      expect(profile).toBe(expectedProfile);
      expect(v1).toBe(expectedV1);
      expect(profile).not.toBe(v1);
    },
  );
});
