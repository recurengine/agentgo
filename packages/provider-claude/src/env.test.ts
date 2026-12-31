import { describe, expect, it } from 'vitest';
import { buildClaudeEnv } from './env.js';

describe('[claude-adapter/native-route] native 环境', () => {
  it('不注入网关 URL/令牌，使用用户 Claude 配置', () => {
    const result = buildClaudeEnv({
      home: '/tmp/agentgo',
      sessionId: 'session-1',
      route: 'native',
      baseEnv: {
        PATH: '/bin',
        ANTHROPIC_API_KEY: 'user-key',
        ANTHROPIC_BASE_URL: 'https://relay.example.com',
        ANTHROPIC_AUTH_TOKEN: 'relay-token',
        ANTHROPIC_MODEL: 'relay-model',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'relay-opus',
        ANTHROPIC_DEFAULT_OPUS_MODEL_NAME: 'relay-opus-name',
        ANTHROPIC_SMALL_FAST_MODEL: 'relay-small',
        ANTHROPIC_UNIX_SOCKET: '/tmp/relay.sock',
        CLAUDE_CODE_USE_BEDROCK: '1',
        CLAUDE_CODE_USE_VERTEX: '1',
        CLAUDE_CODE_USE_FOUNDRY: '1',
        CLAUDE_CODE_OAUTH_TOKEN: 'oauth-token',
      },
    });
    expect(result.env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(result.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(result.env.ANTHROPIC_MODEL).toBeUndefined();
    expect(result.env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBeUndefined();
    expect(result.env.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME).toBeUndefined();
    expect(result.env.ANTHROPIC_SMALL_FAST_MODEL).toBeUndefined();
    expect(result.env.ANTHROPIC_UNIX_SOCKET).toBeUndefined();
    expect(result.env.CLAUDE_CODE_USE_BEDROCK).toBeUndefined();
    expect(result.env.CLAUDE_CODE_USE_VERTEX).toBeUndefined();
    expect(result.env.CLAUDE_CODE_USE_FOUNDRY).toBeUndefined();
    expect(result.env.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(result.configDir).toBeNull();
    expect(result.env.ANTHROPIC_API_KEY).toBe('user-key');
    expect(result.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('oauth-token');
  });
});

describe('[claude-adapter/gateway-route] gateway 环境', () => {
  it('只注入网关 URL 与短期令牌', () => {
    const result = buildClaudeEnv({
      home: '/tmp/agentgo',
      sessionId: 'session-2',
      route: 'gateway',
      gateway: {
        url: 'http://127.0.0.1:5555',
        token: 'gateway-token',
        inboundProtocol: 'anthropic_messages',
      },
      baseEnv: {
        PATH: '/bin',
        ANTHROPIC_API_KEY: 'upstream-key',
        CLAUDE_CODE_USE_BEDROCK: '1',
        CLAUDE_CODE_USE_VERTEX: '1',
        ANTHROPIC_VERTEX_PROJECT_ID: 'project-1',
        NO_PROXY: 'example.com',
      },
    });
    expect(result.env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:5555');
    expect(result.env.ANTHROPIC_AUTH_TOKEN).toBe('gateway-token');
    expect(result.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(result.env.CLAUDE_CODE_USE_BEDROCK).toBeUndefined();
    expect(result.env.CLAUDE_CODE_USE_VERTEX).toBeUndefined();
    expect(result.env.ANTHROPIC_VERTEX_PROJECT_ID).toBeUndefined();
    expect(result.env.NO_PROXY).toContain('example.com');
    expect(result.env.NO_PROXY).toContain('127.0.0.1');
    expect(result.env.CLAUDE_CONFIG_DIR).toBe(
      '/tmp/agentgo/agents/claude/session-2/gateway',
    );
  });
});

describe('[claude-adapter/config-isolation] 配置目录隔离', () => {
  it('gateway 会话使用不同配置目录', () => {
    const gateway = {
      url: 'http://127.0.0.1:1',
      token: 'token',
      inboundProtocol: 'anthropic_messages' as const,
    };
    const first = buildClaudeEnv({ home: '/tmp/agentgo', sessionId: 'a', route: 'gateway', gateway });
    const second = buildClaudeEnv({ home: '/tmp/agentgo', sessionId: 'b', route: 'gateway', gateway });
    expect(first.configDir).not.toBe(second.configDir);
  });
});

describe('[claude-adapter/gateway-no-bypass] 绕过变量', () => {
  it('gateway 路由只保留网关 URL 与令牌', () => {
    const result = buildClaudeEnv({
      home: '/tmp/agentgo',
      sessionId: 'session-bypass',
      route: 'gateway',
      gateway: {
        url: 'http://127.0.0.1:5555',
        token: 'gateway-token',
        inboundProtocol: 'anthropic_messages',
      },
      baseEnv: {
        ANTHROPIC_API_KEY: 'upstream-key',
        ANTHROPIC_AUTH_TOKEN: 'upstream-token',
        CLAUDE_CODE_USE_BEDROCK: '1',
        CLAUDE_CODE_USE_VERTEX: '1',
        CLAUDE_CODE_USE_FOUNDRY: '1',
        CLAUDE_CODE_OAUTH_TOKEN: 'oauth-token',
        ANTHROPIC_VERTEX_PROJECT_ID: 'project-1',
      },
    });
    expect(result.env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:5555');
    expect(result.env.ANTHROPIC_AUTH_TOKEN).toBe('gateway-token');
    expect(result.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(result.env.CLAUDE_CODE_USE_BEDROCK).toBeUndefined();
    expect(result.env.CLAUDE_CODE_USE_VERTEX).toBeUndefined();
    expect(result.env.CLAUDE_CODE_USE_FOUNDRY).toBeUndefined();
    expect(result.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(result.env.ANTHROPIC_VERTEX_PROJECT_ID).toBeUndefined();
  });
});
