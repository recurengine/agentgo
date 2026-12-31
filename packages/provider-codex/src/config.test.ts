import { describe, expect, it } from 'vitest';
import { buildCodexConfig } from './config.js';

describe('[codex-adapter/native-route] native 配置', () => {
  it('不设置 CODEX_HOME 或网关令牌', () => {
    const result = buildCodexConfig({
      home: '/tmp/agentgo',
      sessionId: 'session-1',
      route: 'native',
      modelId: 'gpt-5.1-codex',
      baseEnv: {
        PATH: '/bin',
        CODEX_HOME: '/Users/user/.codex',
        OPENAI_API_KEY: 'user-key',
        OPENAI_BASE_URL: 'https://relay.example.com/v1',
        OPENAI_API_BASE: 'https://relay.example.com/v1',
      },
    });
    expect(result.env.CODEX_HOME).toBe('/Users/user/.codex');
    expect(result.env.AGENTGO_GATEWAY_TOKEN).toBeUndefined();
    expect(result.env.OPENAI_API_KEY).toBe('user-key');
    expect(result.env.OPENAI_BASE_URL).toBeUndefined();
    expect(result.env.OPENAI_API_BASE).toBeUndefined();
    expect(result.configDir).toBeNull();
    expect(result.configToml).toBeNull();
  });

});

describe('[codex-adapter/gateway-route] gateway 配置', () => {
  it('独立 CODEX_HOME + provider 配置 + 短期令牌', () => {
    const result = buildCodexConfig({
      home: '/tmp/agentgo',
      sessionId: 'session-2',
      route: 'gateway',
      gateway: {
        url: 'http://127.0.0.1:6666',
        token: 'gateway-token',
        inboundProtocol: 'openai_responses',
      },
      modelId: 'custom-model',
      baseEnv: {
        PATH: '/bin',
        OPENAI_API_KEY: 'upstream-key',
        OPENAI_BASE_URL: 'https://api.example.com/v1',
        OPENAI_API_BASE: 'https://api.example.com/v1',
        NO_PROXY: 'example.com',
      },
    });
    expect(result.configDir).toBe('/tmp/agentgo/agents/codex/session-2/gateway');
    expect(result.env.CODEX_HOME).toBe(result.configDir);
    expect(result.env.AGENTGO_GATEWAY_TOKEN).toBe('gateway-token');
    expect(result.env.OPENAI_API_KEY).toBeUndefined();
    expect(result.env.OPENAI_BASE_URL).toBeUndefined();
    expect(result.env.OPENAI_API_BASE).toBeUndefined();
    expect(result.env.NO_PROXY).toContain('example.com');
    expect(result.env.NO_PROXY).toContain('127.0.0.1');
    expect(result.configToml).toContain('model_provider = "agentgo"');
    expect(result.configToml).toContain('base_url = "http://127.0.0.1:6666/v1"');
    expect(result.configToml).toContain('wire_api = "responses"');
    expect(result.configToml).toContain('model = "custom-model"');
  });
});

describe('[codex-adapter/gateway-no-bypass] 绕过变量', () => {
  it('只保留网关配置，不继承上游端点', () => {
    const result = buildCodexConfig({
      home: '/tmp/agentgo',
      sessionId: 'session-bypass',
      route: 'gateway',
      gateway: {
        url: 'http://127.0.0.1:6666',
        token: 'gateway-token',
        inboundProtocol: 'openai_responses',
      },
      modelId: 'custom-model',
      baseEnv: {
        OPENAI_API_KEY: 'upstream-key',
        OPENAI_BASE_URL: 'https://api.example.com/v1',
        OPENAI_API_BASE: 'https://api.example.com/v1',
      },
    });
    expect(result.env.OPENAI_API_KEY).toBeUndefined();
    expect(result.env.OPENAI_BASE_URL).toBeUndefined();
    expect(result.env.OPENAI_API_BASE).toBeUndefined();
    expect(result.env.AGENTGO_GATEWAY_TOKEN).toBe('gateway-token');
    expect(result.configToml).toContain('base_url = "http://127.0.0.1:6666/v1"');
  });
});

describe('[codex-adapter/config-isolation] 配置隔离', () => {
  it('不同会话配置目录不同', () => {
    const base = {
      home: '/tmp/agentgo',
      route: 'gateway' as const,
      gateway: {
        url: 'http://127.0.0.1:6666',
        token: 'token',
        inboundProtocol: 'openai_responses' as const,
      },
      modelId: 'default',
      baseEnv: {},
    };
    const first = buildCodexConfig({ ...base, sessionId: 'a' });
    const second = buildCodexConfig({ ...base, sessionId: 'b' });
    expect(first.configDir).not.toBe(second.configDir);
  });
});
