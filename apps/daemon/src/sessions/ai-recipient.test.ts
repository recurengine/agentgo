import { expect, it } from 'vitest';
import type { CatalogProvider, TurnSnapshot } from '@agentgo/llm/model';
import { aiRecipient } from './ai-recipient.js';

it('[mobile-privacy/route] binds the entire upstream route but reveals only the origin', () => {
  const snapshot: TurnSnapshot = {
    turnId: 'one', route: 'gateway', effort: 'medium', modelRef: { providerId: 'example', modelId: 'alias' },
    resolvedProtocol: 'openai_chat', resolvedUpstreamModelId: 'target-a',
  };
  const describe = (baseUrl: string, turn = snapshot) => {
    const provider: CatalogProvider = {
      providerId: 'example', name: 'Example', models: [], kind: 'custom',
      endpoints: [{ protocol: 'openai_chat', baseUrl }],
    };
    return aiRecipient('s1', 'agent', turn, provider);
  };
  const url = 'https://example.org/team-a?test=demo';
  const recipient = describe(url);
  expect(recipient).toEqual({
    id: expect.stringMatching(/^[0-9a-f]{64}$/), provider: 'Example',
    model: 'alias', origin: 'https://example.org', idle: false,
  });
  expect(describe(url, { ...snapshot, turnId: 'two' })).toEqual(recipient);
  expect(describe('https://example.org/team-b').id).not.toBe(recipient.id);
  expect(describe(url, { ...snapshot, resolvedUpstreamModelId: 'target-b' }).id).not.toBe(recipient.id);
  expect(() => describe('invalid')).toThrow('ai_recipient_changed');
});
