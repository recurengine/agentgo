import type { AgentInfo } from '@agentgo/proto/daemon';

export type AgentAction = {
  id: string;
  kind: 'install' | 'upgrade' | 'reinstall';
  phase: 'queued' | 'run' | 'verify';
};

/** Shared view state for the Agents list pane and detail page. */
export interface AgentsViewState {
  agents: readonly AgentInfo[];
  agentId: string;
  viewedAgentId: string | null;
  agentActions: readonly AgentAction[];
}
