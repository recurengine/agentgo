import { createDeepseekCompactionMonitor } from './deepseek.js';
import { createGeminiCompactionMonitor } from './gemini.js';
import { createKimiCompactionMonitor } from './kimi.js';
import { createOpencodeCompactionMonitor } from './opencode.js';
import { createQwenCompactionMonitor } from './qwen.js';
import type { CompactionContext, CompactionMonitor } from './types.js';

export type { CompactionContext, CompactionMonitor, CompactionObservation } from './types.js';

/**
 * Create the compaction monitor for an ACP CLI, or null when the CLI has no
 * readable compaction record. Monitors are best-effort and never throw.
 */
export function createCompactionMonitor(ctx: CompactionContext): CompactionMonitor | null {
  try {
    switch (ctx.agentId) {
      case 'qwen':
        return createQwenCompactionMonitor(ctx);
      case 'kimi':
        return createKimiCompactionMonitor(ctx);
      case 'opencode':
        return createOpencodeCompactionMonitor(ctx);
      case 'deepseek':
        return createDeepseekCompactionMonitor(ctx);
      case 'gemini':
        return createGeminiCompactionMonitor(ctx);
      default:
        return null;
    }
  } catch {
    return null;
  }
}
