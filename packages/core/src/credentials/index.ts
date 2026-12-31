export interface CredentialVault {
  put(secret: string): Promise<string>;
  get(keyRef: string): Promise<string | null>;
  update(keyRef: string, secret: string): Promise<void>;
  delete(keyRef: string): Promise<void>;
}
