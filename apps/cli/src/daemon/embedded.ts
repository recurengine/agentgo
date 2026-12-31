import { installSeedFiles, seedIdentityFromFiles } from './seed.js';
import type { InstalledSeed, SeedFiles, SeedIdentity } from './seed.js';

declare const __AGENTGO_SEED_FILES__: string | undefined;

interface EmbeddedSeed {
  identity: SeedIdentity;
  files: SeedFiles;
}

let cached: EmbeddedSeed | null | undefined;

function decodeFiles(): Record<string, string> | null {
  if (typeof __AGENTGO_SEED_FILES__ !== 'string' || __AGENTGO_SEED_FILES__.length === 0) {
    return null;
  }
  try {
    return JSON.parse(__AGENTGO_SEED_FILES__) as Record<string, string>;
  } catch {
    return null;
  }
}

function embeddedSeed(): EmbeddedSeed | null {
  if (cached !== undefined) return cached;
  const encoded = decodeFiles();
  if (encoded === null) {
    cached = null;
    return null;
  }
  const files: SeedFiles = {};
  for (const [relativePath, data] of Object.entries(encoded)) {
    files[relativePath] = Buffer.from(data, 'base64');
  }
  const identity = seedIdentityFromFiles(files);
  cached = { identity, files };
  return cached;
}

export function hasEmbeddedSeed(): boolean {
  return embeddedSeed() !== null;
}

export function embeddedSeedIdentity(): SeedIdentity | null {
  return embeddedSeed()?.identity ?? null;
}

export async function installEmbeddedSeed(home: string): Promise<InstalledSeed | null> {
  const seed = embeddedSeed();
  if (seed === null) return null;
  return installSeedFiles(home, seed.identity, seed.files);
}
