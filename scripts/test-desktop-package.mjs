// Linux-only packaged-app smoke runner. The verifier checks AppImage/deb
// artifacts and uses dpkg-deb, so fail before packaging on other hosts.
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertLinuxDesktopSmokeHost } from "./desktop-commands.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

try {
  assertLinuxDesktopSmokeHost();
} catch (error) {
  console.error(`[desktop-test-package] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

for (const script of ["package-desktop.mjs", "verify-desktop-package.mjs"]) {
  console.log(`[desktop-test-package] ${script}`);
  const result = spawnSync(process.execPath, [join(root, "scripts", script)], {
    cwd: root,
    env: process.env,
    stdio: "inherit",
  });
  if (result.error !== undefined) {
    console.error(`[desktop-test-package] ${script} failed: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}
