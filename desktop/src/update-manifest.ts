import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Electron-builder update-manifest signature scheme (EBUM1), implemented here
 * with node:crypto so the pinned electron-builder 26 packaging path and the
 * desktop runtime verify the same canonical bytes fail-closed.
 */
export const UPDATE_MANIFEST_SIGNATURE_VERSION = "EBUM1";

export interface UpdateManifestFile {
  url: string;
  sha512: string;
  size?: number;
  blockMapUrl?: string;
  blockMapSize?: number;
  isAdminRightsRequired?: boolean;
  [key: string]: unknown;
}

export interface UpdateManifestPackage {
  path: string;
  sha512: string;
  size?: number;
  blockMapSize?: number;
  isAdminRightsRequired?: boolean;
  [key: string]: unknown;
}

export interface UpdateManifestSignature {
  keyId?: string;
  signature?: string;
}

export interface UpdateManifestInfo {
  version: string;
  files: UpdateManifestFile[];
  stagingPercentage?: number;
  minimumSystemVersion?: string;
  allowCatalogSignature?: boolean;
  packages?: Record<string, UpdateManifestPackage | null | undefined>;
  signature?: string;
  signatures?: UpdateManifestSignature[];
  [key: string]: unknown;
}

function encodeField(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }
  const encoded = JSON.stringify(value);
  return encoded === undefined ? "" : encoded;
}

export function canonicalizeForSigning(info: UpdateManifestInfo): string {
  const lines = [
    UPDATE_MANIFEST_SIGNATURE_VERSION,
    `version:${encodeField(info.version)}`,
    `staging:${encodeField(info.stagingPercentage)}`,
    `minimumSystemVersion:${encodeField(info.minimumSystemVersion)}`,
  ];
  if ((info as { allowCatalogSignature?: unknown }).allowCatalogSignature === true) {
    lines.push("allowCatalogSignature:true");
  }
  const files = (info.files ?? []).map((file) => {
    const fields = [encodeField(file?.url), encodeField(file?.sha512), encodeField(file?.size)];
    if (file?.blockMapUrl != null) {
      fields.push(encodeField(file.blockMapUrl));
    }
    if (file?.blockMapSize != null) {
      fields.push(`blockMapSize:${encodeField(file.blockMapSize)}`);
    }
    if (file?.isAdminRightsRequired != null) {
      fields.push(`isAdminRightsRequired:${encodeField(file.isAdminRightsRequired)}`);
    }
    return `file:${fields.join("\t")}`;
  });
  files.sort();
  lines.push(...files);
  const packages = info.packages;
  if (packages != null) {
    const packageLines = Object.keys(packages).map((arch) => {
      const rawEntry: unknown = packages[arch];
      const entry: Partial<UpdateManifestPackage> =
        typeof rawEntry === "object" && rawEntry !== null
          ? (rawEntry as UpdateManifestPackage)
          : {};
      return `package:${encodeField(arch)}\t${encodeField(entry.path)}\t${encodeField(entry.sha512)}\t${encodeField(entry.size)}\t${encodeField(entry.blockMapSize)}\t${entry.isAdminRightsRequired === true ? "1" : ""}`;
    });
    packageLines.sort();
    lines.push(...packageLines);
  }
  return lines.join("\n");
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function manifestArtifactUrlError(value: string): string | null {
  if (value.startsWith("//")) {
    return "must not be a protocol-relative URL";
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      return "must be a valid relative or https URL";
    }
    if (parsed.protocol !== "https:") {
      return "must use https";
    }
  }
  return null;
}

