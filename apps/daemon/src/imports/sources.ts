import { join } from 'node:path';
import type { NativeSessionSource } from '@agentgo/provider';
import { createClaudeNativeSessionSource } from '@agentgo/provider-claude/native-import';
import { createCodexNativeSessionSource } from '@agentgo/provider-codex/native-import';
import {
  createDeepseekNativeSessionSource,
  createGeminiNativeSessionSource,
  createKimiNativeSessionSource,
  createOpencodeNativeSessionSource,
  createQwenNativeSessionSource,
} from '@agentgo/provider-cli/native-import';

export interface NativeImportSourceOptions {
  env: NodeJS.ProcessEnv;
  homeDir: string;
  /** Test seam: replace or add sources without touching real CLI storage. */
  overrides?: Record<string, NativeSessionSource>;
}

function envValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key];
  return value === undefined || value.trim() === '' ? undefined : value.trim();
}

/** Test/tooling seam shared with the ACP adapter env overrides. */
function acpOverrides(
  env: NodeJS.ProcessEnv,
  prefix: 'KIMI' | 'QWEN',
): { command?: string; args?: string[] } {
  const command = envValue(env, `AGENTGO_${prefix}_BIN`);
  const args = envValue(env, `AGENTGO_${prefix}_ACP_ARGS`)
    ?.split(' ')
    .filter((value) => value !== '');
  return {
    ...(command === undefined ? {} : { command }),
    ...(args === undefined || args.length === 0 ? {} : { args }),
  };
}

function geminiHome(env: NodeJS.ProcessEnv, homeDir: string): string {
  const configured = envValue(env, 'GEMINI_CLI_HOME');
  if (configured === undefined) return join(homeDir, '.gemini');
  // Gemini CLI treats GEMINI_CLI_HOME as the user home and stores state in
  // its `.gemini` subdirectory.
  return join(configured, '.gemini');
}

/**
 * Build one source per supported Agent CLI. Sources are read-only and only
 * touch the CLI's own storage when the import API is used.
 */
export function createNativeImportSources(
  options: NativeImportSourceOptions,
): Record<string, NativeSessionSource> {
  const { env, homeDir } = options;
  const configDir = envValue(env, 'CLAUDE_CONFIG_DIR') ?? null;
  const sources: Record<string, NativeSessionSource> = {
    claude: createClaudeNativeSessionSource({ configDir, homeDir }),
    codex: createCodexNativeSessionSource({
      codexHome: envValue(env, 'CODEX_HOME') ?? join(homeDir, '.codex'),
    }),
    gemini: createGeminiNativeSessionSource({
      geminiHome: geminiHome(env, homeDir),
    }),
    qwen: createQwenNativeSessionSource({
      qwenHome: envValue(env, 'QWEN_HOME') ?? join(homeDir, '.qwen'),
      env,
      ...acpOverrides(env, 'QWEN'),
    }),
    opencode: createOpencodeNativeSessionSource({
      dataHome: envValue(env, 'XDG_DATA_HOME') ?? join(homeDir, '.local', 'share'),
    }),
    kimi: createKimiNativeSessionSource({
      kimiHome: envValue(env, 'KIMI_CODE_HOME') ?? join(homeDir, '.kimi-code'),
      env,
      ...acpOverrides(env, 'KIMI'),
    }),
    deepseek: createDeepseekNativeSessionSource({
      dshHome: envValue(env, 'DSH_HOME') ?? join(homeDir, '.dsh'),
    }),
  };
  return { ...sources, ...(options.overrides ?? {}) };
}
