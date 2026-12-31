import {
  ProviderRegistry,
  type AgentDescriptor,
  type PlanApprovalDescriptor,
} from '@agentgo/provider';
import { FakeGatewayProviderAdapter, FakeProviderAdapter } from '@agentgo/provider/testing';

export interface FakeProviderRegistryOptions {
  scriptPath: string;
  scenario?: string;
  agentIds?: readonly string[];
  env?: Record<string, string>;
  /** Keep the fake child alive after interrupt for restart-continuation tests. */
  keepAliveOnInterrupt?: boolean;
  modeSwitchError?: string;
  modelSwitchError?: string;
  /** Apply this plan-approval descriptor to every fake agent with a plan mode. */
  planApproval?: PlanApprovalDescriptor;
  planApprovalError?: string;
}

function modesFor(id: string): AgentDescriptor['modes'] {
  switch (id) {
    case 'fake-agent':
      return [{ id: 'default' }, { id: 'plan' }, { id: 'auto' }];
    case 'fake-agent-b':
      return [{ id: 'default' }, { id: 'plan' }];
    case 'codex':
      return [{ id: 'default' }, { id: 'plan' }];
    case 'fake-gateway-agent':
      return [{ id: 'default' }];
    default:
      return undefined;
  }
}

function descriptor(
  id: string,
  planApproval?: PlanApprovalDescriptor,
): AgentDescriptor {
  const inboundProtocol =
    id === 'codex'
      ? 'openai_responses'
      : id === 'fake-gateway-agent'
        ? 'anthropic_messages'
        : 'fake_jsonl';
  const modes = modesFor(id);
  const timing = id === 'fake-agent' ? 'live' : 'restart';
  return {
    id,
    name: id === 'fake-agent' ? 'Fake Agent' : id,
    version: '0.1.0',
    provider: id === 'codex' ? 'openai' : 'fake',
    inboundProtocol,
    switchMode: 'perTurn',
    execModeSwitch: timing,
    modelSwitchTiming: timing,
    capabilities: {
      toolCalling: true,
      vision: false,
      reasoning: false,
      modelSwitch: true,
      ...(id === 'fake-gateway-agent' ? {} : { steering: true }),
    },
    ...(modes === undefined ? {} : { modes }),
    gatewayRouting: id === 'codex' || id === 'fake-gateway-agent',
    ...(planApproval === undefined ? {} : { planApproval }),
  };
}

export function createFakeProviderRegistry(options: FakeProviderRegistryOptions): ProviderRegistry {
  const ids = options.agentIds ?? [
    'fake-agent',
    'fake-agent-b',
    'fake-agent-no-modes',
    'codex',
    'fake-gateway-agent',
  ];
  const registry = new ProviderRegistry();
  for (const id of ids) {
    const modes = modesFor(id);
    const planApproval =
      options.planApproval !== undefined &&
      modes?.some((mode) => mode.id === 'plan') === true
        ? options.planApproval
        : undefined;
    registry.register(descriptor(id, planApproval), () => {
      if (id === 'fake-gateway-agent') return new FakeGatewayProviderAdapter();
      return new FakeProviderAdapter({
        agentId: id,
        scriptPath: options.scriptPath,
        ...(options.scenario === undefined ? {} : { scenario: options.scenario }),
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(modes === undefined ? {} : { modes }),
        ...(options.keepAliveOnInterrupt === true
          ? { keepAliveOnInterrupt: true }
          : {}),
        ...(options.modeSwitchError === undefined
          ? {}
          : { modeSwitchError: options.modeSwitchError }),
        ...(options.modelSwitchError === undefined
          ? {}
          : { modelSwitchError: options.modelSwitchError }),
        ...(planApproval === undefined ? {} : { planApproval }),
        ...(options.planApprovalError === undefined
          ? {}
          : { planApprovalError: options.planApprovalError }),
        ...(id === 'fake-agent'
          ? { execModeSwitch: 'live' as const, modelSwitchTiming: 'live' as const }
          : {}),
      });
    });
  }
  return registry;
}
