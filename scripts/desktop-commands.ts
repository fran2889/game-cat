// Cross-platform process invocations for the desktop build scripts.
//
// Windows cannot execute .cmd/.bat shims directly without a shell, and Node's
// child_process APIs no longer launch them implicitly. Prefer the Node CLI
// entrypoints so the scripts stay shell-free; use cmd.exe only as a fallback
// when npm's JavaScript entrypoint cannot be located.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

export interface CommandInvocation {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

export interface NpmInvocationOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  execPath?: string;
  existsSync?: (path: string) => boolean;
}

function quoteWindowsCommandArg(value: string): string {
  if (/[\r\n"]/.test(value)) {
    throw new Error(`unsupported character in Windows command argument: ${JSON.stringify(value)}`);
  }
  return `"${value}"`;
}

export function resolveNpmInvocation(
  args: readonly string[],
  options: NpmInvocationOptions = {},
): CommandInvocation {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const execPath = options.execPath ?? process.execPath;
  const hasFile = options.existsSync ?? existsSync;

  const npmExecPath = env.npm_execpath;
  if (typeof npmExecPath === "string" && /\.[cm]?js$/i.test(npmExecPath) && hasFile(npmExecPath)) {
    return { command: execPath, args: [npmExecPath, ...args] };
  }

  const localCli = join(dirname(execPath), "node_modules", "npm", "bin", "npm-cli.js");
  if (hasFile(localCli)) {
    return { command: execPath, args: [localCli, ...args] };
  }

  if (platform !== "win32") {
    return { command: "npm", args: [...args] };
  }

  const commandLine = ["npm", ...args.map(quoteWindowsCommandArg)].join(" ");
  return {
    command: env.ComSpec ?? env.COMSPEC ?? "cmd.exe",
    args: ["/d", "/s", "/c", `"${commandLine}"`],
    windowsVerbatimArguments: true,
  };
}

export function resolveNodeGypInvocation(
  desktopDir: string,
  args: readonly string[],
  options: { execPath?: string } = {},
): CommandInvocation {
  const execPath = options.execPath ?? process.execPath;
  return {
    command: execPath,
    args: [join(desktopDir, "node_modules", "node-gyp", "bin", "node-gyp.js"), ...args],
  };
}

export function assertLinuxDesktopSmokeHost(platform: NodeJS.Platform = process.platform): void {
  if (platform !== "linux") {
    throw new Error(
      `test:desktop:package verifies Linux AppImage/deb artifacts and must run on Linux; current host is ${platform}`,
    );
  }
}
