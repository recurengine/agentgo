import type { CommandIntent } from '@agentgo/core/agent-command';
import { isRecord } from '@agentgo/core/json';
import { parseLocalCommandText, textFromContent } from '@agentgo/core/transcript';
import type { TranscriptLineEntry } from '../store/index.js';

/** Deterministic uuid for the Daemon-authored user row of a native-tail turn. */
export function acceptedUserLineUuid(turnId: string): string {
  return `agentgo-accepted-${turnId}`;
}

/**
 * Command turns are rendered as the same envelope Claude writes to its native
 * transcript, so the builder projects the accepted row as a LocalCommand
 * immediately and the native command row can be skipped.
 */
export function renderAcceptedUserContent(input: string, command?: CommandIntent): string {
  if (command === undefined) return input;
  const args = command.args.length === 0 ? '' : `<command-args>${command.args}</command-args>`;
  return `<command-name>/${command.name}</command-name>${args}`;
}

/**
 * True only for a main-chain native user row that is purely the human prompt.
 * Tool-result rows, sidechains, compact summaries and user-shaped local-command
 * stdout are never considered pure prompts.
 */
export function isPureNativePromptEntry(entry: TranscriptLineEntry): boolean {
  if (entry.type !== 'user') return false;
  if (entry.isCompactSummary === true || entry.isSidechain === true) return false;
  const message = entry.message;
  if (!isRecord(message)) return false;
  const content = message.content;

  let hasPromptBlock = false;
  if (typeof content === 'string') {
    if (content.trim().length === 0) return false;
    hasPromptBlock = true;
  } else if (Array.isArray(content)) {
    for (const block of content) {
      if (!isRecord(block)) continue;
      // Never drop a row that carries tool results: the builder merges them.
      if (block.type === 'tool_result') return false;
      if (typeof block.type === 'string') hasPromptBlock = true;
    }
    if (!hasPromptBlock) return false;
  } else {
    return false;
  }

  const text = typeof content === 'string' ? content : textFromContent(content);
  // Preserve user-shaped command stdout so applyLocalCommandOutput can attach it.
  return parseLocalCommandText(text)?.kind !== 'output';
}
