import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmod, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CredentialVault } from '@agentgo/core/credentials';
import { writeFileAtomic } from '@agentgo/config/atomic';

interface SealedSecret {
  iv: string;
  tag: string;
  data: string;
}

type VaultFile = Record<string, SealedSecret>;

async function readVaultFile(filePath: string): Promise<VaultFile> {
  try {
    const raw = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as VaultFile;
    return parsed;
  } catch {
    return {};
  }
}

export class FileVault implements CredentialVault {
  private readonly keyPath: string;
  private readonly storePath: string;
  private keyCache: Buffer | null = null;
  private keyLoaded = false;
  private storeCache: VaultFile | null = null;

  constructor(home: string) {
    this.keyPath = join(home, 'vault.key');
    this.storePath = join(home, 'vault.json');
  }

  private async loadKey(): Promise<Buffer | null> {
    if (this.keyLoaded) return this.keyCache;
    try {
      const key = await readFile(this.keyPath);
      this.keyCache = key.length === 32 ? key : null;
    } catch {
      this.keyCache = null;
    }
    this.keyLoaded = true;
    return this.keyCache;
  }

  private async ensureKey(): Promise<Buffer> {
    const existing = await this.loadKey();
    if (existing !== null) return existing;
    const key = randomBytes(32);
    await writeFileAtomic(this.keyPath, key, { mode: 0o600 });
    await chmod(this.keyPath, 0o600);
    this.keyCache = key;
    this.keyLoaded = true;
    return key;
  }

  private async loadStore(): Promise<VaultFile> {
    if (this.storeCache === null) {
      this.storeCache = await readVaultFile(this.storePath);
    }
    return this.storeCache;
  }

  private seal(key: Buffer, secret: string): SealedSecret {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
    return {
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
    };
  }

  private open(key: Buffer, sealed: SealedSecret): string {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(sealed.data, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  }

  private async write(keyRef: string, secret: string): Promise<void> {
    const key = await this.ensureKey();
    const values = await this.loadStore();
    values[keyRef] = this.seal(key, secret);
    await writeFileAtomic(this.storePath, `${JSON.stringify(values)}\n`, { mode: 0o600 });
  }

  async put(secret: string): Promise<string> {
    const keyRef = globalThis.crypto.randomUUID();
    await this.write(keyRef, secret);
    return keyRef;
  }

  async update(keyRef: string, secret: string): Promise<void> {
    await this.write(keyRef, secret);
  }

  async get(keyRef: string): Promise<string | null> {
    const key = await this.loadKey();
    if (key === null) return null;
    const values = await this.loadStore();
    const sealed = values[keyRef];
    if (sealed === undefined) return null;
    try {
      return this.open(key, sealed);
    } catch {
      return null;
    }
  }

  async delete(keyRef: string): Promise<void> {
    const values = await this.loadStore();
    if (values[keyRef] === undefined) return;
    delete values[keyRef];
    await writeFileAtomic(this.storePath, `${JSON.stringify(values)}\n`, { mode: 0o600 });
  }
}
