import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from '../lib/i18n.js';
import type { AgentInfo } from '@agentgo/proto/daemon';
import type { AgentAction } from '../agents/types.js';

export interface UseAgentActionsOptions {
  client: DaemonClient | null;
  detectAgents: () => Promise<void>;
  pushToast: (message: string) => void;
  reportError: (error: unknown) => void;
  setAgents: Dispatch<SetStateAction<AgentInfo[]>>;
  setAgentId: Dispatch<SetStateAction<string>>;
}

export interface AgentActionsController {
  agentActions: AgentAction[];
  installAgent: (id: string) => void;
  upgradeAgent: (id: string) => void;
  reinstallAgent: (id: string) => void;
  makeDefaultAgent: (id: string) => void;
  clearDefaultAgent: () => void;
}

/**
 * Serializes agent install/upgrade/reinstall actions across navigation. The
 * queue is ref-backed so in-flight processing always sees the latest entries.
 */
export function useAgentActions({
  client,
  detectAgents,
  pushToast,
  reportError,
  setAgents,
  setAgentId,
}: UseAgentActionsOptions): AgentActionsController {
  const copy = useMessages().desktop.errors;
  const agentActionsRef = useRef<AgentAction[]>([]);
  const agentQueueRunning = useRef(false);
  const [agentActions, setAgentActions] = useState<AgentAction[]>([]);

  const updateAgentActions = (updater: (actions: AgentAction[]) => AgentAction[]): void => {
    const next = updater(agentActionsRef.current);
    agentActionsRef.current = next;
    setAgentActions(next);
  };

  const processAgentQueue = async (): Promise<void> => {
    if (agentQueueRunning.current) return;
    agentQueueRunning.current = true;
    try {
      while (agentActionsRef.current.length > 0) {
        const action = agentActionsRef.current[0];
        if (action === undefined) break;
        if (client === null) {
          updateAgentActions((actions) => actions.slice(1));
          continue;
        }
        updateAgentActions((actions) =>
          actions.map((item, index) =>
            index === 0 && item.phase === 'queued' ? { ...item, phase: 'run' } : item,
          ),
        );
        try {
          if (action.kind === 'upgrade') {
            await client.upgradeAgent({ agentId: action.id });
          } else {
            await client.installAgent({ agentId: action.id });
          }
          updateAgentActions((actions) =>
            actions.map((item, index) =>
              index === 0 && item.id === action.id ? { ...item, phase: 'verify' } : item,
            ),
          );
          await detectAgents();
          pushToast(
            action.kind === 'upgrade'
              ? fillTemplate(copy.agentUpgraded, { id: action.id })
              : action.kind === 'reinstall'
                ? fillTemplate(copy.agentReinstalled, { id: action.id })
                : fillTemplate(copy.agentInstalled, { id: action.id }),
          );
        } catch (error) {
          reportError(
            error instanceof Error
              ? error
              : action.kind === 'upgrade'
                ? 'upgrade agent failed'
                : action.kind === 'reinstall'
                  ? 'reinstall agent failed'
                  : 'install agent failed',
          );
        } finally {
          updateAgentActions((actions) => actions.slice(1));
        }
      }
    } finally {
      agentQueueRunning.current = false;
    }
  };

  const enqueueAgentAction = (kind: AgentAction['kind'], id: string): void => {
    if (client === null) return;
    if (agentActionsRef.current.some((item) => item.id === id)) return;
    updateAgentActions((actions) => [
      ...actions,
      { id, kind, phase: actions.length === 0 ? 'run' : 'queued' },
    ]);
    void processAgentQueue();
  };

  return {
    agentActions,
    installAgent: (id) => enqueueAgentAction('install', id),
    upgradeAgent: (id) => enqueueAgentAction('upgrade', id),
    reinstallAgent: (id) => enqueueAgentAction('reinstall', id),
    makeDefaultAgent: (value) => {
      setAgentId(value);
      if (client === null) return;
      setAgents((previous) =>
        previous.map((agent) => ({ ...agent, isDefault: agent.id === value })),
      );
      void client
        .setDefaultAgent({ agentId: value })
        .then(() => detectAgents())
        .catch((error: unknown) => {
          reportError(
            error instanceof Error ? error : 'set default agent failed',
          );
          void detectAgents();
        });
    },
    clearDefaultAgent: () => {
      if (client === null) return;
      setAgents((previous) => previous.map((agent) => ({ ...agent, isDefault: false })));
      void client
        .clearDefaultAgent({})
        .then(() => detectAgents())
        .catch((error: unknown) => {
          reportError(
            error instanceof Error ? error : 'clear default agent failed',
          );
          void detectAgents();
        });
    },
  };
}