export function validateSignedManifestShape(info: UpdateManifestInfo | null): string | null {
  if (info == null || typeof info !== "object") {
    return "manifest must be an object";
  }
  if (!isNonEmptyString(info.version)) {
    return "version must be a non-empty string";
  }
  const strings: Array<[string, string]> = [["version", info.version]];
  if (info.stagingPercentage != null && typeof info.stagingPercentage !== "number") {
    return "stagingPercentage must be a number";
  }
  if (info.minimumSystemVersion != null) {
    if (typeof info.minimumSystemVersion !== "string") {
      return "minimumSystemVersion must be a string";
    }
    strings.push(["minimumSystemVersion", info.minimumSystemVersion]);
  }
  if (
    (info as { allowCatalogSignature?: unknown }).allowCatalogSignature != null &&
    typeof (info as { allowCatalogSignature?: unknown }).allowCatalogSignature !== "boolean"
  ) {
    return "allowCatalogSignature must be a boolean";
  }
  const files = info.files;
  if (!Array.isArray(files) || files.length === 0) {
    return "files must be a non-empty array";
  }
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    if (file == null || !isNonEmptyString(file.url) || !isNonEmptyString(file.sha512)) {
      return `files[${index}] must have a non-empty string url and sha512`;
    }
    if (file.size != null && typeof file.size !== "number") {
      return `files[${index}].size must be a number`;
    }
    if (file.blockMapSize != null && typeof file.blockMapSize !== "number") {
      return `files[${index}].blockMapSize must be a number`;
    }
    if (file.isAdminRightsRequired != null && typeof file.isAdminRightsRequired !== "boolean") {
      return `files[${index}].isAdminRightsRequired must be a boolean`;
    }
    const fileUrlError = manifestArtifactUrlError(file.url);
    if (fileUrlError !== null) {
      return `files[${index}].url ${fileUrlError}`;
    }
    strings.push([`files[${index}].url`, file.url], [`files[${index}].sha512`, file.sha512]);
    if (file.blockMapUrl != null) {
      if (!isNonEmptyString(file.blockMapUrl)) {
        return `files[${index}].blockMapUrl must be a non-empty string`;
      }
      const blockMapUrlError = manifestArtifactUrlError(file.blockMapUrl);
      if (blockMapUrlError !== null) {
        return `files[${index}].blockMapUrl ${blockMapUrlError}`;
      }
      strings.push([`files[${index}].blockMapUrl`, file.blockMapUrl]);
    }
  }
  const packages = info.packages;
  if (packages != null) {
    if (typeof packages !== "object" || Array.isArray(packages)) {
      return "packages must be an object keyed by arch";
    }
    for (const arch of Object.keys(packages)) {
      const entry = packages[arch];
      if (entry == null || !isNonEmptyString(entry.path) || !isNonEmptyString(entry.sha512)) {
        return `packages.${arch} must have a non-empty string path and sha512`;
      }
      if (
        (entry.size != null && typeof entry.size !== "number") ||
        (entry.blockMapSize != null && typeof entry.blockMapSize !== "number")
      ) {
        return `packages.${arch} size and blockMapSize must be numbers`;
      }
      const packagePathError = manifestArtifactUrlError(entry.path);
      if (packagePathError !== null) {
        return `packages.${arch}.path ${packagePathError}`;
      }
      if (entry.isAdminRightsRequired != null && typeof entry.isAdminRightsRequired !== "boolean") {
        return `packages.${arch}.isAdminRightsRequired must be a boolean`;
      }
      strings.push(
        [`packages arch key ${JSON.stringify(arch)}`, arch],
        [`packages.${arch}.path`, entry.path],
        [`packages.${arch}.sha512`, entry.sha512],
      );
    }
  }
  for (const [name, value] of strings) {
    if (hasControlCharacter(value)) {
      return `${name} contains a control character`;
    }
  }
  return null;
}

export function parsePublicKey(value: string | KeyObject): KeyObject {
  if (typeof value !== "string") {
    if (value.asymmetricKeyType !== "ed25519") {
      throw new Error(
        `Update manifest public key must be Ed25519, got: ${value.asymmetricKeyType}`,
      );
    }
    return value;
  }
  const trimmed = value.trim();
  const pem = trimmed.includes("-----BEGIN")
    ? trimmed
    : `-----BEGIN PUBLIC KEY-----\n${trimmed.replace(/\s+/g, "")}\n-----END PUBLIC KEY-----`;
  const key = createPublicKey({ key: pem, format: "pem" });
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error(`Update manifest public key must be Ed25519, got: ${key.asymmetricKeyType}`);
  }
  return key;
}

export function normalizePublicKeyList(
  value: string | Array<string | null> | null | undefined,
): string[] {
  if (value == null) {
    return [];
  }
  const entries = Array.isArray(value) ? value : [value];
  const result: string[] = [];
  for (const entry of entries) {
    if (typeof entry !== "string") {
      continue;
    }
    const trimmed = entry.trim();
    if (trimmed !== "") {
      result.push(trimmed);
    }
  }
  return result;
}

export function computeUpdateManifestKeyId(publicKey: string | KeyObject): string {
  const key = parsePublicKey(publicKey);
  return createHash("sha256")
    .update(key.export({ type: "spki", format: "der" }))
    .digest("hex");
}

