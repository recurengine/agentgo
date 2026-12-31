import type { TranscriptLine } from '@agentgo/core/transcript';

/** One provider-native transcript line handed to the Daemon sink. */
export interface NativeTranscriptLine {
  nativeSessionId: string;
  subpath?: string;
  provider: string;
  entry: TranscriptLine;
  /** Bootstrap/seed lines are persisted outside the client-visible transcript. */
  seed?: boolean;
  turnId?: string;
  createdAt?: number;
}

export interface NativeTranscriptSink {
  append(lines: readonly NativeTranscriptLine[]): Promise<void> | void;
}

/** One provider-native transcript file the Daemon should tail. */
export interface NativeTranscriptFile {
  path: string;
  nativeSessionId: string;
  /** Empty for the main chain, otherwise a subagent subpath. */
  subpath?: string;
  provider: string;
}
