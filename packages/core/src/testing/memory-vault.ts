import type { CredentialVault } from '../credentials/index.js';

export class MemoryVault implements CredentialVault {
  private readonly values = new Map<string, string>();

  async put(secret: string): Promise<string> {
    const keyRef = globalThis.crypto.randomUUID();
    this.values.set(keyRef, secret);
    return keyRef;
  }

  async get(keyRef: string): Promise<string | null> {
    return this.values.get(keyRef) ?? null;
  }

  async update(keyRef: string, secret: string): Promise<void> {
    this.values.set(keyRef, secret);
  }

  async delete(keyRef: string): Promise<void> {
    this.values.delete(keyRef);
  }

  has(keyRef: string): boolean {
    return this.values.has(keyRef);
  }
}
