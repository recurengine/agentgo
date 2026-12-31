import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseSemver } from '@agentgo/config/version';

export const MAX_ARTIFACT_BYTES = 256 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export interface UpdateManifest {
  version: string;
  artifactUrl: string;
  sha256: string;
  notes?: string;
  signature?: string;
}

export interface LoadedManifest {
  manifest: UpdateManifest;
  artifactUrl: string;
  sourceUrl: string;
  signedText: string;
}

export interface SourceOptions {
  fetchImpl?: typeof fetch;
  timeout?: number;
  maxBytes?: number;
}

export function validateSourceUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`invalid update source URL: ${value}`);
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw new Error('update source URL must not contain credentials');
  }
  if (url.protocol === 'https:' || url.protocol === 'file:') return url;
  if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) return url;
  throw new Error(`update source must use HTTPS (or loopback HTTP/file): ${value}`);
}

function parseManifest(value: unknown, sourceUrl: URL): LoadedManifest {
  if (value === null || typeof value !== 'object') {
    throw new Error('update manifest must be an object');
  }
  const record = value as Record<string, unknown>;
  const version = record.version;
  const artifactUrl = record.artifactUrl;
  const sha256 = record.sha256;
  if (typeof version !== 'string' || parseSemver(version) === null) {
    throw new Error('update manifest version is invalid');
  }
  if (typeof artifactUrl !== 'string' || artifactUrl.trim().length === 0) {
    throw new Error('update manifest artifactUrl is invalid');
  }
  if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256)) {
    throw new Error('update manifest sha256 is invalid');
  }
  if (record.signature !== undefined && typeof record.signature !== 'string') {
    throw new Error('update manifest signature must be a string');
  }
  const resolved = validateSourceUrl(new URL(artifactUrl, sourceUrl).toString());
  const normalizedSha = sha256.toLowerCase();
  return {
    manifest: {
      version,
      artifactUrl: resolved.toString(),
      sha256: normalizedSha,
      ...(typeof record.notes === 'string' ? { notes: record.notes } : {}),
      ...(typeof record.signature === 'string' ? { signature: record.signature } : {}),
    },
    artifactUrl: resolved.toString(),
    sourceUrl: sourceUrl.toString(),
    signedText: `${version}\n${artifactUrl}\n${normalizedSha}\n`,
  };
}

async function readSource(url: URL, options: SourceOptions, limit: number): Promise<Uint8Array> {
  if (url.protocol === 'file:') {
    const bytes = new Uint8Array(await readFile(fileURLToPath(url)));
    if (bytes.byteLength > limit) throw new Error(`update source exceeds ${limit} bytes`);
    return bytes;
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(options.timeout ?? 60_000),
    redirect: 'follow',
  });
  if (!response.ok) throw new Error(`update source returned HTTP ${response.status}`);
  const finalUrl = validateSourceUrl(response.url.length > 0 ? response.url : url.toString());
  if (finalUrl.protocol !== url.protocol) {
    throw new Error('update source redirect changed protocol');
  }
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > limit) {
    throw new Error(`update source exceeds ${limit} bytes`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > limit) throw new Error(`update source exceeds ${limit} bytes`);
  return bytes;
}

export async function loadManifest(
  source: string,
  options: SourceOptions = {},
): Promise<LoadedManifest> {
  const url = validateSourceUrl(source);
  const bytes = await readSource(url, options, MAX_MANIFEST_BYTES);
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error('update manifest is not valid JSON');
  }
  return parseManifest(parsed, url);
}

export function verifyArtifact(
  bytes: Uint8Array,
  expectedSha256: string,
  maxBytes = MAX_ARTIFACT_BYTES,
): void {
  if (bytes.byteLength > maxBytes) throw new Error(`artifact exceeds ${maxBytes} bytes`);
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== expectedSha256.toLowerCase()) {
    throw new Error(`artifact sha256 mismatch: expected ${expectedSha256}, got ${actual}`);
  }
}

export async function downloadArtifact(
  artifactUrl: string,
  options: SourceOptions = {},
): Promise<Uint8Array> {
  const url = validateSourceUrl(artifactUrl);
  const bytes = await readSource(url, options, options.maxBytes ?? MAX_ARTIFACT_BYTES);
  return bytes;
}

function publicKeyFrom(value: string): ReturnType<typeof createPublicKey> {
  const trimmed = value.trim();
  if (trimmed.includes('BEGIN PUBLIC KEY')) return createPublicKey(trimmed);
  const raw = Buffer.from(trimmed, 'base64');
  if (raw.length === 32) {
    const prefix = Buffer.from('302a300506032b6570032100', 'hex');
    return createPublicKey({ key: Buffer.concat([prefix, raw]), format: 'der', type: 'spki' });
  }
  return createPublicKey({ key: raw, format: 'der', type: 'spki' });
}

export function verifyManifestSignature(loaded: LoadedManifest, publicKey: string): void {
  if (loaded.manifest.signature === undefined) {
    throw new Error('update manifest signature is missing');
  }
  let signature: Buffer;
  try {
    signature = Buffer.from(loaded.manifest.signature, 'base64');
  } catch {
    throw new Error('update manifest signature is invalid');
  }
  let key;
  try {
    key = publicKeyFrom(publicKey);
  } catch {
    throw new Error('update public key is invalid');
  }
  if (!verify(null, Buffer.from(loaded.signedText, 'utf8'), key, signature)) {
    throw new Error('update manifest signature verification failed');
  }
}
