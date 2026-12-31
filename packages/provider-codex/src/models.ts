import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  AgentModelCatalog,
  AgentModelEntry,
  EffortLevel,
} from '@agentgo/provider';
import { buildCodexConfig } from './config.js';

const execFileAsync = promisify(execFile);
const FALLBACK_EFFORTS: readonly EffortLevel[] = ['low', 'medium', 'high'];
const EFFORT_ORDER: readonly EffortLevel[] = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
];
/** The bundled catalog is ~900 KB; leave headroom for future fields. */
const MAX_CATALOG_BYTES = 4 * 1024 * 1024;

export interface CodexModelRunOptions {
  env: NodeJS.ProcessEnv;
  timeout: number;
}

export type CodexModelRun = (
  command: string,
  args: readonly string[],
  options: CodexModelRunOptions,
) => Promise<string>;

export interface CodexModelProbeOptions {
  env?: NodeJS.ProcessEnv;
  command?: string;
  home?: string;
  timeout?: number;
  /** Test seam: run the CLI and return stdout. */
  run?: CodexModelRun;
}

interface CodexPresetModel {
  slug?: unknown;
  priority?: unknown;
  visibility?: unknown;
  supported_in_api?: unknown;
  context_window?: unknown;
  input_modalities?: unknown;
  supported_reasoning_levels?: unknown;
}

async function runCodex(
  command: string,
  args: readonly string[],
  options: CodexModelRunOptions,
): Promise<string> {
  const { stdout } = await execFileAsync(command, [...args], {
    timeout: options.timeout,
    env: options.env,
    maxBuffer: MAX_CATALOG_BYTES,
    encoding: 'utf8',
  });
  return String(stdout);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function priorityOf(model: CodexPresetModel): number {
  return typeof model.priority === 'number' && Number.isFinite(model.priority)
    ? model.priority
    : Number.MAX_SAFE_INTEGER;
}

function effortsOf(model: CodexPresetModel): EffortLevel[] {
  const raw = model.supported_reasoning_levels;
  if (!Array.isArray(raw)) return [...FALLBACK_EFFORTS];
  const found = new Set<EffortLevel>();
  for (const item of raw) {
    const effort =
      typeof item === 'string'
        ? item
        : typeof item === 'object' && item !== null
          ? (item as { effort?: unknown }).effort
          : undefined;
    if (typeof effort === 'string' && (EFFORT_ORDER as readonly string[]).includes(effort)) {
      found.add(effort as EffortLevel);
    }
  }
  return found.size === 0
    ? [...FALLBACK_EFFORTS]
    : EFFORT_ORDER.filter((effort) => found.has(effort));
}

function visionOf(model: CodexPresetModel): boolean {
  return (
    Array.isArray(model.input_modalities) &&
    model.input_modalities.includes('image')
  );
}

/**
 * Normalize the Codex bundled preset catalog into the Daemon's model shape.
 * Only picker-visible models usable through the API are returned, ordered by
 * the CLI's own priority (the first entry is the default picker choice).
 */
export function normalizeCodexModels(raw: unknown): AgentModelEntry[] {
  if (!Array.isArray(raw)) return [];
  const candidates: Array<{ entry: AgentModelEntry; priority: number; index: number }> = [];
  const seen = new Set<string>();
  raw.forEach((item: unknown, index: number) => {
    if (typeof item !== 'object' || item === null) return;
    const model = item as CodexPresetModel;
    const modelId = nonEmptyString(model.slug);
    if (modelId === null) return;
    if (model.visibility !== 'list') return;
    if (model.supported_in_api === false) return;
    if (seen.has(modelId)) return;
    seen.add(modelId);
    candidates.push({
      index,
      priority: priorityOf(model),
      entry: {
        modelId,
        contextWindow:
          typeof model.context_window === 'number' && model.context_window > 0
            ? model.context_window
            : 200_000,
        effortLevels: effortsOf(model),
        vision: visionOf(model),
        reasoning: true,
        toolCalling: true,
      },
    });
  });
  return candidates
    .sort((left, right) => left.priority - right.priority || left.index - right.index)
    .map((candidate) => candidate.entry);
}

/**
 * Read the official model catalog from the installed Codex CLI. Uses the
 * bundled catalog so the probe stays offline and does not depend on the
 * user's login state; the Daemon treats a failure as "fall back to the static
 * snapshot".
 */
export async function listCodexModels(
  options: CodexModelProbeOptions = {},
): Promise<AgentModelCatalog> {
  const env = options.env ?? process.env;
  const command = options.command ?? 'codex';
  const home = options.home ?? env.HOME ?? process.cwd();
  const timeout = options.timeout ?? 5_000;
  const run = options.run ?? runCodex;
  try {
    // Native route: drop endpoint overrides so the probe never observes a
    // relay configuration. The bundled catalog ignores config anyway.
    const config = buildCodexConfig({
      home,
      sessionId: 'model-probe',
      route: 'native',
      modelId: 'default',
      baseEnv: env,
    });
    const stdout = await run(command, ['debug', 'models', '--bundled'], {
      env: config.env,
      timeout,
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(stdout);
    } catch {
      return {
        models: [],
        state: 'error',
        code: 'invalid_catalog_json',
        detail: 'codex debug models returned invalid JSON',
      };
    }
    const rawModels =
      typeof parsed === 'object' && parsed !== null
        ? (parsed as { models?: unknown }).models
        : undefined;
    const models = normalizeCodexModels(rawModels);
    if (models.length === 0) {
      return { models: [], state: 'unavailable', code: 'empty_catalog' };
    }
    const defaultModelId = models[0]?.modelId;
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
      detail: error instanceof Error ? error.message : 'codex model probe failed',
    };
  }
}
