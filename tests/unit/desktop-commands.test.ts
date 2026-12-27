import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertLinuxDesktopSmokeHost,
  resolveNodeGypInvocation,
  resolveNpmInvocation,
} from "../../scripts/desktop-commands.ts";

describe("desktop build command resolution", () => {
  it("resolves npm's JavaScript entrypoint beside the Node executable on POSIX", () => {
    const npmCli = "/opt/node/lib/node_modules/npm/bin/npm-cli.js";
    expect(
      resolveNpmInvocation(["ci"], {
        platform: "linux",
        execPath: "/opt/node/bin/node",
        existsSync: (path: string) => path === npmCli,
      }),
    ).toEqual({
      command: "/opt/node/bin/node",
      args: [npmCli, "ci"],
    });
  });

  it("finds the npm CLI beside node.exe when invoked directly on Windows", () => {
    const npmCli = join("/opt/node", "node_modules", "npm", "bin", "npm-cli.js");
    expect(
      resolveNpmInvocation(["ci", "--prefix", "a b"], {
        platform: "win32",
        execPath: "/opt/node/node.exe",
        existsSync: (path: string) => path === npmCli,
      }),
    ).toEqual({
      command: "/opt/node/node.exe",
      args: [npmCli, "ci", "--prefix", "a b"],
    });
  });

  it("falls back to command lookup on POSIX when no local npm CLI is found", () => {
    expect(
      resolveNpmInvocation(["ci"], {
        platform: "linux",
        execPath: "/opt/node/bin/node",
        existsSync: () => false,
      }),
    ).toEqual({
      command: "npm",
      args: ["ci"],
    });
  });

  it("falls back to cmd.exe instead of spawning npm.cmd directly on Windows", () => {
    expect(
      resolveNpmInvocation(["ci", "--prefix", "C:\\path with spaces"], {
        platform: "win32",
        execPath: "C:\\node\\node.exe",
        existsSync: () => false,
      }),
    ).toEqual({
      command: "cmd.exe",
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
