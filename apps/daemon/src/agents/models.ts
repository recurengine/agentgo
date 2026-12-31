import { createInflightCache } from '@agentgo/core/async';
import type { AgentModelCatalog } from '@agentgo/provider';
import { listClaudeModels } from '@agentgo/provider-claude';
import { listCodexModels } from '@agentgo/provider-codex';
import { acpDefinition, listAcpModels } from '@agentgo/provider-cli';
import { findAgentBinary, findSpawnableClaudeBinary } from './binary.js';
import { officialProviderForAgent } from './catalog.js';

export interface AgentModelProbe {
  modelsFor(
    agentId: string,
    options?: { refresh?: boolean },
  ): Promise<AgentModelCatalog>;
  invalidate(agentId?: string): void;
}

export interface AgentModelProbePorts {
  probeCodex(input: {
    agentId: string;
    env: NodeJS.ProcessEnv;
    home: string;
    timeout: number;
  }): Promise<AgentModelCatalog>;
  probeClaude(input: {
    agentId: string;
    env: NodeJS.ProcessEnv;
    home: string;
    timeout: number;
  }): Promise<AgentModelCatalog>;
  probeAcp(input: {
    agentId: string;
    env: NodeJS.ProcessEnv;
    home: string;
    timeout: number;
  }): Promise<AgentModelCatalog>;
  now(): number;
}

export interface AgentModelProbeOptions {
  env: NodeJS.ProcessEnv;
  home?: string;
  /** Successful discovery stays cached this long. */
  ttl?: number;
  /** Failures are retried sooner so login/CLI upgrades recover quickly. */
  failureTtl?: number;
  timeout?: number;
  ports?: Partial<AgentModelProbePorts>;
}

interface CacheEntry {
  catalog: AgentModelCatalog;
  at: number;
}

function nonEmpty(value: string | undefined): boolean {
  return value !== undefined && value.trim().length > 0;
}

function disabled(env: NodeJS.ProcessEnv): boolean {
  if (env.AGENTGO_MODEL_PROBE === 'off') return true;
  if (nonEmpty(env.AGENTGO_FAKE_AGENT)) return true;
  return env.AGENTGO_REAL_AGENTS === '0';
}

function unsupported(code: string): AgentModelCatalog {
  return { models: [], state: 'unsupported', code };
}

function failed(error: unknown): AgentModelCatalog {
  return {
    models: [],
    state: 'error',
    code: 'model_probe_failed',
    detail: error instanceof Error ? error.message : 'agent model probe failed',
  };
}

function missingBinary(): AgentModelCatalog {
  return { models: [], state: 'unavailable', code: 'agent_not_installed' };
}

/** Which CLI owns the official catalog for an Agent (skip synthetic mappings). */
function probeSource(agentId: string): 'codex' | 'claude' | 'acp' | null {
  if (agentId.startsWith('fake')) return null;
  if (agentId === 'claude') return 'claude';
  if (agentId.startsWith('codex')) return 'codex';
  // opencode has no vendor of its own and keeps the static OpenAI mapping.
  if (agentId === 'opencode') return null;
  return acpDefinition(agentId) === undefined ? null : 'acp';
}

function defaultPorts(): AgentModelProbePorts {
  return {
    async probeCodex(input) {
      const binary = findAgentBinary('codex', input.env);
      if (binary === null) return missingBinary();
      return listCodexModels({
        env: input.env,
        command: binary,
        home: input.home,
        timeout: input.timeout,
      });
    },
    async probeClaude(input) {
      const binary = findSpawnableClaudeBinary(input.env);
      if (binary === null) return missingBinary();
      return listClaudeModels({
        env: input.env,
        home: input.home,
        claudeExecutable: binary,
        timeout: input.timeout,
      });
    },
    async probeAcp(input) {
      const definition = acpDefinition(input.agentId);
      if (definition === undefined) return unsupported('unsupported_agent');
      const binary = findAgentBinary(definition.binary, input.env);
      if (binary === null) return missingBinary();
      return listAcpModels(definition, {
        env: input.env,
        command: binary,
        home: input.home,
        cwd: input.home,
        timeout: input.timeout,
      });
    },
    now: () => Date.now(),
  };
}

function cacheKey(agentId: string): string {
  // Agents without a discoverable source (fake, opencode) keep their own key:
  // otherwise opencode's unsupported result would shadow Codex's OpenAI
  // catalog for the same provider.
  if (probeSource(agentId) === null) return agentId;
  return officialProviderForAgent(agentId) ?? agentId;
}

/**
 * Per-agent official model catalog probe. Mirrors the login probe: TTL
 * cache, in-flight dedupe, and a hard off-switch for fake/test environments
 * so unit tests never spawn real CLIs.
 */
export function createAgentModelProbe(
  options: AgentModelProbeOptions,
): AgentModelProbe {
  const env = options.env;
  const home = options.home ?? env.HOME ?? process.cwd();
  const ttl = options.ttl ?? 10 * 60_000;
  const failureTtl = options.failureTtl ?? 60_000;
  const timeout = options.timeout ?? 10_000;
  const ports: AgentModelProbePorts = {
    ...defaultPorts(),
    ...options.ports,
  };
  const cache = new Map<string, CacheEntry>();
  const inflight = createInflightCache<string, AgentModelCatalog>();
  const isDisabled = disabled(env);

  async function probe(agentId: string): Promise<AgentModelCatalog> {
    try {
      switch (probeSource(agentId)) {
        case 'codex':
          return await ports.probeCodex({ agentId, env, home, timeout });
        case 'claude':
          return await ports.probeClaude({ agentId, env, home, timeout });
        case 'acp':
          return await ports.probeAcp({ agentId, env, home, timeout });
        default:
          return unsupported('unsupported_agent');
      }
    } catch (error) {
      return failed(error);
    }
  }

  function fresh(entry: CacheEntry): boolean {
    const cacheTtl = entry.catalog.state === 'ready' ? ttl : failureTtl;
    return ports.now() - entry.at < cacheTtl;
  }

  return {
    async modelsFor(agentId, probeOptions = {}) {
      if (isDisabled) return unsupported('probe_disabled');
      const key = cacheKey(agentId);
      if (probeOptions.refresh === true) cache.delete(key);
      const cached = cache.get(key);
      if (cached !== undefined && fresh(cached)) return cached.catalog;
      const pending = inflight.get(key);
      if (pending !== undefined) return pending;
      return inflight.run(key, () =>
        probe(agentId).then((catalog) => {
          cache.set(key, { catalog, at: ports.now() });
          return catalog;
        }),
      );
    },
    invalidate(agentId) {
      if (agentId === undefined) {
        cache.clear();
        return;
      }
      cache.delete(cacheKey(agentId));
    },
  };
}
