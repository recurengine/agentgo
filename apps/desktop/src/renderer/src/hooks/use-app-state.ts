import { useState, type Dispatch, type SetStateAction } from 'react';
import type { AgentInfo } from '@agentgo/proto/daemon';
import type { Session } from '@agentgo/client/daemon';
import type { SettingsGroup } from '../settings/types.js';
import type { NavKey } from '../shell/nav.js';

export interface NavigationState {
  nav: NavKey;
  setNav: Dispatch<SetStateAction<NavKey>>;
  settingsGroup: SettingsGroup;
  setSettingsGroup: Dispatch<SetStateAction<SettingsGroup>>;
}

/** Root navigation and settings-tab selection shared by every page. */
export function useNavigation(): NavigationState {
  const [nav, setNav] = useState<NavKey>('sessions');
  const [settingsGroup, setSettingsGroup] = useState<SettingsGroup>('general');
  return { nav, setNav, settingsGroup, setSettingsGroup };
}

export interface SessionListState {
  sessions: Session[];
  setSessions: Dispatch<SetStateAction<Session[]>>;
  selected: string | null;
  setSelected: Dispatch<SetStateAction<string | null>>;
}

/** Session list cache plus the currently selected session. */
export function useSessionList(): SessionListState {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  return { sessions, setSessions, selected, setSelected };
}

export interface AgentSelectionState {
  agents: AgentInfo[];
  setAgents: Dispatch<SetStateAction<AgentInfo[]>>;
  agentId: string;
  setAgentId: Dispatch<SetStateAction<string>>;
  mode: string;
  setMode: Dispatch<SetStateAction<string>>;
  viewedAgentId: string | null;
  setViewedAgentId: Dispatch<SetStateAction<string | null>>;
}

/**
 * Root agent/mode selection. Shared by the connection, catalog, cloud and
 * session hooks; page-local variants stay in their feature hooks.
 */
export function useAgentSelection(): AgentSelectionState {
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [agentId, setAgentId] = useState('');
  const [mode, setMode] = useState('');
  const [viewedAgentId, setViewedAgentId] = useState<string | null>(null);
  return {
    agents,
    setAgents,
    agentId,
    setAgentId,
    mode,
    setMode,
    viewedAgentId,
    setViewedAgentId,
  };
}
