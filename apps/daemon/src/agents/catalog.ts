import type { AgentModelCatalog } from '@agentgo/provider';

export interface KnownAgent {
  id: string;
  name: string;
  packageName: string;
  binary: string;
  inboundProtocol: string;
  switchMode: string;
  capabilities: {
    toolCalling: boolean;
    vision: boolean;
    reasoning: boolean;
    modelSwitch: boolean;
    steering?: boolean;
  };
  officialProviderId: string;
  gatewayRouting: boolean;
}

export const KNOWN_AGENTS: KnownAgent[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    packageName: '@anthropic-ai/claude-code',
    binary: 'claude',
    inboundProtocol: 'anthropic_messages',
    switchMode: 'perTurn',
    capabilities: {
      toolCalling: true,
      vision: true,
      reasoning: true,
      modelSwitch: true,
      steering: true,
    },
    gatewayRouting: true,
    officialProviderId: 'anthropic',
  },
  {
    id: 'codex',
    name: 'Codex',
    packageName: '@openai/codex',
    binary: 'codex',
    inboundProtocol: 'openai_responses',
    switchMode: 'perTurn',
    capabilities: {
      toolCalling: true,
      vision: true,
      reasoning: true,
      modelSwitch: true,
      steering: true,
    },
    gatewayRouting: true,
    officialProviderId: 'openai',
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    packageName: '@google/gemini-cli',
    binary: 'gemini',
    inboundProtocol: 'gemini_generate_content',
    switchMode: 'perTurn',
    capabilities: { toolCalling: true, vision: true, reasoning: true, modelSwitch: true },
    gatewayRouting: true,
    officialProviderId: 'gemini',
  },
  {
    id: 'opencode',
    name: 'opencode',
    packageName: 'opencode-ai',
    binary: 'opencode',
    inboundProtocol: 'openai_chat',
    switchMode: 'restartResume',
    capabilities: { toolCalling: true, vision: false, reasoning: true, modelSwitch: true },
    gatewayRouting: true,
    officialProviderId: 'openai',
  },
  {
    id: 'qwen',
    name: 'Qwen Code',
    packageName: '@qwen-code/qwen-code',
    binary: 'qwen',
    inboundProtocol: 'openai_chat',
    switchMode: 'perTurn',
    capabilities: { toolCalling: true, vision: false, reasoning: true, modelSwitch: true },
    gatewayRouting: true,
    officialProviderId: 'qwen',
  },
  {
    id: 'kimi',
    name: 'Kimi CLI',
    packageName: '@moonshot-ai/kimi-code',
    binary: 'kimi',
    inboundProtocol: 'openai_chat',
    switchMode: 'restartResume',
    capabilities: { toolCalling: true, vision: false, reasoning: true, modelSwitch: true },
    gatewayRouting: true,
    officialProviderId: 'kimi',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek Harness',
    packageName: '@deepseek-ai/dsh',
    binary: 'dsh',
    inboundProtocol: 'openai_chat',
    switchMode: 'restartResume',
    capabilities: { toolCalling: true, vision: false, reasoning: true, modelSwitch: true },
    gatewayRouting: true,
    officialProviderId: 'deepseek',
  },
];

export function knownAgent(id: string): KnownAgent | null {
  return KNOWN_AGENTS.find((agent) => agent.id === id) ?? null;
}

/**
 * 当前 Agent CLI 对应的官方模型供应商。
 * fake* 是测试 harness 的 Agent，使用内置 fake 供应商。
 * codex* 兼容未来的 Codex 变体；opencode 没有自身厂商，沿用既有 OpenAI 默认。
 */
export function officialProviderForAgent(agentId: string | undefined): string | undefined {
  if (agentId === undefined || agentId.length === 0) return undefined;
  if (agentId.startsWith('fake')) return 'fake';
  if (agentId.startsWith('codex')) return 'openai';
  return knownAgent(agentId)?.officialProviderId;
}

/**
 * Whether this Agent's official catalog is discovered from its own CLI.
 * Synthetic mappings (fake, opencode's shared OpenAI default) keep the static
 * snapshot so one CLI's catalog never masquerades as another Agent's.
 */
export function agentUsesOfficialCatalog(agentId: string | undefined): boolean {
  if (agentId === undefined || agentId.length === 0) return false;
  if (agentId.startsWith('fake') || agentId === 'opencode') return false;
  return agentId === 'claude' || agentId.startsWith('codex') || knownAgent(agentId) !== null;
}

/**
 * Native model ids each Agent can actually select through its own CLI.
 *
 * Claude and Codex accept an explicit model flag, so all builtin official
 * models are selectable. ACP CLIs expose the models their `session/new`
 * advertises; when the CLI can switch models natively every advertised id is
 * selectable, otherwise only the current/default model is. `default` stays
 * allowed for sessions persisted before discovery existed.
 */
export function nativeModelIdsForAgent(
  agentId: string | undefined,
  catalog?: AgentModelCatalog,
): readonly string[] | undefined {
  if (agentId === undefined || agentId.length === 0) return undefined;
  if (agentId.startsWith('fake') || agentId === 'claude' || agentId.startsWith('codex')) {
    return undefined;
  }
  // opencode has no vendor of its own; it keeps the static default until a
  // dedicated provider mapping exists.
  if (agentId === 'opencode') return ['default'];
  if (knownAgent(agentId) !== null) {
    if (catalog !== undefined && catalog.state === 'ready' && catalog.models.length > 0) {
      const ids = catalog.models.map((model) => model.modelId);
      if (catalog.switchSupported === true) return [...ids, 'default'];
      const current = catalog.defaultModelId;
      return current === undefined ? ['default'] : [current, 'default'];
    }
    return ['default'];
  }
  return undefined;
}
