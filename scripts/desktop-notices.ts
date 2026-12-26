// Resolve the transitive runtime dependency graph bundled by esbuild into the
// Electron main process so packaging notices cover the same packages.

export interface PackageLockLike {
  readonly packages?: unknown;
}

interface LockEntry {
  readonly version?: unknown;
  readonly license?: unknown;
  readonly dependencies?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function packageNameFromLockKey(key: string): string {
  return key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
}

function resolveDependencyKey(
  packages: Record<string, unknown>,
  fromKey: string,
  dependencyName: string,
): string | null {
  let current = fromKey;
  while (true) {
    const candidate =
      current === ""
        ? `node_modules/${dependencyName}`
        : `${current}/node_modules/${dependencyName}`;
    if (Object.prototype.hasOwnProperty.call(packages, candidate)) {
      return candidate;
    }
    if (current === "") {
      return null;
    }
    const index = current.lastIndexOf("/node_modules/");
    current = index === -1 ? "" : current.slice(0, index);
  }
}

/**
 * Returns sorted `name@version (license)` notice lines for the transitive
 * dependencies of `entryPackageName` recorded in a package-lock v3 graph.
 * The entry package itself is omitted because the notice template lists it.
 */
export function collectBundledDependencyLines(
  lock: PackageLockLike,
  entryPackageName: string,
): string[] {
  const packages = isRecord(lock.packages) ? lock.packages : {};
  const entryKey = `node_modules/${entryPackageName}`;
  const entry = packages[entryKey];
  if (!isRecord(entry)) {
    return [];
  }
  const seen = new Set<string>();
  const lines: string[] = [];
  const visit = (fromKey: string, dependencyName: string): void => {
    const key = resolveDependencyKey(packages, fromKey, dependencyName);
    if (key === null || seen.has(key)) {
      return;
    }
    const value = packages[key];
    if (!isRecord(value)) {
      return;
    }
    seen.add(key);
    const entryPackage = value as LockEntry;
    const name = packageNameFromLockKey(key);
    const version = typeof entryPackage.version === "string" ? entryPackage.version : "unknown";
    const license =
      typeof entryPackage.license === "string" && entryPackage.license !== ""
        ? entryPackage.license
        : "see package metadata in corresponding source";
    lines.push(`  ${name}@${version} (${license})`);
    if (isRecord(entryPackage.dependencies)) {
      for (const dependencyName of Object.keys(entryPackage.dependencies)) {
        visit(key, dependencyName);
      }
    }
  };
  if (isRecord(entry.dependencies)) {
    for (const dependencyName of Object.keys(entry.dependencies)) {
      visit(entryKey, dependencyName);
    }
  }
  return lines.sort();
}
