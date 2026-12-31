import { readNdjsonTail } from '@agentgo/provider';

export interface ClaudeTranscriptChunk {
  entries: Array<Record<string, unknown>>;
  /** Byte offset of the next unread line. */
  nextOffset: number;
  size: number;
}

/**
 * Read complete NDJSON lines from `offset`. A partial trailing line is left
 * unread until the next poll. Malformed lines are skipped but still consumed so
 * a single bad line cannot block the transcript.
 */
export function readClaudeTranscript(filePath: string, offset: number): ClaudeTranscriptChunk {
  return readNdjsonTail(filePath, offset);
}
