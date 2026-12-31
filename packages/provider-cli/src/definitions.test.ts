import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ACP_AGENT_DEFINITIONS, acpDefinition } from './acp/defs.js';
import {
  CLI_AGENT_DEFINITIONS,
  DEEPSEEK_GATEWAY_TOKEN_ENV,
  DEEPSEEK_MODEL_ALIAS,
  deepseekProfilePath,
  kimiConfigPath,
  type CliGatewayContext,
} from './definitions.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function deepseekDefinition() {
  const definition = CLI_AGENT_DEFINITIONS.find((candidate) => candidate.id === 'deepseek');
  if (definition === undefined) throw new Error('missing deepseek definition');
  return definition;
}

function kimiDefinition() {
  const definition = CLI_AGENT_DEFINITIONS.find((candidate) => candidate.id === 'kimi');
  if (definition === undefined) throw new Error('missing kimi definition');
  return definition;
}

async function gatewayContext(): Promise<CliGatewayContext> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-deepseek-'));
  dirs.push(dir);
  return {
    url: 'http://127.0.0.1:4567/',
    token: 'gateway-token-sentinel',
    providerId: 'deepseek',
    modelId: 'deepseek-flash',
    alias: DEEPSEEK_MODEL_ALIAS,
    sessionId: 'session-1',
    dir,
  };
}

describe('[multi-agent-adapters/acp-mode-vocab] ACP 模式声明使用原生词表', () => {
  const expected: Record<string, string[] | undefined> = {
    gemini: undefined,
    opencode: ['build', 'plan'],
    qwen: ['default', 'plan', 'auto-edit', 'auto'],
    kimi: ['default', 'plan', 'auto'],
    deepseek: undefined,
  };

  it('只声明各 CLI ACP 原生接受的模式', () => {
    for (const [id, modes] of Object.entries(expected)) {
      const definition = CLI_AGENT_DEFINITIONS.find((candidate) => candidate.id === id);
      expect(definition, id).toBeDefined();
      expect(definition?.modes?.map((mode) => mode.id), id).toEqual(modes);
    }
  });

  it('模式 id 唯一，且不暴露 acceptEdits / yolo', () => {
    for (const definition of CLI_AGENT_DEFINITIONS) {
      const ids = (definition.modes ?? []).map((mode) => mode.id);
      expect(new Set(ids).size, definition.id).toBe(ids.length);
      expect(ids, definition.id).not.toContain('acceptEdits');
      expect(ids, definition.id).not.toContain('yolo');
    }
  });
});

describe('[multi-agent-adapters/acp-gemini-no-modes] Gemini 不伪造模式', () => {
  it('Gemini 定义不声明模式', () => {
    const definition = CLI_AGENT_DEFINITIONS.find((candidate) => candidate.id === 'gemini');
    expect(definition).toBeDefined();
    expect(definition?.modes).toBeUndefined();
  });
});

describe('[multi-agent-adapters/acp-command-reset] 重置命令声明', () => {
  it('Qwen 声明 clear/reset/new，其他 ACP CLI 不猜测', () => {
    const resetCommands = (id: string): readonly string[] | undefined =>
      CLI_AGENT_DEFINITIONS.find((candidate) => candidate.id === id)?.resetCommands;
    expect(resetCommands('qwen')).toEqual(['clear', 'reset', 'new']);
    for (const id of ['gemini', 'opencode', 'kimi', 'deepseek']) {
      expect(resetCommands(id), id).toBeUndefined();
    }
  });
});

describe('[multi-agent-adapters/acp-entry] DeepSeek Harness ACP 启动定义', () => {
  it('以 --profile acp 启动且声明 openai_chat / restartResume / 无 modes', () => {
    const definition = acpDefinition('deepseek');
    expect(definition).toBeDefined();
    expect(definition?.acpArgs).toEqual(['--profile', 'acp']);
    expect(definition?.binary).toBe('dsh');
    expect(definition?.packageName).toBe('@deepseek-ai/dsh');
    expect(definition?.provider).toBe('deepseek');
    expect(definition?.inboundProtocol).toBe('openai_chat');
    expect(definition?.switchMode).toBe('restartResume');
    expect(definition?.modes).toBeUndefined();
    expect(ACP_AGENT_DEFINITIONS.map((candidate) => candidate.id)).toContain('deepseek');
  });
});

