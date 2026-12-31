import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type {
  AgentModelCatalog,
  AgentModelEntry,
  EffortLevel,
} from '@agentgo/provider';
import type { ModelInfo } from '@anthropic-ai/claude-agent-sdk';
import { buildClaudeEnv } from './env.js';

const EFFORTS: readonly EffortLevel[] = ['low', 'medium', 'high'];

export interface ClaudeModelQuery {
  supportedModels(): Promise<readonly ModelInfo[]>;
  close(): void;
}

export interface ClaudeModelProbeOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  claudeExecutable?: string;
  cwd?: string;
  timeout?: number;
  /** Test seam: start (or fake) the SDK query used for discovery. */
  startQuery?: (input: {
    env: NodeJS.ProcessEnv;
    cwd: string;
  }) => ClaudeModelQuery;
}

function envRecord(env: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}

/**
 * A never-yielding streaming prompt keeps the child process initialized
 * without sending a user turn. `close()` terminates it once discovery ends.
 */
function idlePrompt(): AsyncIterable<SDKUserMessage> {
  return {
    [Symbol.asyncIterator]() {
      return {
        next(): Promise<IteratorResult<SDKUserMessage>> {
          return new Promise(() => undefined);
        },
      };
    },
  };
}

function defaultStartQuery(input: {
  env: NodeJS.ProcessEnv;
  cwd: string;
  claudeExecutable?: string;
}): ClaudeModelQuery {
  const stream = query({
    prompt: idlePrompt(),
    options: {
      cwd: input.cwd,
      env: envRecord(input.env),
      settingSources: [],
      persistSession: false,
      ...(input.claudeExecutable === undefined
        ? {}
        : { pathToClaudeCodeExecutable: input.claudeExecutable }),
    },
  });
  return stream as unknown as ClaudeModelQuery;
}

function effortsOf(info: ModelInfo): EffortLevel[] {
  const levels = info.supportedEffortLevels;
  if (!Array.isArray(levels) || levels.length === 0) return [...EFFORTS];
  const found = new Set<EffortLevel>();
  for (const level of levels) {
    if (level === 'low' || level === 'medium' || level === 'high') found.add(level);
  }
  return found.size === 0 ? [...EFFORTS] : EFFORTS.filter((effort) => found.has(effort));
}

/**
 * Normalize the SDK model list: keep concrete selectable values, drop the
 * literal `default` alias (its resolved model, when present, becomes the
 * default), and clamp effort levels to the Daemon's vocabulary.
 */
export function normalizeClaudeModels(infos: readonly ModelInfo[]): {
  models: AgentModelEntry[];
  defaultModelId?: string;
} {
  const models: AgentModelEntry[] = [];
  const seen = new Set<string>();
  let resolvedDefault: string | undefined;
  for (const info of infos) {
    const value = typeof info.value === 'string' ? info.value.trim() : '';
    if (value.length === 0) continue;
    if (value === 'default') {
      if (typeof info.resolvedModel === 'string' && info.resolvedModel.trim().length > 0) {
        resolvedDefault = info.resolvedModel.trim();
      }
      continue;
    }
    if (seen.has(value)) continue;
    seen.add(value);
    models.push({
      modelId: value,
      contextWindow: 200_000,
      effortLevels: effortsOf(info),
      vision: true,
      reasoning: true,
      toolCalling: true,
    });
  }
  const defaultModelId =
    resolvedDefault !== undefined && seen.has(resolvedDefault)
      ? resolvedDefault
      : models[0]?.modelId;
  return {
    models,
    ...(defaultModelId === undefined ? {} : { defaultModelId }),
  };
}

function withTimeout<T>(promise: Promise<T>, timeout: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('claude model probe timed out'));
    }, timeout);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Read the current Claude Code model list through the official Agent SDK.
 * The probe starts a session, asks for the catalog, and always closes it so
 * no process or transcript outlives the request.
 */
export async function listClaudeModels(
  options: ClaudeModelProbeOptions = {},
): Promise<AgentModelCatalog> {
  const baseEnv = options.env ?? process.env;
  const home = options.home ?? baseEnv.HOME ?? process.cwd();
  const timeout = options.timeout ?? 10_000;
  const startQuery =
    options.startQuery ??
    ((input: { env: NodeJS.ProcessEnv; cwd: string }) =>
      defaultStartQuery({
        ...input,
        ...(options.claudeExecutable === undefined
          ? {}
          : { claudeExecutable: options.claudeExecutable }),
      }));
  let stream: ClaudeModelQuery | null = null;
  try {
    const config = buildClaudeEnv({
      home,
      sessionId: 'model-probe',
      route: 'native',
      baseEnv,
    });
    stream = startQuery({
      env: config.env,
      cwd: options.cwd ?? home,
    });
    const infos = await withTimeout(stream.supportedModels(), timeout);
    const { models, defaultModelId } = normalizeClaudeModels(infos);
    if (models.length === 0) {
      return { models: [], state: 'unavailable', code: 'empty_catalog' };
    }
    return {
      models,
      state: 'ready',
      ...(defaultModelId === undefined ? {} : { defaultModelId }),
    };
  } catch (error) {
    return {
      models: [],
      state: 'error',
      code: 'model_probe_failed',
      detail: error instanceof Error ? error.message : 'claude model probe failed',
    };
  } finally {
    stream?.close();
  }
}
