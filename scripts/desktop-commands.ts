// Cross-platform process invocations for the desktop build scripts.
//
// Windows cannot execute .cmd/.bat shims directly without a shell, and Node's
// child_process APIs no longer launch them implicitly. Invoke npm through its
// Node CLI entrypoint so the scripts stay shell-free; fail if Windows has no
// locateable JavaScript entrypoint rather than building a shell command.
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export interface CommandInvocation {
  command: string;
  args: string[];
}

export interface NpmInvocationOptions {
  platform?: NodeJS.Platform;
  execPath?: string;
  existsSync?: (path: string) => boolean;
}

export function resolveNpmInvocation(
  args: readonly string[],
  options: NpmInvocationOptions = {},
): CommandInvocation {
  const platform = options.platform ?? process.platform;
  const execPath = options.execPath ?? process.execPath;
  const hasFile = options.existsSync ?? existsSync;
  const execDir = dirname(execPath);

  const npmCliCandidates =
    platform === "win32"
      ? [join(execDir, "node_modules", "npm", "bin", "npm-cli.js")]
      : [
          resolve(execDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
          join(execDir, "node_modules", "npm", "bin", "npm-cli.js"),
        ];
  for (const npmCli of npmCliCandidates) {
    if (hasFile(npmCli)) {
      return { command: execPath, args: [npmCli, ...args] };
    }
  }

  if (platform !== "win32") {
    return { command: "npm", args: [...args] };
  }

  throw new Error(
    `cannot locate npm-cli.js beside ${execPath}; install npm next to Node or invoke it from a Node distribution`,
  );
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
