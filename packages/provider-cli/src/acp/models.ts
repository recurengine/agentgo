import type {
  AgentModelCatalog,
  AgentModelEntry,
  EffortLevel,
} from '@agentgo/provider';
import type { AcpAgentDefinition } from './defs.js';
import { AcpStdioPeer } from './jsonrpc.js';
import type {
  AcpCapabilityFlag,
  AcpConfigOption,
  AcpInitializeResult,
  AcpModelInfo,
  AcpSessionResult,
} from './protocol.js';

const EFFORTS: readonly EffortLevel[] = ['low', 'medium', 'high'];

export interface AcpModelProbeOptions {
  env?: NodeJS.ProcessEnv;
  command?: string;
  args?: string[];
  cwd?: string;
  home?: string;
  timeout?: number;
}

/** ACP agents advertise optional capabilities as `true` or an object. */
function capabilityEnabled(value: AcpCapabilityFlag | undefined): boolean {
  return value === true || (typeof value === 'object' && value !== null);
}

/**
 * Some ACP CLIs encode a model selection as a JSON tuple (for example
 * `["provider","model"]`). The user-facing and TurnSnapshot id is the model
 * part; the adapter maps it back to the raw config value when applying it.
 */
export function normalizeAcpModelValue(value: string): string {
  const trimmed = value.trim();
  if (!trimmed.startsWith('[')) return trimmed;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed) && parsed.length > 0) {
      const last = parsed[parsed.length - 1];
      if (typeof last === 'string' && last.trim().length > 0) return last.trim();
    }
  } catch {
    // Not a tuple; keep the original value.
  }
  return trimmed;
}

function modelIdOf(info: AcpModelInfo): string | null {
  const raw = info.modelId ?? info.value;
  if (typeof raw !== 'string' || raw.trim().length === 0) return null;
  return normalizeAcpModelValue(raw);
}

function advertisedModelIds(session: AcpSessionResult): string[] {
  const ids: string[] = [];
  for (const info of session.models?.availableModels ?? []) {
    const id = modelIdOf(info);
    if (id !== null && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function modelConfigOption(options: readonly AcpConfigOption[]): AcpConfigOption | undefined {
  return options.find((option) => option.id === 'model' || option.category === 'model');
}

function configModelIds(options: readonly AcpConfigOption[]): string[] {
  const option = modelConfigOption(options);
  if (option === undefined) return [];
  const ids: string[] = [];
  for (const entry of option.options ?? []) {
    if (typeof entry.value === 'string' && entry.value.length > 0) {
      ids.push(normalizeAcpModelValue(entry.value));
    }
    for (const nested of entry.options ?? []) {
      if (typeof nested.value === 'string' && nested.value.length > 0) {
        ids.push(normalizeAcpModelValue(nested.value));
      }
    }
  }
  return [...new Set(ids)];
}

function pickDefaultModelId(
  models: string[],
  current: string | undefined,
): string | undefined {
  if (current !== undefined && current.length > 0 && current !== 'default') {
    // `availableModels` is not guaranteed to include the current model.
    if (!models.includes(current)) models.unshift(current);
    return current;
  }
  return models[0];
}

/**
 * Read the model state an ACP CLI advertises on `session/new`. ACP exposes
 * the list as an unstable field; fall back to a `model` config option and,
 * finally, to "not advertised" so the Daemon keeps its static snapshot.
 */
export async function listAcpModels(
  definition: AcpAgentDefinition,
  options: AcpModelProbeOptions = {},
): Promise<AgentModelCatalog> {
  const env: NodeJS.ProcessEnv = { ...(options.env ?? process.env) };
  for (const key of definition.nativeScrubEnv ?? []) delete env[key];
  const command = options.command ?? definition.binary;
  const args = options.args ?? definition.acpArgs;
  const cwd = options.cwd ?? options.home ?? process.cwd();
  const timeout = options.timeout ?? 10_000;
  const peer = new AcpStdioPeer({
    command,
    args,
    cwd,
    env,
    onNotification: () => undefined,
    onServerRequest: async () => ({}),
  });
  try {
    await peer.start();
    const initialized = (await peer.request(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: 'agentgo', version: '1.0.0' },
      },
      timeout,
    )) as AcpInitializeResult;
    const session = (await peer.request(
      'session/new',
      { cwd, mcpServers: [] },
      timeout,
    )) as AcpSessionResult;
    const sessionId = session.sessionId;
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      return { models: [], state: 'error', code: 'session_missing_id' };
    }

    const advertised = advertisedModelIds(session);
    const configured = configModelIds(session.configOptions ?? []);
    const ids = advertised.length > 0 ? advertised : configured;
    const rawCurrent = session.models?.currentModelId;
    const current =
      typeof rawCurrent === 'string' && rawCurrent.length > 0
        ? normalizeAcpModelValue(rawCurrent)
        : undefined;
    const defaultModelId = pickDefaultModelId(ids, current);

    let switchSupported = false;
    if (ids.length > 0 && defaultModelId !== undefined) {
      try {
        await peer.request(
          'session/set_model',
          { sessionId, modelId: defaultModelId },
          Math.min(timeout, 5_000),
        );
        switchSupported = true;
      } catch {
        // Method absent or rejected; a model config option can still switch.
      }
      if (configured.length > 0) switchSupported = true;
    }

    if (capabilityEnabled(initialized.agentCapabilities?.sessionCapabilities?.close)) {
      try {
        await peer.request('session/close', { sessionId }, 2_000);
      } catch {
        // Best-effort cleanup; the probe peer is closed below regardless.
      }
    }

    if (ids.length === 0) {
      return {
        models: [],
        state: 'unsupported',
        code: 'models_not_advertised',
      };
    }
    const models: AgentModelEntry[] = ids.map((modelId) => ({
      modelId,
      contextWindow: 200_000,
      effortLevels: [...EFFORTS],
      vision: definition.capabilities.vision,
      reasoning: definition.capabilities.reasoning,
      toolCalling: definition.capabilities.toolCalling,
    }));
    return {
      models,
      state: 'ready',
      switchSupported,
      ...(defaultModelId === undefined ? {} : { defaultModelId }),
    };
  } catch (error) {
    return {
      models: [],
      state: 'error',
      code: 'model_probe_failed',
      detail: error instanceof Error ? error.message : 'ACP model probe failed',
    };
  } finally {
    await peer.close().catch(() => undefined);
  }
}
