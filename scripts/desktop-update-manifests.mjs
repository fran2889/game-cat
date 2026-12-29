// Signed update-manifest helpers shared by the desktop packager and the
// standalone release/verification CLI. The pinned electron-builder 26.18.0
// predates built-in updateManifest signing, so steam-cat signs the generated
// latest*.yml manifests itself using the same EBUM1 format and environment key
// variables electron-builder uses.
import { lstatSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  signUpdateManifestInfo,
  verifyManifestSignatures,
} from "../desktop/src/update-manifest.ts";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const requireDesktop = createRequire(join(ROOT, "desktop", "package.json"));
const yaml = requireDesktop("js-yaml");

const MANIFEST_NAME = /^latest(?:-[A-Za-z0-9_.-]+)?\.ya?ml$/;

export function findUpdateManifestFiles(directory) {
  const found = [];
  if (!directory) {
    return found;
  }
  const walk = (current) => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && MANIFEST_NAME.test(entry.name)) {
        found.push(full);
      }
    }
  };
  walk(directory);
  return found.sort();
}

export function readUpdateManifestFile(file) {
  const link = lstatSync(file);
  if (link.isSymbolicLink() || !statSync(file).isFile()) {
    throw new Error(`update manifest is not a regular file: ${file}`);
  }
  const info = yaml.load(readFileSync(file, "utf8"));
  if (info === null || typeof info !== "object" || Array.isArray(info)) {
    throw new Error(`update manifest is not a YAML mapping: ${file}`);
  }
  return info;
}

export function writeUpdateManifestFile(file, info) {
  writeFileSync(file, yaml.dump(info, { lineWidth: -1, noRefs: true }), {
    encoding: "utf8",
    mode: 0o644,
  });
}

export function signUpdateManifestFiles(files, privateKey, publicKeyPem) {
  if (files.length === 0) {
    throw new Error("no update manifests (latest*.yml) were found to sign");
  }
  for (const file of files) {
    const info = readUpdateManifestFile(file);
    const signed = signUpdateManifestInfo(info, privateKey);
    const verification = verifyManifestSignatures(signed, [publicKeyPem]);
    if (!verification.ok) {
      throw new Error(
        `signed update manifest failed verification for ${basename(file)}: ${verification.reason ?? "unknown error"}`,
      );
    }
    writeUpdateManifestFile(file, signed);
    console.log(`[update-manifest] signed ${file}`);
  }
}

export function verifyUpdateManifestFiles(files, publicKeys) {
  if (files.length === 0) {
    throw new Error("no update manifests (latest*.yml) were found to verify");
  }
  for (const file of files) {
    const info = readUpdateManifestFile(file);
    const verification = verifyManifestSignatures(info, publicKeys);
    if (!verification.ok) {
      throw new Error(
        `update manifest verification failed for ${basename(file)}: ${verification.reason ?? "unknown error"}`,
      );
    }
    console.log(`[update-manifest] verified ${file}`);
  }
}
