import { join } from 'node:path';
import type {
  AgentDescriptor,
  AgentInboundProtocol,
  AgentSwitchMode,
  EffortLevel,
  GatewayTurnInfo,
  ModelRef,
} from '@agentgo/provider';

export interface CliGatewayContext {
  url: string;
  token: string;
  providerId: string;
  modelId: string;
  /** Gateway model alias: agentgo/<providerId>/<modelId>. */
  alias: string;
  sessionId: string;
  /** Per-session isolated configuration directory. */
  dir: string;
}

export interface CliGatewayConfig {
  /** Environment variables that point the CLI at the embedded gateway. */
  env(input: CliGatewayContext): Record<string, string>;
  /** Additional upstream variables to remove in gateway mode. */
  scrubEnv?: string[];
  /** Optional per-session config file/setup hook. */
  prepare?(input: CliGatewayContext): Promise<void>;
  /**
   * Model string exposed to the CLI. The gateway routes from the turn
   * snapshot, so this only needs to satisfy the CLI's own validation.
   */
  modelAlias?(input: { providerId: string; modelId: string }): string;
}

export interface CliAgentDefinition {
  id: string;
  name: string;
  packageName: string;
  binary: string;
  provider: string;
  inboundProtocol: AgentInboundProtocol;
  switchMode: AgentSwitchMode;
  capabilities: AgentDescriptor['capabilities'];
  modes?: AgentDescriptor['modes'];
  gateway?: CliGatewayConfig;
  /**
   * Commands the CLI intercepts locally in this transport and that discard
   * the conversation context. Daemon uses this to skip context transfer and
   * advance the native ledger after a completed reset. Only declare verified
   * commands; names never include the leading slash.
   */
  resetCommands?: readonly string[];
  /**
   * Commands the CLI handles over ACP whose context compaction continues in
   * the background after the prompt resolves. The adapter holds the command
   * turn open until the CLI writes a compaction record, bounded by
   * `settleTimeoutMs`; automatic compaction uses the same record watcher.
   */
  compaction?: {
    commands: readonly string[];
    settleTimeoutMs?: number;
  };
  /**
   * Endpoint/credential override variables removed on the native route so the
   * official CLI uses its own login and default endpoint.
   */
  nativeScrubEnv?: string[];
  acpConfig?: CliAcpConfigHooks;
}

export interface CliAcpConfigInput {
  route: 'native' | 'gateway';
  modelRef: ModelRef;
  effort: EffortLevel;
  /** Present only while the gateway route is active. */
  gateway?: CliGatewayContext;
}

export interface CliAcpConfigOptionHook {
  /** ACP session config option id advertised by the agent. */
  configId: string;
  /** Opaque ACP value to select; undefined skips this option. */
  value(input: CliAcpConfigInput): string | undefined;
  /** Native-route absence is tolerable when true; gateway absence is always tolerable. */
  optional?: boolean;
}

export interface CliAcpConfigHooks {
  model?: CliAcpConfigOptionHook;
  effort?: CliAcpConfigOptionHook;
}

export const DEEPSEEK_GATEWAY_ROUTE_ID = 'agentgo';
export const DEEPSEEK_GATEWAY_TOKEN_ENV = 'AGENTGO_GATEWAY_TOKEN';
/**
 * Stable model id for the dsh profile. The model gateway routes each turn from
 * the TurnSnapshot and rewrites the upstream model, so this id never changes;
 * keeping it stable lets dsh resume sessions after a model switch.
 */
export const DEEPSEEK_MODEL_ALIAS = 'agentgo-model';

export function deepseekProfilePath(dir: string): string {
  return join(dir, 'profiles', 'acp', 'cordis.patch.yml');
}

export function renderDeepseekProfilePatch(input: { baseUrl: string; alias: string }): string {
  return [
    '# Managed by agentgo. Rewritten on each gateway spawn; do not edit.',
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    `      ${DEEPSEEK_GATEWAY_ROUTE_ID}:`,
    `        apiKeyEnv: ${DEEPSEEK_GATEWAY_TOKEN_ENV}`,
    '        api: openai-completions',
    `        baseURL: ${JSON.stringify(input.baseUrl)}`,
    '        compat:',
    '          supportsDeveloperRole: false',
    '          maxTokensField: max_tokens',
    '        models:',
    `          - id: ${JSON.stringify(input.alias)}`,
    '            reasoningEfforts:',
    '              low: low',
    '              medium: medium',
    '              high: high',
    '- id: acp',
    '  config:',
    `    provider: ${DEEPSEEK_GATEWAY_ROUTE_ID}`,
    `    model: ${JSON.stringify(input.alias)}`,
    '',
  ].join('\n');
}

function geminiSettingsPath(dir: string): string {
  return join(dir, 'settings.json');
}

export function kimiConfigPath(dir: string): string {
  return join(dir, 'config.toml');
}

