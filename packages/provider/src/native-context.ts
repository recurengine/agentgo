import { join } from 'node:path';
import type { ContextBundle } from '@agentgo/core/context';

export type NativeContextKind = 'claude-jsonl' | 'codex-thread' | 'acp-session';

export type NativeSeedStrategy = 'native-jsonl' | 'native-inject' | 'acp-prompt' | 'none';

export type NativeContextState =
  | 'empty'
  | 'seeding'
  | 'ready'
  | 'dirty'
  | 'stale'
  | 'unsupported'
  | 'failed';

/** Capabilities an adapter can actually provide for native session reuse. */
export interface NativeContextCapabilities {
  supported: boolean;
  resume: boolean;
  export: 'structured' | 'none';
  seed: NativeSeedStrategy;
  persistentHome: boolean;
  /**
   * Command names (without the leading slash) that this CLI intercepts
   * locally in this transport and that discard existing conversation context.
   * Only declare commands verified for the transport; Daemon uses this to skip
   * context transfer and advance coverage after a completed reset.
   */
  resetCommands?: readonly string[];
}

/** Opaque Daemon-internal handle to one provider-native session. */
export interface NativeContextRef {
  logicalSessionId: string;
  agentId: string;
  route: 'native' | 'gateway';
  nativeSessionId: string;
  kind: NativeContextKind;
  workspacePath: string;
  storageRoot?: string;
  agentVersion?: string;
  coveredThroughSeq: number;
}

export interface NativeContextStatus {
  ref?: NativeContextRef;
  state: 'none' | 'attached' | 'unavailable';
  reason?: string;
}

export interface NativeSeedRequest {
  ref?: NativeContextRef;
  bundle: ContextBundle;
  transferId: string;
  mode: 'full' | 'delta';
}

/** Minimal turn fields every adapter has when publishing a native ref. */
export interface NativeContextRefInput {
  sessionId: string;
  agentId: string;
  route: 'native' | 'gateway';
  nativeContext?: NativeContextRef;
}

/** Build the Daemon-internal handle for a provider-native session. */
export function buildNativeContextRef(
  input: NativeContextRefInput,
  nativeSessionId: string,
  kind: NativeContextKind,
  workspacePath: string,
): NativeContextRef {
  const base = input.nativeContext;
  return {
    logicalSessionId: input.sessionId,
    agentId: input.agentId,
    route: input.route,
    nativeSessionId,
    kind,
    workspacePath,
    ...(base?.storageRoot === undefined ? {} : { storageRoot: base.storageRoot }),
    ...(base?.agentVersion === undefined ? {} : { agentVersion: base.agentVersion }),
    coveredThroughSeq: base?.coveredThroughSeq ?? 0,
  };
}

/** Per-session gateway home shared by all provider adapters. */
export function gatewayAgentDir(home: string, agentId: string, sessionId: string): string {
  return join(home, 'agents', agentId, sessionId, 'gateway');
}
