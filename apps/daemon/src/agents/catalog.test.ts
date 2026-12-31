import { describe, expect, it } from 'vitest';
import { KNOWN_AGENTS, officialProviderForAgent } from './catalog.js';

describe('[provider-catalogs/selector-official-mapping] Agent 官方供应商映射', () => {
  it('已知 Agent 映射到对应厂商', () => {
    expect(officialProviderForAgent('claude')).toBe('anthropic');
    expect(officialProviderForAgent('codex')).toBe('openai');
    expect(officialProviderForAgent('gemini')).toBe('gemini');
    expect(officialProviderForAgent('qwen')).toBe('qwen');
    expect(officialProviderForAgent('kimi')).toBe('kimi');
    expect(officialProviderForAgent('deepseek')).toBe('deepseek');
    expect(officialProviderForAgent('opencode')).toBe('openai');
  });

  it('支持 codex/fake 前缀与测试 Agent', () => {
    expect(officialProviderForAgent('codex-preview')).toBe('openai');
    expect(officialProviderForAgent('fake-agent')).toBe('fake');
    expect(officialProviderForAgent('fake-agent-b')).toBe('fake');
    expect(officialProviderForAgent('fake-gateway-agent')).toBe('fake');
  });

  it('未知 Agent 没有官方供应商', () => {
    expect(officialProviderForAgent('unknown-agent')).toBeUndefined();
    expect(officialProviderForAgent('')).toBeUndefined();
    expect(officialProviderForAgent(undefined)).toBeUndefined();
  });

  it('已知 Agent 的元数据与映射保持一致', () => {
    for (const agent of KNOWN_AGENTS) {
      expect(officialProviderForAgent(agent.id)).toBe(agent.officialProviderId);
    }
  });

  it('DeepSeek Harness 使用 dsh 与 openai_chat', () => {
    const agent = KNOWN_AGENTS.find((candidate) => candidate.id === 'deepseek');
    expect(agent).toMatchObject({
      name: 'DeepSeek Harness',
      packageName: '@deepseek-ai/dsh',
      binary: 'dsh',
      inboundProtocol: 'openai_chat',
      switchMode: 'restartResume',
      gatewayRouting: true,
      officialProviderId: 'deepseek',
    });
    expect(agent?.capabilities).toEqual({
      toolCalling: true,
      vision: false,
      reasoning: true,
      modelSwitch: true,
    });
  });
});