describe('[multi-agent-adapters/deepseek-gateway-profile] 写入网关 profile', () => {
  it('写出 agentgo provider、/v1 Base URL、alias 与 compat，不落盘令牌', async () => {
    const definition = deepseekDefinition();
    const context = await gatewayContext();
    await definition.gateway?.prepare?.(context);

    const text = await readFile(deepseekProfilePath(context.dir), 'utf8');
    expect(text).toContain('- id: llm-pi-ai');
    expect(text).toContain('      agentgo:');
    expect(text).toContain(`        apiKeyEnv: ${DEEPSEEK_GATEWAY_TOKEN_ENV}`);
    expect(text).toContain('        api: openai-completions');
    expect(text).toContain('        baseURL: "http://127.0.0.1:4567/v1"');
    expect(text).toContain('          supportsDeveloperRole: false');
    expect(text).toContain('          maxTokensField: max_tokens');
    expect(text).toContain(`          - id: "${DEEPSEEK_MODEL_ALIAS}"`);
    expect(text).toContain('              low: low');
    expect(text).toContain('              medium: medium');
    expect(text).toContain('              high: high');
    expect(text).toContain('- id: acp');
    expect(text).toContain('    provider: agentgo');
    expect(text).toContain(`    model: "${DEEPSEEK_MODEL_ALIAS}"`);
    expect(text).not.toContain(context.token);
  });

  it('使用固定 alias 并生成不透明的 model config option 值', async () => {
    const definition = deepseekDefinition();
    const context = await gatewayContext();
    expect(
      definition.gateway?.modelAlias?.({ providerId: 'a/b', modelId: 'm:n' }),
    ).toBe(DEEPSEEK_MODEL_ALIAS);

    const hook = definition.acpConfig?.model;
    const modelRef = { providerId: 'deepseek', modelId: 'deepseek-flash' };
    expect(
      hook?.value({ route: 'gateway', modelRef, effort: 'medium', gateway: context }),
    ).toBe(JSON.stringify(['agentgo', DEEPSEEK_MODEL_ALIAS]));
    expect(hook?.value({ route: 'native', modelRef, effort: 'medium' })).toBeUndefined();
    expect(
      definition.acpConfig?.effort?.value({ route: 'gateway', modelRef, effort: 'high', gateway: context }),
    ).toBe('high');
    expect(definition.acpConfig?.effort?.optional).toBe(true);
  });
});

describe('[multi-agent-adapters/kimi-gateway-config] 写入网关 provider 与模型', () => {
  it('写出默认模型、agentgo provider、/v1 Base URL 与 api_key_env，不落盘令牌', async () => {
    const definition = kimiDefinition();
    const dir = await mkdtemp(join(tmpdir(), 'agentgo-kimi-'));
    dirs.push(dir);
    const context: CliGatewayContext = {
      url: 'http://127.0.0.1:4567/',
      token: 'gateway-token-sentinel',
      providerId: 'deepseek',
      modelId: 'deepseek-flash',
      alias: 'deepseek-flash',
      sessionId: 'session-kimi',
      dir,
    };

    await definition.gateway?.prepare?.(context);

    const text = await readFile(kimiConfigPath(dir), 'utf8');
    expect(text).toContain('default_model = "deepseek-flash"');
    expect(text).toContain('[providers.agentgo]');
    expect(text).toContain('type = "openai"');
    expect(text).toContain('base_url = "http://127.0.0.1:4567/v1"');
    expect(text).toContain('api_key_env = "KIMI_API_KEY"');
    expect(text).toContain('[models."deepseek-flash"]');
    expect(text).toContain('provider = "agentgo"');
    expect(text).toContain('model = "deepseek-flash"');
    expect(text).toContain('max_context_size = 1000000');
    expect(text).not.toContain(context.token);
  });
});

describe('[multi-agent-adapters/kimi-gateway-env] 注入隔离环境', () => {
  it('设置 KIMI_CODE_HOME 与短期令牌，并清理上游凭据变量', () => {
    const definition = kimiDefinition();
    const context: CliGatewayContext = {
      url: 'http://127.0.0.1:4567/',
      token: 'gateway-token-sentinel',
      providerId: 'deepseek',
      modelId: 'deepseek-flash',
      alias: 'deepseek-flash',
      sessionId: 'session-kimi',
      dir: '/tmp/agentgo-kimi-env',
    };
    expect(definition.gateway?.env(context)).toEqual({
      KIMI_BASE_URL: 'http://127.0.0.1:4567/v1',
      KIMI_API_KEY: context.token,
      KIMI_CODE_HOME: context.dir,
    });
    expect(definition.gateway?.scrubEnv).toContain('MOONSHOT_API_KEY');
  });
});

describe('[multi-agent-adapters/deepseek-gateway-env] 注入隔离环境', () => {
  it('设置 DSH_HOME 与短期令牌，并清理上游凭据变量', async () => {
    const definition = deepseekDefinition();
    const context = await gatewayContext();
    expect(definition.gateway?.env(context)).toEqual({
      DSH_HOME: context.dir,
      [DEEPSEEK_GATEWAY_TOKEN_ENV]: context.token,
    });
    expect(definition.gateway?.scrubEnv).toEqual(
      expect.arrayContaining([
        'DEEPSEEK_API_KEY',
        'DEEPSEEK_BASE_URL',
        'OPENAI_API_KEY',
        'ANTHROPIC_API_KEY',
      ]),
    );
    expect(definition.gateway?.scrubEnv).not.toContain('DSH_HOME');
  });
});

describe('[multi-agent-adapters/native-direct-endpoint] native 环境清理', () => {
  it('各官方 CLI 声明端点覆盖清理变量', () => {
    const expected: Record<string, string[]> = {
      gemini: ['GOOGLE_GEMINI_BASE_URL', 'AGENTGO_GATEWAY_TOKEN'],
      qwen: ['OPENAI_BASE_URL', 'OPENAI_API_BASE'],
      kimi: ['KIMI_BASE_URL', 'KIMI_CODE_BASE_URL'],
      deepseek: ['DEEPSEEK_BASE_URL', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'],
      opencode: ['OPENCODE_CONFIG_CONTENT', 'OPENAI_BASE_URL'],
    };
    for (const [id, keys] of Object.entries(expected)) {
      const definition = CLI_AGENT_DEFINITIONS.find((candidate) => candidate.id === id);
      expect(definition).toBeDefined();
      for (const key of keys) {
        expect(definition?.nativeScrubEnv).toContain(key);
      }
    }
  });
});
