import { describe, expect, it } from 'vitest';
import { GatewayError } from '../types.js';
import type { GatewayTokenRecord } from '../types.js';
import { TokenRegistry } from './token-registry.js';

function record(token: string, sessionId: string, turnId: string, expiresAt = 10_000): GatewayTokenRecord {
  return {
    token,
    sessionId,
    turnId,
    agentId: 'fake-gateway-agent',
    allowedModelRefs: [{ providerId: 'custom', modelId: 'model' }],
    credentialRef: null,
    snapshot: {
      turnId,
      modelRef: { providerId: 'custom', modelId: 'model' },
      effort: 'medium',
      route: 'gateway',
      resolvedProtocol: 'anthropic_messages',
      resolvedUpstreamModelId: 'upstream',
    },
    expiresAt,
  };
}

describe('[model-gateway/session-token] 短期令牌', () => {
  it('按 token 鉴权并返回绑定记录', () => {
    const registry = new TokenRegistry(() => 1_000);
    registry.register(record('token-a', 'session-a', 'turn-a'));
    expect(registry.authenticate('token-a').sessionId).toBe('session-a');
  });

  it('未知或过期 token 被拒绝', () => {
    const registry = new TokenRegistry(() => 1_000);
    registry.register(record('token-a', 'session-a', 'turn-a', 500));
    expect(() => registry.authenticate('token-a')).toThrow(GatewayError);
    expect(() => registry.authenticate('missing')).toThrow(GatewayError);
    expect(registry.size()).toBe(0);
  });

  it('撤销按 turn 与 session 生效', () => {
    const registry = new TokenRegistry(() => 1_000);
    registry.register(record('token-a', 'session-a', 'turn-a'));
    registry.register(record('token-b', 'session-a', 'turn-b'));
    registry.register(record('token-c', 'session-c', 'turn-c'));
    registry.revokeTurn('turn-a');
    expect(() => registry.authenticate('token-a')).toThrow();
    expect(registry.authenticate('token-b').turnId).toBe('turn-b');
    registry.revokeSession('session-a');
    expect(() => registry.authenticate('token-b')).toThrow();
    expect(registry.authenticate('token-c').sessionId).toBe('session-c');
  });
});
