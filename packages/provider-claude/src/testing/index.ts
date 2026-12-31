import type { ClaudeQueryImpl } from '../adapter.js';
import type { ClaudeMessage } from '../messages.js';

export interface FakeClaudeQueryOptions {
  messages: ClaudeMessage[];
  onQuery?: (params: Parameters<ClaudeQueryImpl>[0]) => void;
}

export function createFakeClaudeQuery(
  options: FakeClaudeQueryOptions | ClaudeMessage[],
): ClaudeQueryImpl {
  const config = Array.isArray(options) ? { messages: options } : options;
  return async function* fakeQuery(params) {
    config.onQuery?.(params);
    for (const message of config.messages) yield message;
  };
}