export function collectManifestSignatures(
  info: UpdateManifestInfo,
): Array<{ readonly keyId?: string; readonly signature: string }> {
  const result: Array<{ readonly keyId?: string; readonly signature: string }> = [];
  const seen = new Set<string>();
  const add = (keyId: string | undefined, signature: unknown): void => {
    if (typeof signature !== "string" || signature.trim() === "") {
      return;
    }
    const key = `${keyId ?? ""}\u0000${signature}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    result.push(keyId === undefined ? { signature } : { keyId, signature });
  };
  if (Array.isArray(info.signatures)) {
    for (const entry of info.signatures) {
      if (entry == null || typeof entry !== "object") {
        continue;
      }
      add(typeof entry.keyId === "string" ? entry.keyId : undefined, entry.signature);
    }
  }
  add(undefined, info.signature);
  return result;
}

export function verifyManifestSignatures(
  info: UpdateManifestInfo,
  publicKeys: Array<string | KeyObject>,
): { ok: boolean; keyId?: string; reason?: string } {
  const shapeError = validateSignedManifestShape(info);
  if (shapeError !== null) {
    return { ok: false, reason: shapeError };
  }
  const signatures = collectManifestSignatures(info);
  if (signatures.length === 0) {
    return { ok: false, reason: "manifest carries no signature" };
  }
  const payload = Buffer.from(canonicalizeForSigning(info), "utf8");
  const keys = publicKeys.map((key) => parsePublicKey(key));
  for (const key of keys) {
    const keyId = computeUpdateManifestKeyId(key);
    const ordered = [
      ...signatures.filter((entry) => entry.keyId === keyId),
      ...signatures.filter((entry) => entry.keyId !== keyId),
    ];
    for (const entry of ordered) {
      const signature = Buffer.from(entry.signature, "base64");
      if (signature.length === 0) {
        continue;
      }
      let valid = false;
      try {
        valid = verify(null, payload, key, signature);
      } catch {
        valid = false;
      }
      if (valid) {
        return { ok: true, keyId };
      }
    }
  }
  return { ok: false, reason: "no trusted key validates a manifest signature" };
}

export function signUpdateManifestInfo(
  info: UpdateManifestInfo,
  privateKey: string | KeyObject,
): UpdateManifestInfo {
  const shapeError = validateSignedManifestShape(info);
  if (shapeError !== null) {
    throw new Error(`Cannot sign invalid update manifest: ${shapeError}`);
  }
  const key =
    typeof privateKey === "string"
      ? createPrivateKey({ key: privateKey, format: "pem" })
      : privateKey;
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error(`Update manifest private key must be Ed25519, got: ${key.asymmetricKeyType}`);
  }
  const payload = Buffer.from(canonicalizeForSigning(info), "utf8");
  const signature = sign(null, payload, key).toString("base64");
  const publicKey = createPublicKey(key);
  const keyId = computeUpdateManifestKeyId(publicKey);
  return {
    ...info,
    signature,
    signatures: [{ keyId, signature }],
  };
}

export interface LoadedUpdateSigningKey {
  source: "ELECTRON_BUILDER_UPDATE_SIGN_KEY" | "ELECTRON_BUILDER_UPDATE_SIGN_KEY_FILE";
  privateKey: KeyObject;
  publicKeyPem: string;
}

function derivePublicKeyPem(privateKey: KeyObject): string {
  const publicKey = createPublicKey(privateKey);
  if (publicKey.asymmetricKeyType !== "ed25519") {
    throw new Error(
      `Update manifest signing key must be Ed25519, got: ${publicKey.asymmetricKeyType}`,
    );
  }
  return publicKey.export({ type: "spki", format: "pem" }).toString();
}

function parsePrivateKeyPem(text: string): KeyObject {
  if (!text.includes("-----BEGIN")) {
    throw new Error("update signing key is not a PEM private key");
  }
  const key = createPrivateKey({ key: text, format: "pem" });
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error(`Update manifest signing key must be Ed25519, got: ${key.asymmetricKeyType}`);
  }
  return key;
}

/**
 * Resolves the release update-manifest signing key from the same environment
 * variables electron-builder uses. Returns null for local/CI unsigned builds.
 */
export function loadUpdateSigningKey(
  env: NodeJS.ProcessEnv,
  projectDir: string = process.cwd(),
): LoadedUpdateSigningKey | null {
  const encoded = env.ELECTRON_BUILDER_UPDATE_SIGN_KEY?.trim();
  if (encoded !== undefined && encoded !== "") {
    const decoded = encoded.includes("-----BEGIN")
      ? encoded
      : Buffer.from(encoded, "base64").toString("utf8");
    const privateKey = parsePrivateKeyPem(decoded);
    return {
      source: "ELECTRON_BUILDER_UPDATE_SIGN_KEY",
      privateKey,
      publicKeyPem: derivePublicKeyPem(privateKey),
    };
  }
  const keyFile = env.ELECTRON_BUILDER_UPDATE_SIGN_KEY_FILE?.trim();
  if (keyFile !== undefined && keyFile !== "") {
    const path = resolve(projectDir, keyFile);
    const privateKey = parsePrivateKeyPem(readFileSync(path, "utf8"));
    return {
      source: "ELECTRON_BUILDER_UPDATE_SIGN_KEY_FILE",
      privateKey,
      publicKeyPem: derivePublicKeyPem(privateKey),
    };
  }
  return null;
}