/**
 * Kimi 2.7+ ACP authenticates through its provider/model config before a
 * gateway session can start. Declare the embedded gateway as an
 * OpenAI-compatible provider and bind the gateway model alias to it; the
 * token itself stays in KIMI_API_KEY and is never written here.
 */
export function renderKimiGatewayConfig(input: {
  baseUrl: string;
  alias: string;
  modelId: string;
}): string {
  const alias = JSON.stringify(input.alias);
  return [
    '# Managed by agentgo. Rewritten on each gateway spawn; do not edit.',
    `default_model = ${alias}`,
    '',
    '[providers.agentgo]',
    'type = "openai"',
    `base_url = ${JSON.stringify(input.baseUrl)}`,
    'api_key_env = "KIMI_API_KEY"',
    '',
    `[models.${alias}]`,
    'provider = "agentgo"',
    `model = ${JSON.stringify(input.modelId)}`,
    // Kimi's auth readiness resolver rejects a model without a positive
    // context size; the gateway itself enforces the real model limits.
    'max_context_size = 1000000',
    '',
  ].join('\n');
}

export const CLI_AGENT_DEFINITIONS: CliAgentDefinition[] = [
  {
    id: 'gemini',
    name: 'Gemini CLI',
    packageName: '@google/gemini-cli',
    binary: 'gemini',
    provider: 'google',
    inboundProtocol: 'gemini_generate_content',
    switchMode: 'perTurn',
    capabilities: { toolCalling: true, vision: true, reasoning: true, modelSwitch: true },
    // Gemini's experimental ACP has no session/set_mode, so declaring modes
    // would advertise options the CLI cannot apply.
    nativeScrubEnv: [
      'GOOGLE_GEMINI_BASE_URL',
      'GEMINI_DEFAULT_AUTH_TYPE',
      'GEMINI_CLI_SYSTEM_SETTINGS_PATH',
      'AGENTGO_GATEWAY_TOKEN',
    ],
    gateway: {
      modelAlias: ({ providerId, modelId }) =>
        `agentgo-${providerId}-${modelId}`.replace(/[^A-Za-z0-9._-]/g, '-'),
      env: (input) => ({
        GOOGLE_GEMINI_BASE_URL: input.url,
        GEMINI_API_KEY: input.token,
        GEMINI_MODEL: input.alias,
        GEMINI_DEFAULT_AUTH_TYPE: 'gemini-api-key',
        GEMINI_CLI_SYSTEM_SETTINGS_PATH: geminiSettingsPath(input.dir),
      }),
      scrubEnv: [
        'GOOGLE_API_KEY',
        'GOOGLE_GENAI_USE_VERTEXAI',
        'GOOGLE_GENAI_USE_GCA',
        'GOOGLE_APPLICATION_CREDENTIALS',
        'GOOGLE_CLOUD_PROJECT',
        'GOOGLE_CLOUD_LOCATION',
        'GOOGLE_VERTEX_BASE_URL',
      ],
      async prepare(input) {
        const { mkdir, writeFile } = await import('node:fs/promises');
        await mkdir(input.dir, { recursive: true, mode: 0o700 });
        await writeFile(
          geminiSettingsPath(input.dir),
          JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } } }),
          { mode: 0o600 },
        );
      },
    },
  },
  {
    id: 'opencode',
    name: 'opencode',
    packageName: 'opencode-ai',
    binary: 'opencode',
    provider: 'openai',
    inboundProtocol: 'openai_chat',
    switchMode: 'restartResume',
    capabilities: { toolCalling: true, vision: false, reasoning: true, modelSwitch: true },
    modes: [{ id: 'build' }, { id: 'plan' }],
    nativeScrubEnv: [
      'OPENCODE_CONFIG_CONTENT',
      'OPENCODE_CONFIG',
      'OPENAI_BASE_URL',
      'OPENAI_API_BASE',
      'AGENTGO_GATEWAY_TOKEN',
    ],
    gateway: {
      modelAlias: ({ modelId }) => modelId,
      env: (input) => ({
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          $schema: 'https://opencode.ai/config.json',
          model: `agentgo/${input.alias}`,
          provider: {
            agentgo: {
              npm: '@ai-sdk/openai-compatible',
              name: 'agentgo',
              options: {
                baseURL: `${input.url.replace(/\/$/, '')}/v1`,
                apiKey: input.token,
              },
              models: { [input.alias]: { name: input.alias } },
            },
          },
        }),
        OPENCODE_CONFIG_DIR: input.dir,
      }),
      scrubEnv: ['OPENCODE_CONFIG'],
    },
  },
  {
    id: 'qwen',
    name: 'Qwen Code',
    packageName: '@qwen-code/qwen-code',
    binary: 'qwen',
    provider: 'qwen',
    inboundProtocol: 'openai_chat',
    switchMode: 'perTurn',
    capabilities: { toolCalling: true, vision: false, reasoning: true, modelSwitch: true },
    // Native Qwen ACP setMode ids; `yolo` is intentionally hidden.
    modes: [
      { id: 'default' },
      { id: 'plan' },
      { id: 'auto-edit' },
      { id: 'auto' },
    ],
    // Qwen's built-in clear command advertises acp mode and aliases reset/new.
    resetCommands: ['clear', 'reset', 'new'],
    nativeScrubEnv: [
      'OPENAI_BASE_URL',
      'OPENAI_API_BASE',
      'AGENTGO_GATEWAY_TOKEN',
    ],
    gateway: {
      env: (input) => ({
        OPENAI_BASE_URL: `${input.url.replace(/\/$/, '')}/v1`,
        OPENAI_API_KEY: input.token,
        OPENAI_MODEL: input.alias,
        QWEN_HOME: input.dir,
      }),
      scrubEnv: [
        'DASHSCOPE_API_KEY',
        'DASHSCOPE_BASE_URL',
        'QWEN_API_KEY',
        'QWEN_BASE_URL',
      ],
    },
  },
  {
    id: 'kimi',
    name: 'Kimi CLI',
    packageName: '@moonshot-ai/kimi-code',
    binary: 'kimi',
    provider: 'moonshot',
    inboundProtocol: 'openai_chat',
    switchMode: 'restartResume',
    capabilities: { toolCalling: true, vision: false, reasoning: true, modelSwitch: true },
    modes: [{ id: 'default' }, { id: 'plan' }, { id: 'auto' }],
    compaction: { commands: ['compact'], settleTimeoutMs: 120_000 },
    nativeScrubEnv: [
      'KIMI_BASE_URL',
      'KIMI_CODE_BASE_URL',
      'KIMI_CODE_OAUTH_HOST',
      'KIMI_OAUTH_HOST',
      'AGENTGO_GATEWAY_TOKEN',
    ],
    gateway: {
      env: (input) => ({
        KIMI_BASE_URL: `${input.url.replace(/\/$/, '')}/v1`,
        KIMI_API_KEY: input.token,
        KIMI_CODE_HOME: input.dir,
      }),
      scrubEnv: ['MOONSHOT_API_KEY'],
      async prepare(input) {
        const { mkdir, writeFile } = await import('node:fs/promises');
        await mkdir(input.dir, { recursive: true, mode: 0o700 });
        await writeFile(
          kimiConfigPath(input.dir),
          renderKimiGatewayConfig({
            baseUrl: `${input.url.replace(/\/$/, '')}/v1`,
            alias: input.alias,
            modelId: input.modelId,
          }),
          { mode: 0o600 },
        );
      },
    },
  },
  {
    id: 'deepseek',
    name: 'DeepSeek Harness',
    packageName: '@deepseek-ai/dsh',
    binary: 'dsh',
    provider: 'deepseek',
    inboundProtocol: 'openai_chat',
    switchMode: 'restartResume',
    capabilities: { toolCalling: true, vision: false, reasoning: true, modelSwitch: true },
    nativeScrubEnv: [
      'DEEPSEEK_BASE_URL',
      'DSH_BASE_URL',
      'OPENAI_BASE_URL',
      'OPENAI_API_BASE',
      'ANTHROPIC_BASE_URL',
      'ANTHROPIC_AUTH_TOKEN',
      'AGENTGO_GATEWAY_TOKEN',
    ],
    gateway: {
      modelAlias: () => DEEPSEEK_MODEL_ALIAS,
      env: (input) => ({
        DSH_HOME: input.dir,
        [DEEPSEEK_GATEWAY_TOKEN_ENV]: input.token,
      }),
      scrubEnv: [
        'DEEPSEEK_API_KEY',
        'DEEPSEEK_BASE_URL',
        'DEEPSEEK_MODEL',
        'DSH_API_KEY',
        'DSH_BASE_URL',
        'DSH_MODEL',
        'DSH_PROFILE',
        'OPENAI_API_KEY',
        'OPENAI_BASE_URL',
        'ANTHROPIC_API_KEY',
        'ANTHROPIC_BASE_URL',
      ],
      async prepare(input) {
        const { mkdir, writeFile } = await import('node:fs/promises');
        await mkdir(join(input.dir, 'profiles', 'acp'), { recursive: true, mode: 0o700 });
        await writeFile(
          deepseekProfilePath(input.dir),
          renderDeepseekProfilePatch({
            baseUrl: `${input.url.replace(/\/$/, '')}/v1`,
            alias: input.alias,
          }),
          { mode: 0o600 },
        );
      },
    },
    acpConfig: {
      model: {
        configId: 'model',
        value: ({ route, gateway }) =>
          route === 'gateway' && gateway !== undefined
            ? JSON.stringify([DEEPSEEK_GATEWAY_ROUTE_ID, gateway.alias])
            : undefined,
      },
      effort: {
        configId: 'reasoning_effort',
        value: ({ effort }) => effort,
        optional: true,
      },
    },
  },
];

export type { GatewayTurnInfo };
