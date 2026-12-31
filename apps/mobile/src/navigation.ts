export type MobileTab = 'sessions' | 'projects' | 'models' | 'stats' | 'settings';

export const MOBILE_TABS: readonly MobileTab[] = [
  'sessions',
  'projects',
  'models',
  'stats',
  'settings',
];

export type SettingsSection =
  | 'general'
  | 'user'
  | 'computer'
  | 'storage'
  | 'privacy'
  | 'help'
  | 'about';

export type SettingsItem = SettingsSection | 'agents';

export const SETTINGS_ITEMS: readonly SettingsItem[] = [
  'general',
  'user',
  'computer',
  'agents',
  'storage',
  'privacy',
  'help',
  'about',
];

export interface SessionsRoute {
  kind: 'list';
}

/** 打开会话时已知的头部信息，用于首帧稳定展示标题与项目名。 */
export interface SessionHeaderSnapshot {
  title: string;
  projectId?: string;
  projectName?: string;
}

export interface SessionRoute {
  kind: 'session';
  sessionId: string;
  header?: SessionHeaderSnapshot;
}

export function sessionHeaderFromSession(
  session: { title: string; projectId?: string },
  projectName?: string,
): SessionHeaderSnapshot {
  return {
    title: session.title,
    ...(session.projectId === undefined || session.projectId.length === 0
      ? {}
      : { projectId: session.projectId }),
    ...(projectName === undefined || projectName.length === 0
      ? {}
      : { projectName }),
  };
}

export interface ProjectsRoute {
  kind: 'list';
}

export interface ProjectRoute {
  kind: 'project';
  projectId: string;
  projectName: string;
}

export interface ModelsRoute {
  kind: 'list';
}

export interface ProviderRoute {
  kind: 'provider';
  providerId: string;
  providerName: string;
}

export interface StatsRoute {
  kind: 'stats';
}

export interface SettingsListRoute {
  kind: 'list';
}

export interface SettingsSectionRoute {
  kind: 'section';
  section: SettingsSection;
}

export interface SettingsAgentsRoute {
  kind: 'agents';
}

export interface SettingsAgentRoute {
  kind: 'agent';
  agentId: string;
  agentName: string;
}

export type SessionsPage = SessionsRoute | SessionRoute;
export type ProjectsPage = ProjectsRoute | ProjectRoute;
export type ModelsPage = ModelsRoute | ProviderRoute;
export type SettingsPage =
  | SettingsListRoute
  | SettingsSectionRoute
  | SettingsAgentsRoute
  | SettingsAgentRoute;

export interface MainNavRoutes {
  sessions: SessionsPage;
  projects: ProjectsPage;
  models: ModelsPage;
  stats: StatsRoute;
  settings: SettingsPage;
}

export interface MainNavState {
  tab: MobileTab;
  routes: MainNavRoutes;
}

function rootRoute(tab: MobileTab): MainNavRoutes[MobileTab] {
  switch (tab) {
    case 'sessions':
      return { kind: 'list' };
    case 'projects':
      return { kind: 'list' };
    case 'models':
      return { kind: 'list' };
    case 'stats':
      return { kind: 'stats' };
    case 'settings':
      return { kind: 'list' };
  }
}

export function initialMainNav(sessionId?: string): MainNavState {
  return {
    tab: 'sessions',
    routes: {
      sessions:
        sessionId === undefined
          ? { kind: 'list' }
          : { kind: 'session', sessionId },
      projects: { kind: 'list' },
      models: { kind: 'list' },
      stats: { kind: 'stats' },
      settings: { kind: 'list' },
    },
  };
}

export function isTabRoot(state: MainNavState): boolean {
  switch (state.tab) {
    case 'sessions':
      return state.routes.sessions.kind === 'list';
    case 'projects':
      return state.routes.projects.kind === 'list';
    case 'models':
      return state.routes.models.kind === 'list';
    case 'stats':
      return true;
    case 'settings':
      return state.routes.settings.kind === 'list';
  }
}

export function switchTab(state: MainNavState, tab: MobileTab): MainNavState {
  if (tab === state.tab && isTabRoot(state)) return state;
  return {
    tab,
    routes: {
      ...state.routes,
      [tab]: rootRoute(tab),
    } as MainNavRoutes,
  };
}

export function openSession(
  state: MainNavState,
  sessionId: string,
  header?: SessionHeaderSnapshot,
): MainNavState {
  return {
    ...state,
    tab: 'sessions',
    routes: {
      ...state.routes,
      sessions: {
        kind: 'session',
        sessionId,
        ...(header === undefined ? {} : { header }),
      },
    },
  };
}

export function openProject(
  state: MainNavState,
  projectId: string,
  projectName: string,
): MainNavState {
  return {
    ...state,
    tab: 'projects',
    routes: {
      ...state.routes,
      projects: { kind: 'project', projectId, projectName },
    },
  };
}

export function openProvider(
  state: MainNavState,
  providerId: string,
  providerName: string,
): MainNavState {
  return {
    ...state,
    tab: 'models',
    routes: {
      ...state.routes,
      models: { kind: 'provider', providerId, providerName },
    },
  };
}

export function openSettingsSection(
  state: MainNavState,
  section: SettingsSection,
): MainNavState {
  return {
    ...state,
    tab: 'settings',
    routes: {
      ...state.routes,
      settings: { kind: 'section', section },
    },
  };
}

export function openAgents(state: MainNavState): MainNavState {
  return {
    ...state,
    tab: 'settings',
    routes: { ...state.routes, settings: { kind: 'agents' } },
  };
}

export function openAgent(
  state: MainNavState,
  agentId: string,
  agentName: string,
): MainNavState {
  return {
    ...state,
    tab: 'settings',
    routes: {
      ...state.routes,
      settings: { kind: 'agent', agentId, agentName },
    },
  };
}

export function popMainNav(state: MainNavState): MainNavState {
  switch (state.tab) {
    case 'sessions':
      return state.routes.sessions.kind === 'session'
        ? { ...state, routes: { ...state.routes, sessions: { kind: 'list' } } }
        : state;
    case 'projects':
      return state.routes.projects.kind === 'project'
        ? { ...state, routes: { ...state.routes, projects: { kind: 'list' } } }
        : state;
    case 'models':
      return state.routes.models.kind === 'provider'
        ? { ...state, routes: { ...state.routes, models: { kind: 'list' } } }
        : state;
    case 'stats':
      return state;
    case 'settings': {
      const page = state.routes.settings;
      if (page.kind === 'agent') {
        return { ...state, routes: { ...state.routes, settings: { kind: 'agents' } } };
      }
      if (page.kind === 'agents' || page.kind === 'section') {
        return { ...state, routes: { ...state.routes, settings: { kind: 'list' } } };
      }
      return state;
    }
  }
}

export function canGoBack(state: MainNavState): boolean {
  return !isTabRoot(state);
}
