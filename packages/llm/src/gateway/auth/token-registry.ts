import type { GatewayTokenRecord } from '../types.js';
import { GatewayError } from '../types.js';

export class TokenRegistry {
  private readonly byToken = new Map<string, GatewayTokenRecord>();

  constructor(private readonly now: () => number = Date.now) {}

  register(record: GatewayTokenRecord): void {
    this.byToken.set(record.token, record);
  }

  authenticate(token: string): GatewayTokenRecord {
    const record = this.byToken.get(token);
    if (record === undefined) {
      throw new GatewayError('auth_invalid', 'invalid gateway token', 401);
    }
    if (record.expiresAt <= this.now()) {
      this.byToken.delete(token);
      throw new GatewayError('auth_invalid', 'gateway token expired', 401);
    }
    return record;
  }

  revokeTurn(turnId: string): void {
    for (const [token, record] of this.byToken) {
      if (record.turnId === turnId) this.byToken.delete(token);
    }
  }

  revokeSession(sessionId: string): void {
    for (const [token, record] of this.byToken) {
      if (record.sessionId === sessionId) this.byToken.delete(token);
    }
  }

  size(): number {
    return this.byToken.size;
  }
}
