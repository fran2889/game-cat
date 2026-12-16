import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertLinuxDesktopSmokeHost,
  resolveNodeGypInvocation,
  resolveNpmInvocation,
} from "../../scripts/desktop-commands.mjs";

describe("desktop build command resolution", () => {
  it("prefers npm's JavaScript entrypoint via Node on every platform", () => {
    expect(
      resolveNpmInvocation(["ci"], {
        platform: "win32",
        execPath: "C:\\Program Files\\nodejs\\node.exe",
        env: { npm_execpath: "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js" },
        existsSync: () => true,
      }),
    ).toEqual({
      command: "C:\\Program Files\\nodejs\\node.exe",
      args: ["C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js", "ci"],
    });
  });

  it("finds the npm CLI beside node.exe when invoked directly", () => {
    const localCli = join("/opt/node", "node_modules", "npm", "bin", "npm-cli.js");
    expect(
      resolveNpmInvocation(["ci", "--prefix", "a b"], {
        platform: "win32",
        execPath: "/opt/node/node.exe",
        env: {},
        existsSync: (path: string) => path === localCli,
      }),
    ).toEqual({
      command: "/opt/node/node.exe",
      args: [localCli, "ci", "--prefix", "a b"],
    });
  });

  it("falls back to cmd.exe instead of spawning npm.cmd directly on Windows", () => {
    expect(
      resolveNpmInvocation(["ci", "--prefix", "C:\\path with spaces"], {
        platform: "win32",
        execPath: "C:\\node\\node.exe",
        env: { ComSpec: "C:\\Windows\\System32\\cmd.exe" },
        existsSync: () => false,
      }),
    ).toEqual({
      command: "C:\\Windows\\System32\\cmd.exe",
      args: ["/d", "/s", "/c", '"npm "ci" "--prefix" "C:\\path with spaces""'],
      windowsVerbatimArguments: true,
    });
  });

  it("guards the Linux-only packaged-app smoke runner", () => {
    expect(() => assertLinuxDesktopSmokeHost("linux")).not.toThrow();
    expect(() => assertLinuxDesktopSmokeHost("darwin")).toThrow(/Linux/);
    expect(() => assertLinuxDesktopSmokeHost("win32")).toThrow(/Linux/);
  });

  it("invokes node-gyp through its JavaScript entrypoint with the running Node", () => {
    expect(
      resolveNodeGypInvocation("/repo/desktop", ["rebuild"], {
        execPath: "C:\\Program Files\\nodejs\\node.exe",
      }),
    ).toEqual({
      command: "C:\\Program Files\\nodejs\\node.exe",
      args: [join("/repo/desktop", "node_modules", "node-gyp", "bin", "node-gyp.js"), "rebuild"],
    });
  });
});
