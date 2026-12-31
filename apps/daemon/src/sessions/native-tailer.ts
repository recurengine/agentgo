import { readNdjsonTail, type NdjsonTailChunk } from '@agentgo/provider';
import type { EventEnvelope } from '@agentgo/core/events';
import { isRecord } from '@agentgo/core/json';
import { MIRRORED_LINE_TYPES, isSyntheticNoResponseLine } from '@agentgo/core/transcript';
import type { NativeTranscriptFile } from '@agentgo/provider';
import type {
  EventRepository,
  NativeTranscriptCursorRepository,
  SessionRecord,
  TranscriptLineEntry,
} from '../store/index.js';
import { acceptedUserLineUuid, isPureNativePromptEntry } from './accepted-user-line.js';

export interface NativeTranscriptTailerOptions {
  events: EventRepository;
  cursors: NativeTranscriptCursorRepository;
  now: () => number;
  publishDurable: (event: EventEnvelope) => void;
}

type NdjsonChunk = NdjsonTailChunk;

/**
 * Replace base64 image/document payloads with placeholders before mirroring.
 * The block position and media type are preserved; the bytes never reach
 * SQLite or durable events.
 */
export function redactTranscriptMedia(value: unknown): unknown {
  if (!containsRedactableMedia(value)) return value;
  return redactMedia(value);
}

function containsRedactableMedia(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsRedactableMedia);
  if (!isRecord(value)) return false;
  if (
    (value.type === 'image' || value.type === 'document') &&
    isRecord(value.source) &&
    value.source.type === 'base64' &&
    typeof value.source.data === 'string'
  ) {
    return true;
  }
  return Object.values(value).some(containsRedactableMedia);
}

function redactMedia(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => redactMedia(entry));
  }
  if (!isRecord(value)) return value;
  if (
    (value.type === 'image' || value.type === 'document') &&
    isRecord(value.source) &&
    value.source.type === 'base64' &&
    typeof value.source.data === 'string'
  ) {
    return {
      ...value,
      source: {
        ...value.source,
        data: value.type === 'image' ? '[image omitted]' : '[document omitted]',
        agentgoRedacted: true,
      },
    };
  }
  const redacted: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    redacted[key] = redactMedia(entry);
  }
  return redacted;
}

function readNdjson(filePath: string, offset: number): NdjsonChunk {
  return readNdjsonTail(filePath, offset);
}

/**
 * Tails provider-native transcript files into durable rows. Seed/bootstrap
 * lines are skipped; uuid dedupe lives in EventRepository.appendLines.
 */
export class NativeTranscriptTailer {
  constructor(private readonly options: NativeTranscriptTailerOptions) {}

  drain(input: {
    session: SessionRecord;
    files: readonly NativeTranscriptFile[];
    route: 'native' | 'gateway';
    turnId?: string;
    /**
     * Internal continuation turns have no accepted user row; their synthetic
     * prompt entry must not be mirrored as a durable user line.
     */
    continuation?: boolean;
  }): number {
    let appended = 0;
    const accepted =
      input.turnId !== undefined &&
      this.options.events.hasLineUuid(input.session.id, acceptedUserLineUuid(input.turnId));
    const suppressPrompt = accepted || input.continuation === true;
    for (const file of input.files) {
      const key = {
        sessionId: input.session.id,
        agentId: input.session.agentId,
        route: input.route,
        path: file.path,
      };
      const cursor = this.options.cursors.get(key);
      let chunk: NdjsonChunk;
      try {
        chunk = readNdjson(file.path, cursor?.offset ?? 0);
      } catch {
        continue;
      }
      const lines = chunk.entries
        .filter(
          (entry) => entry.agentgoSeed !== true && entry.agentgoTransferId === undefined,
        )
        .filter((entry) => !isSyntheticNoResponseLine(entry))
        .filter(
          (entry) =>
            !suppressPrompt ||
            (file.subpath ?? '') !== '' ||
            entry.isSidechain === true ||
            !isPureNativePromptEntry(entry as TranscriptLineEntry),
        );
      const acceptedLines = lines.filter((entry) =>
        MIRRORED_LINE_TYPES.has(entry.type as string),
      );
      if (acceptedLines.length > 0) {
        const envelopes = this.options.events.appendLines(
          acceptedLines.map((entry) => ({
            sessionId: input.session.id,
            ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
            nativeSessionId: file.nativeSessionId,
            subpath: file.subpath ?? '',
            provider: file.provider,
            entry: redactTranscriptMedia(entry) as TranscriptLineEntry,
            createdAt: this.options.now(),
          })),
        );
        for (const envelope of envelopes) this.options.publishDurable(envelope);
        appended += envelopes.length;
      }
      this.options.cursors.upsert({
        ...key,
        offset: chunk.nextOffset,
        size: chunk.size,
        updatedAt: this.options.now(),
      });
    }
    return appended;
  }
}
