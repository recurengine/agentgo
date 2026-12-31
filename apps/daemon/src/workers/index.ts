import {
  ProviderRegistry,
  type PlanApprovalDescriptor,
} from '@agentgo/provider';
import { createFakeProviderRegistry } from '@agentgo/agent-runtime/testing';
import type { ClaudeProviderAdapterOptions } from '@agentgo/provider-claude';
import { findSpawnableClaudeBinary } from '../agents/binary.js';

export interface WorkerEnvironment {
  fakeAgentScript: string | undefined;
  fakeAgentScenario: string | undefined;
  home: string;
  baseEnv?: NodeJS.ProcessEnv;
}

/**
 * Claude Agent SDK 在打包后的 daemon 中无法自行解析原生 CLI，必须显式传入本机
 * 安装的 Claude Code 可执行文件；找不到时保持不传，让 SDK 走受管二进制兜底。
 */
export function claudeProviderOptions(env: WorkerEnvironment): ClaudeProviderAdapterOptions {
  const executable = findSpawnableClaudeBinary(env.baseEnv ?? process.env);
  return {
    home: env.home,
    ...(env.baseEnv === undefined ? {} : { baseEnv: env.baseEnv }),
    ...(executable === null ? {} : { claudeExecutable: executable }),
  };
}

function fakePlanApproval(placement: string | undefined): PlanApprovalDescriptor | undefined {
  if (placement === 'in_turn') {
    return {
      placement: 'in_turn',
      options: [
        { id: 'auto', kind: 'approve', targetMode: 'auto' },
        { id: 'manual', kind: 'approve', targetMode: 'default' },
        { id: 'feedback', kind: 'feedback' },
      ],
    };
  }
  if (placement === 'post_turn') {
    return {
      placement: 'post_turn',
      options: [
        { id: 'implement', kind: 'approve', targetMode: 'default' },
        {
          id: 'implement_fresh',
          kind: 'approve',
          targetMode: 'default',
          freshContext: true,
          showContextUsage: true,
        },
        { id: 'stay', kind: 'reject' },
      ],
      implementPrompt: 'Implement the plan.',
      freshContextPreamble: 'Implement the following plan with a fresh context:',
    };
  }
  return undefined;
}

export async function createProviderRegistry(
  env: WorkerEnvironment,
): Promise<ProviderRegistry> {
  if (env.fakeAgentScript !== undefined && env.fakeAgentScript.length > 0) {
    const fakeAgentEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(env.baseEnv ?? {})) {
      if (key.startsWith('FAKE_AGENT_') && value !== undefined) fakeAgentEnv[key] = value;
    }
    return createFakeProviderRegistry({
      scriptPath: env.fakeAgentScript,
      ...(env.fakeAgentScenario === undefined ? {} : { scenario: env.fakeAgentScenario }),
      ...(Object.keys(fakeAgentEnv).length === 0 ? {} : { env: fakeAgentEnv }),
      ...(env.fakeAgentScenario === 'restartable' ||
      env.baseEnv?.FAKE_AGENT_KEEP_ALIVE === '1'
        ? { keepAliveOnInterrupt: true }
        : {}),
      ...(env.baseEnv?.FAKE_AGENT_SWITCH_MODE_ERROR === undefined
        ? {}
        : { modeSwitchError: env.baseEnv.FAKE_AGENT_SWITCH_MODE_ERROR }),
      ...(env.baseEnv?.FAKE_AGENT_SWITCH_MODEL_ERROR === undefined
        ? {}
        : { modelSwitchError: env.baseEnv.FAKE_AGENT_SWITCH_MODEL_ERROR }),
      ...(fakePlanApproval(env.baseEnv?.FAKE_AGENT_PLAN) === undefined
        ? {}
        : { planApproval: fakePlanApproval(env.baseEnv?.FAKE_AGENT_PLAN)! }),
      ...(env.baseEnv?.FAKE_AGENT_PLAN_ERROR === undefined
        ? {}
        : { planApprovalError: env.baseEnv.FAKE_AGENT_PLAN_ERROR }),
    });
  }
  if (env.baseEnv?.AGENTGO_REAL_AGENTS === '0') return new ProviderRegistry();
  const { ClaudeProviderAdapter } = await import('@agentgo/provider-claude');
  const { CodexProviderAdapter } = await import('@agentgo/provider-codex');
  const { AcpAgentAdapter, ACP_AGENT_DEFINITIONS } = await import('@agentgo/provider-cli');
  const registry = new ProviderRegistry();
  const claudeDescriptor = new ClaudeProviderAdapter({
    home: env.home,
    ...(env.baseEnv === undefined ? {} : { baseEnv: env.baseEnv }),
  }).describe();
  registry.register(claudeDescriptor, () => {
    return new ClaudeProviderAdapter(claudeProviderOptions(env));
  });
  const codexDescriptor = new CodexProviderAdapter({
    home: env.home,
    ...(env.baseEnv === undefined ? {} : { baseEnv: env.baseEnv }),
  }).describe();
  registry.register(codexDescriptor, () => {
    return new CodexProviderAdapter({
      home: env.home,
      ...(env.baseEnv === undefined ? {} : { baseEnv: env.baseEnv }),
    });
  });
  for (const definition of ACP_AGENT_DEFINITIONS) {
    const adapter = new AcpAgentAdapter({
      definition,
      home: env.home,
      ...(env.baseEnv === undefined ? {} : { baseEnv: env.baseEnv }),
    });
    registry.register(adapter.describe(), () => {
      return new AcpAgentAdapter({
        definition,
        home: env.home,
        ...(env.baseEnv === undefined ? {} : { baseEnv: env.baseEnv }),
      });
    });
  }
  return registry;
}
