import { COMPACTED_WITHOUT_SUMMARY_NOTE } from '../transcript/render.js';
import type { TranscriptItem } from '../transcript/types.js';
import type { ContextBuildOptions, ContextBundle, ContextEntry } from './types.js';

function sameProvider(itemProvider: string | undefined, targetProvider: string): boolean {
  return itemProvider !== undefined && itemProvider.length > 0 && itemProvider === targetProvider;
}

function reasoningText(item: Extract<TranscriptItem, { type: 'reasoning' }>): string {
  const parts = [...item.summary, ...item.content];
  if (item.text !== undefined && item.text.length > 0) parts.push(item.text);
  return parts.filter((part) => part.length > 0).join('\n');
}

function itemProvider(item: TranscriptItem): string | undefined {
  return 'provider' in item && typeof item.provider === 'string' ? item.provider : undefined;
}

/**
 * Convert durable transcript items into a provider-neutral bundle.
 * Opaque reasoning data and raw items are dropped unless the target provider
 * matches the source provider.
 */
export function buildContextEntries(
  items: readonly TranscriptItem[],
  targetProvider: string,
): ContextEntry[] {
  const entries: ContextEntry[] = [];
  for (const item of items) {
    const provider = itemProvider(item);
    switch (item.type) {
      case 'user':
        if (item.text.trim().length > 0) entries.push({ type: 'user', text: item.text });
        break;
      case 'agentMessage':
        if (item.text.trim().length > 0) entries.push({ type: 'assistant', text: item.text });
        break;
      case 'reasoning': {
        const text = reasoningText(item);
        if (text.length === 0 && !sameProvider(provider, targetProvider)) break;
        const entry: Extract<ContextEntry, { type: 'reasoning' }> = { type: 'reasoning', text };
        if (sameProvider(provider, targetProvider)) {
          if (provider !== undefined) entry.provider = provider;
          if (item.signature !== undefined) entry.signature = item.signature;
          if (item.encrypted !== undefined) entry.encrypted = item.encrypted;
        }
        entries.push(entry);
        break;
      }
      case 'toolCall': {
        entries.push({
          type: 'toolCall',
          id: item.id,
          name: item.name,
          kind: item.kind,
          ...(provider === undefined ? {} : { provider }),
          ...(item.input === undefined ? {} : { input: item.input }),
          ...(item.result === undefined ? {} : { result: item.result }),
          ...(item.isError === undefined ? {} : { isError: item.isError }),
        });
        break;
      }
      case 'agentSwitch':
        entries.push({
          type: 'note',
          text:
            item.previousAgentId === undefined
              ? `[Agent switched to ${item.agentId}]`
              : `[Agent switched to ${item.agentId} from ${item.previousAgentId}]`,
        });
        break;
      case 'raw':
      case 'turnStatus':
        break;
    }
  }
  return entries;
}

function digestOf(entries: readonly ContextEntry[]): string {
  const text = JSON.stringify(entries);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function buildContextBundle(
  items: readonly TranscriptItem[],
  options: ContextBuildOptions,
): ContextBundle {
  const entries = buildContextEntries(items, options.targetProvider);
  if (options.compaction?.compacted === true) {
    const summary = options.compaction.summary?.trim() ?? '';
    entries.unshift(
      summary.length > 0
        ? { type: 'summary', text: summary }
        : { type: 'note', text: COMPACTED_WITHOUT_SUMMARY_NOTE },
    );
  }
  return {
    version: 1,
    mode: options.mode,
    fromSeq: options.fromSeq,
    throughSeq: options.throughSeq,
    ...(options.sourceAgentId === undefined ? {} : { sourceAgentId: options.sourceAgentId }),
    ...(options.sourceProvider === undefined ? {} : { sourceProvider: options.sourceProvider }),
    targetProvider: options.targetProvider,
    entries,
    digest: digestOf(entries),
    approxBytes: JSON.stringify(entries).length,
    bootstrap: true,
  };
}

export function contextBundleHasContent(bundle: ContextBundle): boolean {
  return bundle.entries.some(
    (entry) =>
      entry.type === 'toolCall' ||
      (entry.type === 'image' && (entry.dataBase64 !== undefined || entry.uri !== undefined)) ||
      // Provider-neutral notes (for example an agent switch marker) are not
      // conversation content; an empty history must not be seeded.
      (entry.type !== 'note' && 'text' in entry && entry.text.trim().length > 0),
  );
}
