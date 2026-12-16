// Sign or verify desktop update manifests (latest*.yml) with the same EBUM1
// format and ELECTRON_BUILDER_UPDATE_SIGN_KEY(_FILE) environment variables
// used by electron-builder's signed update manifests.
//
// Usage:
//   node scripts/sign-update-manifest.mjs <manifest...>
//   node scripts/sign-update-manifest.mjs --verify [--public-key-file <pem>] <manifest...>
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ROOT,
  signUpdateManifestFiles,
  verifyUpdateManifestFiles,
} from "./desktop-update-manifests.mjs";
import { loadUpdateSigningKey } from "../desktop/src/update-manifest.ts";

function usage() {
  console.log(
    "Usage: node scripts/sign-update-manifest.mjs [--verify] [--public-key-file <path>] <latest*.yml...>",
  );
}

const rawArgs = process.argv.slice(2);
if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
  usage();
  process.exit(0);
}

let verify = false;
let publicKeyFile = null;
const files = [];
for (let index = 0; index < rawArgs.length; index += 1) {
  const arg = rawArgs[index];
  if (arg === "--verify") {
    verify = true;
  } else if (arg === "--public-key-file") {
    const value = rawArgs[index + 1];
    if (value === undefined || value.startsWith("--") || value === "") {
      console.error("--public-key-file requires a path");
      process.exit(1);
    }
    publicKeyFile = resolve(value);
    index += 1;
  } else if (arg.startsWith("--")) {
    console.error(`unknown argument: ${arg}`);
    process.exit(1);
  } else {
    files.push(resolve(arg));
  }
}

if (files.length === 0) {
  usage();
  process.exit(1);
}

try {
  if (verify) {
    let publicKeys;
    if (publicKeyFile !== null) {
      publicKeys = [readFileSync(publicKeyFile, "utf8")];
    } else {
      const key = loadUpdateSigningKey(process.env, ROOT);
      if (key === null) {
        throw new Error("set ELECTRON_BUILDER_UPDATE_SIGN_KEY(_FILE) or pass --public-key-file");
      }
      publicKeys = [key.publicKeyPem];
    }
    verifyUpdateManifestFiles(files, publicKeys);
  } else {
    const key = loadUpdateSigningKey(process.env, ROOT);
    if (key === null) {
      throw new Error(
        "set ELECTRON_BUILDER_UPDATE_SIGN_KEY or ELECTRON_BUILDER_UPDATE_SIGN_KEY_FILE",
      );
    }
    signUpdateManifestFiles(files, key.privateKey, key.publicKeyPem);
  }
} catch (error) {
  console.error(`[update-manifest] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
