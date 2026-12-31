import { useCallback, useEffect, useRef, useState } from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import type { AgentCommand } from '@agentgo/core/agent-command';
import { CommandListState } from '@agentgo/proto/daemon';

export type SlashCommandsStatus =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'unsupported'
  | 'unavailable'
  | 'error';

export interface SlashCommandsState {
  status: SlashCommandsStatus;
  commands: AgentCommand[];
  code?: string;
  detail?: string;
  loadedAt: number | null;
}

export interface SlashCommandsOptions {
  client: DaemonClient | null;
  sessionId: string | null;
  agentId: string;
  enabled: boolean;
}

export interface SlashCommandsControl {
  state: SlashCommandsState;
  refresh(): void;
  /** Re-fetch using the RPC's non-refresh path (adapter caches are preferred). */
  reload(): void;
  /** Drop the cached catalog for the current key so the next open re-fetches. */
  invalidate(): void;
}

const CACHE_TTL_MS = 60_000;

const EMPTY: SlashCommandsState = {
  status: 'idle',
  commands: [],
  loadedAt: null,
};

export function slashCacheKey(
  sessionId: string | null,
  agentId: string,
): string | null {
  if (sessionId === null) return null;
  return `${sessionId}|${agentId}`;
}

function commandState(state: CommandListState): SlashCommandsStatus {
  switch (state) {
    case CommandListState.READY:
      return 'ready';
    case CommandListState.UNSUPPORTED:
      return 'unsupported';
    case CommandListState.UNAVAILABLE:
      return 'unavailable';
    case CommandListState.ERROR:
      return 'error';
    default:
      return 'error';
  }
}

export function useSlashCommands(options: SlashCommandsOptions): SlashCommandsControl {
  const { client, sessionId, agentId, enabled } = options;
  const [state, setState] = useState<SlashCommandsState>(EMPTY);
  const cacheRef = useRef(
    new Map<string, { commands: AgentCommand[]; loadedAt: number }>(),
  );
  const seqRef = useRef(0);
  const keyRef = useRef<string | null>(null);
  const key = slashCacheKey(sessionId, agentId);
  keyRef.current = key;

  const load = useCallback(
    async (refresh: boolean): Promise<void> => {
      if (client === null || sessionId === null || key === null) return;
      const cached = cacheRef.current.get(key);
      if (!refresh && cached !== undefined && Date.now() - cached.loadedAt < CACHE_TTL_MS) {
        seqRef.current += 1;
        setState({
          status: 'ready',
          commands: cached.commands,
          loadedAt: cached.loadedAt,
        });
        return;
      }
      const requestId = ++seqRef.current;
      setState((previous) => ({
        ...previous,
        status: 'loading',
        commands: previous.commands.length > 0 ? previous.commands : cached?.commands ?? [],
      }));
      try {
        const reply = await client.listSessionCommands({ sessionId, refresh });
        if (requestId !== seqRef.current || keyRef.current !== key) return;
        const commands = reply.commands.map((command) => ({
          name: command.name,
          description: command.description,
          ...(command.argumentHint.length === 0
            ? {}
            : { argumentHint: command.argumentHint }),
          ...(command.aliases.length === 0 ? {} : { aliases: [...command.aliases] }),
          ...(command.builtin ? { builtin: true } : {}),
          ...(command.source.length === 0 ? {} : { source: command.source }),
        }));
        const status = commandState(reply.state);
        const loadedAt = Date.now();
        if (status === 'ready') {
          cacheRef.current.set(key, { commands, loadedAt });
        }
        setState({
          status,
          commands,
          ...(reply.code.length === 0 ? {} : { code: reply.code }),
          ...(reply.detail.length === 0 ? {} : { detail: reply.detail }),
          loadedAt,
        });
      } catch (error) {
        if (requestId !== seqRef.current || keyRef.current !== key) return;
        setState({
          status: 'error',
          commands: [],
          code: 'request_failed',
          detail: error instanceof Error ? error.message : 'failed to load commands',
          loadedAt: Date.now(),
        });
      }
    },
    [client, sessionId, key],
  );

  useEffect(() => {
    if (!enabled || key === null) {
      seqRef.current += 1;
      setState(EMPTY);
      return;
    }
    const cached = cacheRef.current.get(key);
    if (cached !== undefined && Date.now() - cached.loadedAt < CACHE_TTL_MS) {
      seqRef.current += 1;
      setState({
        status: 'ready',
        commands: cached.commands,
        loadedAt: cached.loadedAt,
      });
      return;
    }
    void load(false);
  }, [enabled, key, load]);

  const refresh = useCallback(() => {
    void load(true);
  }, [load]);

  const reload = useCallback(() => {
    void load(false);
  }, [load]);

  const invalidate = useCallback(() => {
    if (key === null) return;
    cacheRef.current.delete(key);
    seqRef.current += 1;
    setState(EMPTY);
  }, [key]);

  return { state, refresh, reload, invalidate };
}
