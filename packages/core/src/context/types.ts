import type { ToolCallKind } from '../transcript/types.js';

/** One provider-neutral conversation entry used for cross-agent transfer. */
export type ContextEntry =
  | { type: 'user'; text: string }
  | { type: 'assistant'; text: string }
  | {
      type: 'reasoning';
      text: string;
      provider?: string;
      /** Kept only when the target provider matches the source provider. */
      signature?: string;
      encrypted?: string;
    }
  | {
      type: 'toolCall';
      id: string;
      name: string;
      kind: ToolCallKind;
      provider?: string;
      input?: unknown;
      result?: unknown;
      isError?: boolean;
    }
  | { type: 'image'; mimeType: string; dataBase64?: string; uri?: string }
  | { type: 'note'; text: string }
  | { type: 'summary'; text: string };

export interface ContextBundle {
  version: 1;
  mode: 'seed' | 'delta';
  /** Exclusive lower bound in durable seq space. */
  fromSeq: number;
  /** Inclusive upper bound in durable seq space. */
  throughSeq: number;
  sourceAgentId?: string;
  sourceProvider?: string;
  targetProvider: string;
  entries: ContextEntry[];
  /** Stable content digest used for idempotency and seed file names. */
  digest: string;
  approxBytes?: number;
  bootstrap: true;
}

export interface ContextCompactionState {
  compacted: boolean;
  /** CLI-produced summary; absent when the provider did not expose one. */
  summary?: string;
}

export interface ContextBuildOptions {
  fromSeq: number;
  throughSeq: number;
  mode: 'seed' | 'delta';
  targetProvider: string;
  sourceAgentId?: string;
  sourceProvider?: string;
  /** Set when the source transcript was compacted; summary when available. */
  compaction?: ContextCompactionState;
}
