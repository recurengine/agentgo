import { describe, expect, it } from 'vitest';
import { ProviderRegistry } from './registry.js';
import type { AgentDescriptor, AgentEvent, ProviderAdapter, TurnInput, WorkerHandle } from './types.js';

const descriptor: AgentDescriptor = {
  id: 'fake-agent',
  name: 'Fake Agent',
  version: '0.1.0',
  provider: 'fake',
  inboundProtocol: 'fake_jsonl',
  switchMode: 'perTurn',
  capabilities: { toolCalling: true, vision: false, reasoning: false, modelSwitch: true },
};

function fakeAdapter(): ProviderAdapter {
  const worker: WorkerHandle = {
    async respondPermission() {},
    async interrupt() {},
    async close() {},
  };
  return {
    describe: () => descriptor,
    transcriptSource: () => 'daemon-synthesis',
    async openSession() {},
    async *startTurn(_input: TurnInput): AsyncIterable<AgentEvent> {
      yield { type: 'completed', text: 'ok' };
    },
    async switchModel() {
      return { ok: true };
    },
    async health() {
      return { ok: true };
    },
    ...worker,
  };
}

describe('[provider-adapters/descriptor] 注册表', () => {
  it('注册后可以按 id 取得描述与实例', () => {
    const registry = new ProviderRegistry();
    registry.register(descriptor, fakeAdapter);
    expect(registry.describe('fake-agent')).toEqual(descriptor);
    expect(registry.get('fake-agent').describe()).toEqual(descriptor);
    expect(registry.list()).toEqual([descriptor]);
  });

  it('重复注册同一 id 被拒绝', () => {
    const registry = new ProviderRegistry();
    registry.register(descriptor, fakeAdapter);
    expect(() => registry.register(descriptor, fakeAdapter)).toThrow(/already registered/);
  });

  it('未注册的 id 被拒绝', () => {
    const registry = new ProviderRegistry();
    expect(() => registry.get('missing')).toThrow(/not registered/);
  });
});

describe('[provider-adapters/gateway-support-declared] 网关能力声明', () => {
  it('未声明按不支持处理，显式声明被保留', () => {
    const registry = new ProviderRegistry();
    const gatewayDescriptor: AgentDescriptor = {
      ...descriptor,
      id: 'gateway-agent',
      gatewayRouting: true,
    };
    registry.register(descriptor, fakeAdapter);
    registry.register(gatewayDescriptor, fakeAdapter);
    expect(registry.describe('fake-agent').gatewayRouting).not.toBe(true);
    expect(registry.describe('gateway-agent').gatewayRouting).toBe(true);
  });
});
