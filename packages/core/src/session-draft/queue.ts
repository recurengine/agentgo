/** One staged attachment carried by a queued prompt. */
export interface SessionQueuedAttachment {
  /** Daemon attachment id bound when the queued prompt starts its turn. */
  id: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
}

/** A prompt waiting for the active turn to finish before starting a new turn. */
export interface SessionQueuedPrompt {
  id: string;
  text: string;
  attachments: SessionQueuedAttachment[];
}

export function sanitizeSessionQueue(value: unknown): SessionQueuedPrompt[] {
  if (!Array.isArray(value)) return [];
  const prompts: SessionQueuedPrompt[] = [];
  for (const item of value) {
    if (item === null || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== 'string' || record.id.length === 0) continue;
    const text = typeof record.text === 'string' ? record.text : '';
    const attachments: SessionQueuedAttachment[] = [];
    if (Array.isArray(record.attachments)) {
      for (const entry of record.attachments) {
        if (entry === null || typeof entry !== 'object') continue;
        const attachment = entry as Record<string, unknown>;
        if (
          typeof attachment.id !== 'string' ||
          typeof attachment.name !== 'string' ||
          typeof attachment.mimeType !== 'string' ||
          typeof attachment.size !== 'number' ||
          typeof attachment.sha256 !== 'string' ||
          attachment.id.length === 0
        ) {
          continue;
        }
        attachments.push({
          id: attachment.id,
          name: attachment.name,
          mimeType: attachment.mimeType,
          size: attachment.size,
          sha256: attachment.sha256,
        });
      }
    }
    if (text.trim().length === 0 && attachments.length === 0) continue;
    prompts.push({ id: record.id, text, attachments });
  }
  return prompts;
}

export function appendQueuedPrompt(
  queue: readonly SessionQueuedPrompt[],
  prompt: SessionQueuedPrompt,
): SessionQueuedPrompt[] {
  return [...queue.filter((item) => item.id !== prompt.id), prompt];
}

export function removeQueuedPrompt(
  queue: readonly SessionQueuedPrompt[],
  id: string,
): SessionQueuedPrompt[] {
  return queue.filter((item) => item.id !== id);
}
