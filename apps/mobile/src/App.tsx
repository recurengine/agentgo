import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  BackHandler,
  Pressable,
  Text,
  useColorScheme,
  View,
} from 'react-native';
import {
  SafeAreaProvider,
  SafeAreaView,
  initialWindowMetrics,
  type Edge,
} from 'react-native-safe-area-context';
import * as SplashScreen from 'expo-splash-screen';
import { getLocales } from 'expo-localization';
import { serverError } from '@agentgo/client/errors';
import { fillTemplate, resolveMessages, type Messages } from '@agentgo/i18n';
import { ServerErrorCode } from '@agentgo/proto/server';
import type { LanguagePreference } from '@agentgo/i18n';
import { MessagesProvider } from './ui/i18n.js';
import { StatusBar } from 'expo-status-bar';
import type { MobileSession } from '@agentgo/core/mobile';
import { parseMobileLoginCredential } from '@agentgo/core/mobile-login';
import { LoginScreen } from './features/auth/LoginScreen.js';
import { QrScanScreen } from './features/auth/QrScanScreen.js';
import { ComputersScreen } from './features/computers/ComputersScreen.js';
import { PairScreen } from './features/computers/PairScreen.js';
import {
  SessionsScreen,
  type NewSessionAction,
} from './features/sessions/SessionsScreen.js';
import { FileInbox } from './features/inbox/FileInbox.js';
import { SessionScreen } from './features/sessions/SessionScreen.js';
import { AiSharingProvider } from './features/privacy/AiSharing.js';
import { SettingsScreen } from './features/settings/SettingsScreen.js';
import { SettingsListScreen } from './features/settings/SettingsListScreen.js';
import { ProjectListScreen } from './features/projects/ProjectListScreen.js';
import { AddProjectSheet } from './features/projects/AddProjectSheet.js';
import { ImportSessionSheet } from './features/imports/ImportSessionSheet.js';
import {
  ProjectDetailScreen,
  type ProjectSessionAction,
} from './features/projects/ProjectDetailScreen.js';
import { ProviderListScreen } from './features/manage/ProviderListScreen.js';
import { ProviderDetailScreen } from './features/manage/ProviderDetailScreen.js';
import { AgentListScreen } from './features/manage/AgentListScreen.js';
import { AgentDetailScreen } from './features/manage/AgentDetailScreen.js';
import { StatsScreen } from './features/stats/StatsScreen.js';
import { BottomNav } from './ui/BottomNav.js';
import { AppBar } from './ui/AppBar.js';
import { SwipeBack } from './ui/swipe-back.js';
import {
  BACK_ACTION_PRIORITY,
  BackActionsProvider,
  createBackActions,
} from './ui/back-actions.js';
import { NavIcon } from './ui/icons.js';
import { TabAppBar } from './features/shell/TabAppBar.js';
import { ConnectionNotice } from './features/shell/ConnectionNotice.js';
import { InAppBrowserProvider } from './features/browser/in-app-browser.js';
import { ThemeProvider, createTheme } from './ui/theme.js';
import { UpdateProvider } from './features/updates/update-context.js';
import { UpdateGate } from './features/updates/UpdateGate.js';
import type { ThemePreference } from './platform/preferences.js';
import {
  canGoBack,
  initialMainNav,
  isTabRoot,
  openAgent as navOpenAgent,
  openAgents as navOpenAgents,
  openProject as navOpenProject,
  openProvider as navOpenProvider,
  openSession as navOpenSession,
  openSettingsSection as navOpenSettingsSection,
  popMainNav,
  sessionHeaderFromSession,
  switchTab,
  type MainNavState,
  type MobileTab,
  type SessionHeaderSnapshot,
  type SettingsSection,
} from './navigation.js';
import type { ServerAuth, ServerClients } from '@agentgo/client/server';
import type { MobileRelayClient, MobileRelayOptions } from './platform/relay.js';
import { RelayProvider } from './platform/relay-provider.js';
import { PreviewCache } from './platform/preview-cache.js';
import { mobileDeviceLabel } from './platform/device-label.js';
import { loadDeviceId } from './platform/device-id.js';
import { appLog } from './platform/logging/index.js';
import type { SessionCache } from './platform/session-cache.js';
import { openSessionCache } from './platform/session-cache-sqlite.js';
import { createMobileSessionDraftStore } from './platform/session-drafts.js';
import {
  WorkspaceTransfer,
  type WorkspaceTransferOptions,
  type WorkspaceTransferPort,
} from './platform/workspace-transfer.js';
import {
  clearState,
  loadState,
  newState,
  saveState,
  type MobileComputer,
  type MobileState,
} from './platform/storage.js';
import { createMobileAuth, revokeMobileSession, withAuthTokens } from './platform/auth.js';
import { resolveMobileLanguage } from './platform/language.js';
import { createMobileServerClients } from './platform/server.js';
import {
  clearSessionState,
  selectComputerState,
  selectSessionState,
} from './state/navigation.js';

type Screen = 'login' | 'scan' | 'pair' | 'pair-scan' | 'main';

function loginErrorMessage(caught: unknown, m: Messages): string {
  const code = serverError(caught)?.code;
  if (code === ServerErrorCode.LOGIN_CREDENTIAL_INVALID) {
    return m.mobile.auth.loginCredentialInvalid;
  }
  if (code === ServerErrorCode.COMPUTER_NOT_OWNED) {
    return m.mobile.auth.credentialOtherComputer;
  }
  return caught instanceof Error ? caught.message : m.mobile.auth.loginFailed;
}

/** 服务端明确表示当前电脑/手机配对不可用；网络错误不得按配对失效处理。 */
function isUnpairedError(caught: unknown): boolean {
  const code = serverError(caught)?.code;
  return (
    code === ServerErrorCode.UNAUTHENTICATED ||
    code === ServerErrorCode.PERMISSION_DENIED ||
    code === ServerErrorCode.INVALID_ARGUMENT ||
    code === ServerErrorCode.NOT_FOUND ||
    code === ServerErrorCode.COMPUTER_NOT_FOUND ||
    code === ServerErrorCode.COMPUTER_NOT_OWNED ||
    code === ServerErrorCode.PAIRING_NOT_FOUND ||
    code === ServerErrorCode.PAIRING_REQUIRED
  );
}

function isSessionInvalid(caught: unknown): boolean {
  const code = serverError(caught)?.code;
  return (
    code === ServerErrorCode.UNAUTHENTICATED ||
    code === ServerErrorCode.REFRESH_TOKEN_INVALID
  );
}

function addComputerErrorMessage(caught: unknown, m: Messages): string {
  const code = serverError(caught)?.code;
  if (code === ServerErrorCode.LOGIN_CREDENTIAL_INVALID) {
    return m.mobile.auth.loginCredentialInvalid;
  }
  if (code === ServerErrorCode.LOGIN_CREDENTIAL_OTHER_ACCOUNT) {
    return m.mobile.auth.credentialOtherAccount;
  }
  if (code === ServerErrorCode.UNAUTHENTICATED) {
    return m.mobile.auth.loginExpiredAddComputer;
  }
  return caught instanceof Error ? caught.message : m.mobile.auth.addComputerFailed;
}

function mainTitle(nav: MainNavState, hasComputer: boolean, m: Messages): string {
  const tabs = m.mobile.tabs;
  switch (nav.tab) {
    case 'sessions':
      if (!hasComputer) return m.mobile.computers.chooseComputer;
      return tabs.sessions;
    case 'projects':
      return nav.routes.projects.kind === 'project'
        ? nav.routes.projects.projectName
        : tabs.projects;
    case 'models':
      return nav.routes.models.kind === 'provider'
        ? nav.routes.models.providerName
        : tabs.models;
    case 'stats':
      return tabs.stats;
    case 'settings': {
      const page = nav.routes.settings;
      if (page.kind === 'section') {
        return fillTemplate(m.mobile.settings.sectionTitle, {
          title: m.mobile.settings.list[page.section].title,
        });
      }
      if (page.kind === 'agents') return 'Agent';
      if (page.kind === 'agent') return page.agentName;
      return tabs.settings;
    }
  }
}

// Keep the native splash visible until the local state is restored, so a
// logged-in cold start goes from the logo straight to the restored screen.
void SplashScreen.preventAutoHideAsync().catch(() => undefined);

export interface AppProps {
  createServer?: (baseUrl: string, auth?: ServerAuth) => ServerClients;
  createRelay?: (options: MobileRelayOptions) => MobileRelayClient;
  createTransfer?: (options: WorkspaceTransferOptions) => WorkspaceTransferPort;
}

export function App({ createServer, createRelay, createTransfer }: AppProps = {}): React.ReactElement {
  const [state, setState] = useState<MobileState | null>(null);
  const systemLanguageCode = useMemo(
    () => getLocales()[0]?.languageCode ?? null,
    [],
  );
  const language = resolveMobileLanguage(
    state?.language ?? 'system',
    systemLanguageCode,
  );
  const m = resolveMessages(language);
  const stateRef = useRef<MobileState | null>(null);
  const authRef = useRef<ServerAuth | null>(null);
  /** 登录态失效恢复只执行一次，避免令牌与中继同时失效时重复清理。 */
  const relinkRef = useRef(false);
  const [auth, setAuth] = useState<ServerAuth | null>(null);
  const [screen, setScreen] = useState<Screen>('login');
  const [mainNav, setMainNav] = useState<MainNavState>(() => initialMainNav());
  const [pairReturn, setPairReturn] = useState<MainNavState | null>(null);
  const [newSessionAction, setNewSessionAction] =
    useState<NewSessionAction | null>(null);
  const [projectSessionAction, setProjectSessionAction] =
    useState<ProjectSessionAction | null>(null);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [inboxCount, setInboxCount] = useState(0);
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [importScope, setImportScope] = useState<{ projectId?: string } | null>(null);
  const [projectsRefreshToken, setProjectsRefreshToken] = useState(0);
  const [sessionInitialTab, setSessionInitialTab] = useState<
    'chat' | 'changes' | 'files' | null
  >(null);
  /** 从其他 Tab 进入会话时记录来源页，返回时恢复。 */
  const [sessionReturnNav, setSessionReturnNav] = useState<MainNavState | null>(
    null,
  );
  const [appBarSyncing, setAppBarSyncing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const previewCache = useMemo(() => new PreviewCache({ messages: m }), [m]);
  const draftStore = useMemo(() => createMobileSessionDraftStore(), []);
  useEffect(() => {
    void draftStore.cleanup().catch(() => undefined);
  }, [draftStore]);
  const [sessionCache, setSessionCache] = useState<SessionCache | null>(null);
  /** 手势返回与系统返回共用的层级判定。 */
  const [backActions] = useState(() => createBackActions());
  /** 手势进行中：Android 系统返回在此期间被消费，避免重复回退。 */
  const swipeActiveRef = useRef(false);
  /** 手势进行中展示在面板下方的返回目标页面。 */
  const [swipeUnderlayNav, setSwipeUnderlayNav] = useState<MainNavState | null>(
    null,
  );
  /** 内层返回（视图菜单/预览）不位移页面，避免露出空白背景。 */
  const handleSwipeFollow = useCallback((): boolean => {
    const top = backActions.topPriority();
    return top === null || top <= BACK_ACTION_PRIORITY.shell;
  }, [backActions]);

  useEffect(() => {
    let active = true;
    let opened: SessionCache | null = null;
    void openSessionCache()
      .then((cache) => {
        opened = cache;
        if (active) setSessionCache(cache);
        else void cache.close();
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (opened !== null) void opened.close();
    };
  }, []);

  const systemScheme = useColorScheme();
  const themePreference = state?.theme ?? 'system';
  const theme = useMemo(
    () => createTheme(themePreference, systemScheme),
    [themePreference, systemScheme],
  );
  const { colors, styles } = theme;

  const writeState = useCallback(async (next: MobileState): Promise<void> => {
    stateRef.current = next;
    setState(next);
    await saveState(next);
  }, []);

  /**
   * 登录态已不可用（令牌被拒绝、刷新失败或当前电脑配对失效）时的统一恢复：
   * 清除本机令牌、电脑与配对密钥，保留主题/语言，回到登录页提示重新扫码。
   */
  const requireRelink = useCallback(
    async (reason: 'auth_lost' | 'pairing_revoked'): Promise<void> => {
      if (relinkRef.current) return;
      relinkRef.current = true;
      appLog.warn('relink_required', { reason });
      authRef.current = null;
      setAuth(null);
      const latest = stateRef.current;
      await clearState().catch(() => undefined);
      await writeState({
        ...newState(latest?.serverUrl ?? '', latest?.deviceId ?? ''),
        theme: latest?.theme ?? 'system',
        language: latest?.language ?? 'system',
      }).catch(() => undefined);
      setPairReturn(null);
      setBusy(false);
      setImportScope(null);
      setAddProjectOpen(false);
      setSessionInitialTab(null);
      setSessionReturnNav(null);
      setSwipeUnderlayNav(null);
      setAppBarSyncing(false);
      setMainNav(initialMainNav());
      setError(m.mobile.auth.relinkRequired);
      setScreen('login');
    },
    [m, writeState],
  );

  const persist = useCallback(
    async (next: MobileState): Promise<void> => {
      // Mutations elsewhere must not clobber tokens rotated in the background.
      const latest = stateRef.current;
      await writeState(
        latest === null
          ? next
          : {
              ...next,
              accessToken: latest.accessToken,
              refreshToken: latest.refreshToken,
              accessExpiresAt: latest.accessExpiresAt,
              refreshExpiresAt: latest.refreshExpiresAt,
            },
      );
    },
    [writeState],
  );

  const applyTokens = useCallback(
    async (tokens: Parameters<typeof withAuthTokens>[1]): Promise<void> => {
      const latest = stateRef.current;
      if (latest === null) return;
      await writeState(withAuthTokens(latest, tokens));
    },
    [writeState],
  );

  const createAuthFor = useCallback(
    (serverUrl: string): ServerAuth => {
      const created = createMobileAuth({
        serverUrl,
        read: () => stateRef.current,
        write: applyTokens,
        onAuthLost: () => {
          void requireRelink('auth_lost');
        },
      });
      authRef.current = created;
      setAuth(created);
      return created;
    },
    [applyTokens, requireRelink],
  );

  const serverClients = useCallback(
    (baseUrl: string, authOverride?: ServerAuth): ServerClients =>
      createServer === undefined
        ? createMobileServerClients(baseUrl, authOverride)
        : createServer(baseUrl, authOverride),
    [createServer],
  );

  const refreshComputers = useCallback(
    async (base: MobileState, authOverride?: ServerAuth): Promise<MobileState> => {
      const activeAuth = authOverride ?? authRef.current;
      if (activeAuth === null || base.accessToken === null) return base;
      const clients = serverClients(base.serverUrl, activeAuth);
      const current = stateRef.current ?? base;
      const response = await clients.mobile.listComputers({});
      const localById = new Map(current.computers.map((computer) => [computer.id, computer]));
      const merged: MobileComputer[] = [];
      for (const computer of response.computers) {
        const local = localById.get(computer.computerId.toString());
        if (local === undefined || local.pairingKey.length === 0) continue;
        merged.push({
          id: computer.computerId.toString(),
          name: computer.name,
          pairingKey: local.pairingKey,
          online: computer.online,
        });
      }
      // listComputers is account-scoped; keep only computers this device is paired to.
      const checks = await Promise.all(
        merged.map(async (computer): Promise<MobileComputer | null> => {
          try {
            const devices = await clients.mobile.listPairedDevices({
              computerId: BigInt(computer.id),
            });
            return devices.devices.some((device) => device.deviceId === current.deviceId)
              ? computer
              : null;
          } catch (caught) {
            // Definitive server answers mean the pairing is gone; network
            // errors must not drop a possibly usable pairing.
            if (isUnpairedError(caught)) return null;
            return computer;
          }
        }),
      );
      const computers = checks.filter(
        (computer): computer is MobileComputer => computer !== null,
      );
      const active = computers.find(
        (computer) => computer.id === current.activeComputerId,
      );
      const next: MobileState = { ...current, computers };
      if (active === undefined) {
        delete next.activeComputerId;
        delete next.activeSessionId;
      } else {
        next.activeComputerId = active.id;
      }
      await persist(next);
      return next;
    },
    [persist, serverClients],
  );

  useEffect(() => {
    void (async () => {
      let installDeviceId = '';
      try {
        installDeviceId = await loadDeviceId();
      } catch (error) {
        appLog.warn('device_id_unavailable', { error });
      }
      const loaded = await loadState(installDeviceId);
      const base = loaded ?? newState('', installDeviceId);
      stateRef.current = base;
      if (base.accessToken === null || base.refreshToken === null) {
        appLog.info('app_ready', { loggedIn: false });
        setScreen('login');
        setState(base);
        return;
      }
      // Restore the local screen before the remote computer refresh so a
      // logged-in cold start never renders the login/scan page.
      const restoredSession =
        base.activeComputerId !== undefined && base.activeSessionId !== undefined
          ? base.activeSessionId
          : undefined;
      const activeAuth = createAuthFor(base.serverUrl);
      setMainNav(initialMainNav(restoredSession));
      setScreen('main');
      setState(base);
      try {
        const refreshed = await refreshComputers(base, activeAuth);
        if (authRef.current !== activeAuth) return;
        setError(null);
        if (
          base.activeComputerId !== undefined &&
          !refreshed.computers.some((candidate) => candidate.id === base.activeComputerId)
        ) {
          await requireRelink('pairing_revoked');
          return;
        }
        appLog.info('app_ready', { loggedIn: true });
        const computer = refreshed.computers.find(
          (candidate) => candidate.id === refreshed.activeComputerId,
        );
        setMainNav(
          initialMainNav(
            computer !== undefined && refreshed.activeSessionId !== undefined
              ? refreshed.activeSessionId
              : undefined,
          ),
        );
        setScreen('main');
      } catch (caught) {
        if (authRef.current !== activeAuth) return;
        if (isSessionInvalid(caught)) {
          await requireRelink('auth_lost');
          return;
        }
        appLog.warn('startup_refresh_failed', { error: caught });
        setState(stateRef.current ?? base);
        setError(caught instanceof Error ? caught.message : m.mobile.auth.loadComputersFailed);
        setMainNav(initialMainNav());
        setScreen('main');
      }
    })();
  }, [createAuthFor, refreshComputers, requireRelink]);

  const stateReady = state !== null;
  useEffect(() => {
    if (stateReady) void SplashScreen.hideAsync().catch(() => undefined);
  }, [stateReady]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (status) => {
      if (status !== 'active') return;
      const activeAuth = authRef.current;
      if (activeAuth === null) return;
      // 回到前台只确保 access 可用：access 仍有效时不轮换 refresh token。
      void activeAuth.getAccessToken().catch((error: unknown) => {
        appLog.warn('foreground_refresh_failed', { error });
      });
    });
    return () => subscription.remove();
  }, []);

  const loginWithCredential = async (text: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const parsed = parseMobileLoginCredential(text);
      if (parsed === null) {
        throw new Error(m.mobile.auth.credentialMalformed);
      }
      const base =
        stateRef.current ??
        state ??
        newState(parsed.serverUrl, await loadDeviceId());
      const clients = serverClients(parsed.serverUrl);
      const response = await clients.mobile.redeemLoginCredential({
        credential: parsed.credential,
        deviceId: base.deviceId,
        deviceName: mobileDeviceLabel(),
      });
      const tokens = response.tokens;
      if (
        tokens === undefined ||
        tokens.accessToken.length === 0 ||
        tokens.refreshToken.length === 0 ||
        response.computer === undefined
      ) {
        throw new Error(m.mobile.auth.loginFailed);
      }
      const computer: MobileComputer = {
        id: response.computer.computerId.toString(),
        name: response.computer.name,
        pairingKey: parsed.pairingKey,
        online: response.computer.online,
      };
      const next: MobileState = {
        ...base,
        serverUrl: parsed.serverUrl,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        accessExpiresAt: Number(tokens.accessExpiresAt),
        refreshExpiresAt: Number(tokens.refreshExpiresAt),
        email: response.user?.email ?? '',
        name: response.user?.name ?? '',
        computers: [computer],
        activeComputerId: computer.id,
      };
      delete next.activeSessionId;
      await writeState(next);
      relinkRef.current = false;
      const activeAuth = createAuthFor(parsed.serverUrl);
      try {
        await refreshComputers(next, activeAuth);
      } catch {
        // 凭证已绑定该电脑；刷新列表失败时保留兑换返回值。
      }
      if (authRef.current !== activeAuth) return;
      setMainNav(initialMainNav());
      setScreen('main');
    } catch (caught) {
      appLog.warn('login_failed', { error: caught });
      setError(loginErrorMessage(caught, m));
      setScreen('login');
    } finally {
      setBusy(false);
    }
  };

  const addComputer = async (text: string): Promise<void> => {
    const latest = stateRef.current ?? state;
    const activeAuth = authRef.current;
    if (latest === null || latest.accessToken === null || activeAuth === null) return;
    setBusy(true);
    setError(null);
    try {
      const parsed = parseMobileLoginCredential(text);
      if (parsed === null) {
        throw new Error(m.mobile.auth.credentialMalformed);
      }
      if (parsed.serverUrl !== latest.serverUrl) {
        throw new Error(m.mobile.auth.credentialOtherServer);
      }
      if ((await activeAuth.getAccessToken()) === null) {
        throw new Error(m.mobile.auth.loginExpiredAddComputer);
      }
      const clients = serverClients(latest.serverUrl, activeAuth);
      const response = await clients.mobile.redeemLoginCredential({
        credential: parsed.credential,
        deviceId: latest.deviceId,
        deviceName: mobileDeviceLabel(),
      });
      if (response.computer === undefined) throw new Error(m.mobile.auth.addComputerFailed);
      const computer: MobileComputer = {
        id: response.computer.computerId.toString(),
        name: response.computer.name,
        pairingKey: parsed.pairingKey,
        online: response.computer.online,
      };
      const next = {
        ...(stateRef.current ?? latest),
        computers: [
          ...(stateRef.current ?? latest).computers.filter(
            (existing) => existing.id !== computer.id,
          ),
          computer,
        ],
      };
      await persist(next);
      const target = pairReturn;
      setPairReturn(null);
      setMainNav(target ?? initialMainNav());
      setScreen('main');
    } catch (caught) {
      if (authRef.current !== activeAuth) return;
      appLog.warn('add_computer_failed', { error: caught });
      setError(addComputerErrorMessage(caught, m));
    } finally {
      setBusy(false);
    }
  };

  const refresh = async (): Promise<void> => {
    const latest = stateRef.current ?? state;
    if (latest === null) return;
    const activeAuth = authRef.current;
    const hadActiveComputer = latest.activeComputerId !== undefined;
    setBusy(true);
    setError(null);
    try {
      const next = await refreshComputers(latest);
      if (authRef.current !== activeAuth) return;
      if (hadActiveComputer && next.activeComputerId === undefined) {
        await requireRelink('pairing_revoked');
        return;
      }
      if (next.activeComputerId === undefined) setMainNav(initialMainNav());
    } catch (caught) {
      if (authRef.current !== activeAuth) return;
      if (isSessionInvalid(caught)) {
        await requireRelink('auth_lost');
        return;
      }
      appLog.warn('refresh_computers_failed', { error: caught });
      setError(caught instanceof Error ? caught.message : m.mobile.auth.refreshFailed);
    } finally {
      setBusy(false);
    }
  };

  const selectComputer = async (computer: MobileComputer): Promise<void> => {
    const latest = stateRef.current ?? state;
    if (latest === null) return;
    const next = selectComputerState(latest, computer.id);
    await persist(next);
    setError(null);
    setMainNav(initialMainNav());
    setScreen('main');
  };

  const selectSession = async (
    session: MobileSession,
    projectName?: string,
  ): Promise<void> => {
    const latest = stateRef.current ?? state;
    if (latest === null) return;
    setSessionInitialTab(null);
    setSessionReturnNav(null);
    const next = selectSessionState(latest, session.id);
    await persist(next);
    setError(null);
    const header = sessionHeaderFromSession(session, projectName);
    setMainNav((nav) => navOpenSession(nav, session.id, header));
    setScreen('main');
  };

  const openProjectSession = async (
    sessionId: string,
    initialTab?: 'chat' | 'changes' | 'files',
    header?: SessionHeaderSnapshot,
  ): Promise<void> => {
    const latest = stateRef.current ?? state;
    if (latest === null) return;
    setSessionInitialTab(initialTab ?? null);
    setSessionReturnNav(mainNav);
    const next = selectSessionState(latest, sessionId);
    await persist(next);
    setError(null);
    setMainNav((nav) => navOpenSession(nav, sessionId, header));
    setScreen('main');
  };

  const closeSession = useCallback((): void => {
    const latest = stateRef.current;
    if (latest !== null && latest.activeSessionId !== undefined) {
      // 先切换页面、后台落盘：手势返回不应等待 SecureStore 写入才回退。
      void persist(clearSessionState(latest));
    }
    if (sessionReturnNav !== null) {
      setMainNav(sessionReturnNav);
      setSessionReturnNav(null);
      return;
    }
    setMainNav((nav) => popMainNav(nav));
  }, [persist, sessionReturnNav]);

  const goBack = useCallback((): void => {
    setError(null);
    if (mainNav.tab === 'sessions' && mainNav.routes.sessions.kind === 'session') {
      closeSession();
      return;
    }
    setMainNav((nav) => popMainNav(nav));
  }, [closeSession, mainNav]);

  const swipeBackEnabled =
    screen === 'main' &&
    state !== null &&
    state.activeComputerId !== undefined &&
    canGoBack(mainNav);

  const handleSwipeActive = useCallback(
    (active: boolean): void => {
      swipeActiveRef.current = active;
      if (!active) {
        setSwipeUnderlayNav(null);
        return;
      }
      if (!handleSwipeFollow() || !swipeBackEnabled) {
        setSwipeUnderlayNav(null);
        return;
      }
      if (
        mainNav.tab === 'sessions' &&
        mainNav.routes.sessions.kind === 'session' &&
        sessionReturnNav !== null
      ) {
        setSwipeUnderlayNav(sessionReturnNav);
        return;
      }
      const previous = popMainNav(mainNav);
      setSwipeUnderlayNav(previous === mainNav ? null : previous);
    },
    [handleSwipeFollow, mainNav, sessionReturnNav, swipeBackEnabled],
  );

  const handleSwipeBack = useCallback((): void => {
    if (!backActions.dispatch()) goBack();
  }, [backActions, goBack]);

  useEffect(() => {
    if (!swipeBackEnabled) return;
    return backActions.register(goBack, BACK_ACTION_PRIORITY.shell);
  }, [backActions, goBack, swipeBackEnabled]);

  useEffect(() => {
    if (screen !== 'main') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (swipeActiveRef.current) return true;
      return backActions.dispatch();
    });
    return () => subscription.remove();
  }, [backActions, screen]);

  useEffect(() => {
    swipeActiveRef.current = false;
  }, [mainNav, screen]);

  const selectTab = (tab: MobileTab): void => {
    setError(null);
    setSessionReturnNav(null);
    setMainNav((nav) => switchTab(nav, tab));
  };

  const openSettingsSection = (section: SettingsSection): void => {
    setError(null);
    setMainNav((nav) => navOpenSettingsSection(nav, section));
    setScreen('main');
  };

  const openAgents = (): void => {
    setError(null);
    setMainNav((nav) => navOpenAgents(nav));
    setScreen('main');
  };

  const openAgent = (agentId: string, agentName: string): void => {
    setError(null);
    setMainNav((nav) => navOpenAgent(nav, agentId, agentName));
    setScreen('main');
  };

  const openProject = (projectId: string, projectName: string): void => {
    setError(null);
    setMainNav((nav) => navOpenProject(nav, projectId, projectName));
    setScreen('main');
  };

  const openProvider = (providerId: string, providerName: string): void => {
    setError(null);
    setMainNav((nav) => navOpenProvider(nav, providerId, providerName));
    setScreen('main');
  };

  const openComputers = (): void => {
    setError(null);
    setMainNav(initialMainNav());
    setScreen('main');
  };

  const openPair = (): void => {
    setError(null);
    setPairReturn(mainNav);
    setScreen('pair');
  };

  const cancelPair = (): void => {
    setError(null);
    const target = pairReturn;
    setPairReturn(null);
    setMainNav(target ?? initialMainNav());
    setScreen('main');
  };

  const changeTheme = async (nextTheme: ThemePreference): Promise<void> => {
    const latest = stateRef.current ?? state;
    if (latest === null) return;
    await persist({ ...latest, theme: nextTheme });
  };

  const changeShowToolCallBlocks = (next: boolean): void => {
    const latest = stateRef.current ?? state;
    if (latest === null) return;
    void persist({ ...latest, showToolCallBlocks: next });
  };

  const changeLanguage = async (next: LanguagePreference): Promise<void> => {
    const latest = stateRef.current ?? state;
    if (latest === null) return;
    await persist({ ...latest, language: next });
  };

  const logout = async (): Promise<void> => {
    const activeAuth = authRef.current;
    authRef.current = null;
    setAuth(null);
    await revokeMobileSession(activeAuth, async () => {
      await clearState();
      const next: MobileState = {
        ...newState(
          stateRef.current?.serverUrl ?? state?.serverUrl ?? '',
          stateRef.current?.deviceId ?? state?.deviceId ?? '',
        ),
        theme: stateRef.current?.theme ?? state?.theme ?? 'system',
        language: stateRef.current?.language ?? state?.language ?? 'system',
      };
      stateRef.current = next;
      setState(next);
    });
    relinkRef.current = false;
    setPairReturn(null);
    setMainNav(initialMainNav());
    setScreen('login');
    setError(null);
  };

  const activeComputer = useMemo(
    () => state?.computers.find((computer) => computer.id === state.activeComputerId) ?? null,
    [state],
  );

  const handlePairingLost = useCallback((): void => {
    void requireRelink('pairing_revoked');
  }, [requireRelink]);

  useEffect(() => {
    if (state !== null) void previewCache.setMaxBytes(state.previewCacheMaxBytes);
  }, [previewCache, state?.previewCacheMaxBytes]);

  const activeComputerId = activeComputer?.id ?? null;
  const activePairingKey = activeComputer?.pairingKey ?? null;
  const relayOptions = useMemo<
    | Omit<
        MobileRelayOptions,
        | 'onSessionEventsChanged'
        | 'onSessionsChanged'
        | 'onLiveEvent'
        | 'onConnected'
        | 'onDisconnected'
        | 'onReconnectAttempt'
        | 'onHeartbeatResult'
      >
    | null
  >(() => {
    if (auth === null || activeComputerId === null || activePairingKey === null) {
      return null;
    }
    const serverUrl = state?.serverUrl ?? '';
    const deviceId = state?.deviceId ?? '';
    return {
      serverUrl,
      computerId: activeComputerId,
      getAccessToken: () => auth.getAccessToken(),
      deviceId,
      pairingKey: activePairingKey,
      isPaired: async (targetComputerId: string): Promise<boolean | null> => {
        const activeAuth = authRef.current;
        if (activeAuth === null) return null;
        try {
          const clients = serverClients(serverUrl, activeAuth);
          const response = await clients.mobile.listPairedDevices({
            computerId: BigInt(targetComputerId),
          });
          return response.devices.some(
            (device) => device.deviceId === stateRef.current?.deviceId,
          );
        } catch (caught) {
          // A definitive server answer means this phone is no longer paired;
          // network errors leave the pairing state undecided.
          if (isUnpairedError(caught)) return false;
          return null;
        }
      },
      onPairingLost: handlePairingLost,
      onAuthLost: () => {
        void requireRelink('auth_lost');
      },
    };
  }, [
    auth,
    state?.serverUrl,
    state?.deviceId,
    activeComputerId,
    activePairingKey,
    handlePairingLost,
    requireRelink,
    serverClients,
  ]);

  const activeTransfer = useMemo<WorkspaceTransferPort | null>(() => {
    if (
      auth === null ||
      state === null ||
      activeComputerId === null ||
      activePairingKey === null ||
      state.serverUrl.length === 0 ||
      state.deviceId.length === 0
    ) {
      return null;
    }
    const options: WorkspaceTransferOptions = {
      serverUrl: state.serverUrl,
      computerId: activeComputerId,
      deviceId: state.deviceId,
      pairingKey: activePairingKey,
      auth,
      messages: m,
    };
    return createTransfer === undefined
      ? new WorkspaceTransfer(options)
      : createTransfer(options);
  }, [
    auth,
    state?.serverUrl,
    state?.deviceId,
    activeComputerId,
    activePairingKey,
    createTransfer,
    m,
  ]);

  const changePreviewCacheMaxBytes = useCallback(
    (maxBytes: number): void => {
      const latest = stateRef.current;
      if (latest === null) return;
      void writeState({ ...latest, previewCacheMaxBytes: maxBytes });
      void previewCache.setMaxBytes(maxBytes);
    },
    [previewCache, writeState],
  );

  if (state === null) {
    return (
      <MessagesProvider language={language}>
        <View style={{ flex: 1, backgroundColor: colors.bg }}>
          <StatusBar style="dark" />
        </View>
      </MessagesProvider>
    );
  }

  let content: React.ReactElement;
  if (screen === 'login') {
    content = (
      <LoginScreen
        busy={busy}
        error={error}
        onScan={() => {
          setError(null);
          setScreen('scan');
        }}
        onCredential={loginWithCredential}
      />
    );
  } else if (screen === 'scan') {
    content = (
      <QrScanScreen
        busy={busy}
        error={error}
        onScanned={(text) => void loginWithCredential(text)}
        onCancel={() => {
          setError(null);
          setScreen('login');
        }}
      />
    );
  } else if (screen === 'pair') {
    content = (
      <PairScreen
        busy={busy}
        error={error}
        onScan={() => {
          setError(null);
          setScreen('pair-scan');
        }}
        onSubmit={addComputer}
        onCancel={cancelPair}
      />
    );
  } else if (screen === 'pair-scan') {
    content = (
      <QrScanScreen
        busy={busy}
        error={error}
        title={m.mobile.app.scanLoginTitle}
        hint={m.mobile.app.scanLoginHint}
        onScanned={(text) => void addComputer(text)}
        onCancel={() => {
          setError(null);
          setScreen('pair');
        }}
      />
    );
  } else {
    content = renderMain(state);
  }

  function renderMain(current: MobileState): React.ReactElement {
    if (mainNav.tab === 'sessions') {
      if (current.activeComputerId === undefined) {
        return (
          <ComputersScreen
            computers={current.computers}
            busy={busy}
            error={error}
            activeComputerId={current.activeComputerId}
            onSelect={(computer) => void selectComputer(computer)}
            onRefresh={() => void refresh()}
            onAdd={openPair}
          />
        );
      }
      const page = mainNav.routes.sessions;
      if (page.kind === 'session') {
        return (
          <SessionScreen
            sessionId={page.sessionId}
            initialHeader={page.header}
            relayOptions={relayOptions}
            previewCache={previewCache}
            transfer={activeTransfer}
            sessionCache={sessionCache}
            draftStore={draftStore}
            draftScope={`${current.serverUrl}::${current.activeComputerId ?? ''}`}
            initialTab={sessionInitialTab ?? undefined}
            showToolCallBlocks={current.showToolCallBlocks}
            onBack={goBack}
            appError={error}
            appBusy={busy}
            onRetryApp={() => void refresh()}
            onClearAppError={() => setError(null)}
          />
        );
      }
      return (
        <SessionsScreen
          relayOptions={relayOptions}
          sessionCache={sessionCache}
          {...(createRelay === undefined ? {} : { createRelay })}
          onSelect={(session, projectName) => void selectSession(session, projectName)}
          onNewSessionActionChange={setNewSessionAction}
          onSyncingChange={setAppBarSyncing}
        />
      );
    }

    if (mainNav.tab === 'projects') {
      const page = mainNav.routes.projects;
      if (page.kind === 'project') {
        return (
          <ProjectDetailScreen
            key={page.projectId}
            relayOptions={relayOptions}
            {...(createRelay === undefined ? {} : { createRelay })}
            projectId={page.projectId}
            cache={sessionCache}
            onSyncingChange={setAppBarSyncing}
            onNewSessionActionChange={setProjectSessionAction}
            onOpenSession={(session, projectName) =>
              void openProjectSession(
                session.id,
                undefined,
                sessionHeaderFromSession(session, projectName),
              )
            }
            onChooseComputer={openComputers}
          />
        );
      }
      return (
        <ProjectListScreen
          relayOptions={relayOptions}
          cache={sessionCache}
          {...(createRelay === undefined ? {} : { createRelay })}
          onSelect={(project) => openProject(project.id, project.name)}
          onChooseComputer={openComputers}
          onSyncingChange={setAppBarSyncing}
          refreshToken={projectsRefreshToken}
        />
      );
    }

    if (mainNav.tab === 'models') {
      const page = mainNav.routes.models;
      if (page.kind === 'provider') {
        return (
          <ProviderDetailScreen
            key={page.providerId}
            relayOptions={relayOptions}
            {...(createRelay === undefined ? {} : { createRelay })}
            providerId={page.providerId}
            cache={sessionCache}
            onSyncingChange={setAppBarSyncing}
            onChooseComputer={openComputers}
          />
        );
      }
      return (
        <ProviderListScreen
          relayOptions={relayOptions}
          cache={sessionCache}
          {...(createRelay === undefined ? {} : { createRelay })}
          onSelect={(provider) => openProvider(provider.providerId, provider.name)}
          onChooseComputer={openComputers}
          onSyncingChange={setAppBarSyncing}
        />
      );
    }

    if (mainNav.tab === 'stats') {
      return (
        <StatsScreen
          relayOptions={relayOptions}
          {...(createRelay === undefined ? {} : { createRelay })}
          onChooseComputer={openComputers}
        />
      );
    }

    const page = mainNav.routes.settings;
    if (page.kind === 'section') {
      return (
        <SettingsScreen
          section={page.section}
          email={current.email}
          theme={themePreference}
          onThemeChange={(nextTheme) => void changeTheme(nextTheme)}
          language={current.language}
          onLanguageChange={(nextLanguage) => void changeLanguage(nextLanguage)}
          onLogout={() => void logout()}
          computers={current.computers}
          activeComputerId={current.activeComputerId}
          computersError={error}
          computersRefreshing={busy}
          onSelectComputer={(computer) => void selectComputer(computer)}
          onRefreshComputers={() => void refresh()}
          relayOptions={relayOptions}
          {...(createRelay === undefined ? {} : { createRelay })}
          previewCacheMaxBytes={current.previewCacheMaxBytes}
          onPreviewCacheMaxBytesChange={changePreviewCacheMaxBytes}
          showToolCallBlocks={current.showToolCallBlocks}
          onShowToolCallBlocksChange={changeShowToolCallBlocks}
        />
      );
    }
    if (page.kind === 'agents') {
      return (
        <AgentListScreen
          relayOptions={relayOptions}
          {...(createRelay === undefined ? {} : { createRelay })}
          onSelect={(agent) => openAgent(agent.id, agent.name)}
          onChooseComputer={openComputers}
        />
      );
    }
    if (page.kind === 'agent') {
      return (
        <AgentDetailScreen
          relayOptions={relayOptions}
          {...(createRelay === undefined ? {} : { createRelay })}
          agentId={page.agentId}
          onChooseComputer={openComputers}
        />
      );
    }
    return (
      <SettingsListScreen
        onSelect={openSettingsSection}
        onOpenAgents={openAgents}
      />
    );
  }

  const hasComputer = state.activeComputerId !== undefined;
  const sessionDetail =
    mainNav.tab === 'sessions' &&
    mainNav.routes.sessions.kind === 'session' &&
    hasComputer;
  // 一级页面使用共享 AppBar（入口名 + 桌面端状态 + 页面操作）；
  // 电脑选择页仍按规范显示「选择电脑」，二级/三级页面保留标题与返回。
  const tabRootBar = isTabRoot(mainNav);
  const showAppBar = screen === 'main' && !sessionDetail;
  // 手势下层页面的导航条位于安全区内，需要用最小留白扣除底部安全区后的值，
  // 才能与真实一级页面（导航条自身扩展进底部安全区）像素对齐。
  const underlayBottomPadding = Math.max(
    0,
    8 - (initialWindowMetrics?.insets.bottom ?? 0),
  );
  const showBottomNav = screen === 'main' && isTabRoot(mainNav);
  const newSessionDisabled = newSessionAction === null || newSessionAction.disabled;
  const projectSessionDisabled =
    projectSessionAction === null || projectSessionAction.disabled;
  // 一级页与二级页的右侧操作按传入的 nav 计算，手势下层页面复用同一份，
  // 保证滑出完成换页时右上角按钮不会跳变。
  const detailRightFor = (nav: MainNavState): React.ReactNode => {
    if (
      nav.tab === 'settings' &&
      nav.routes.settings.kind === 'section' &&
      nav.routes.settings.section === 'computer'
    ) {
      return (
        <Pressable
          testID="add-computer"
          accessibilityRole="button"
          accessibilityLabel={m.mobile.computers.addComputer}
          style={styles.sessionAddButton}
          onPress={openPair}
        >
          <NavIcon name="plus" size={16} color={colors.accentFg} />
        </Pressable>
      );
    }
    if (nav.tab !== 'projects' || nav.routes.projects.kind !== 'project') {
      return undefined;
    }
    const projectId = nav.routes.projects.projectId;
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Pressable
          testID="project-new-session"
          accessibilityRole="button"
          accessibilityLabel={m.chat.createSession}
          accessibilityState={{ disabled: projectSessionDisabled }}
          disabled={projectSessionDisabled}
          style={[
            styles.sessionAddButton,
            projectSessionDisabled ? styles.sessionAddButtonDisabled : null,
          ]}
          onPress={() => projectSessionAction?.open()}
        >
          <NavIcon name="plus" size={16} color={colors.accentFg} />
        </Pressable>
        {projectSessionAction?.canImport && (
          <Pressable
            testID="import-project-sessions"
            accessibilityRole="button"
            accessibilityLabel={m.mobile.importSessions.entry}
            style={styles.sessionAddButton}
            onPress={() => setImportScope({ projectId })}
          >
            <NavIcon name="download" size={16} color={colors.accentFg} />
          </Pressable>
        )}
      </View>
    );
  };
  const tabRootRightFor = (nav: MainNavState): React.ReactNode => {
    const sessionsPage =
      nav.tab === 'sessions' && nav.routes.sessions.kind === 'list';
    const projectsPage =
      nav.tab === 'projects' && nav.routes.projects.kind === 'list';
    const computersPage = nav.tab === 'sessions' && !hasComputer;
    if (sessionsPage && hasComputer) {
      return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Pressable
            testID="file-inbox"
            accessibilityRole="button"
            accessibilityLabel={m.mobile.fileInbox.title}
            style={styles.sessionAddButton}
            onPress={() => setInboxOpen(true)}
          >
            <NavIcon name="inbox" size={16} color={colors.accentFg} />
            {inboxCount > 0 && <View style={{
              position: 'absolute', top: 0, right: 0, width: 9, height: 9,
              borderRadius: 5, backgroundColor: colors.warn, borderWidth: 1, borderColor: colors.bg,
            }} />}
          </Pressable>
          <Pressable
            testID="new-session"
            accessibilityRole="button"
            accessibilityLabel={m.mobile.app.newSession}
            accessibilityState={{ disabled: newSessionDisabled }}
            disabled={newSessionDisabled}
            style={[
              styles.sessionAddButton,
              newSessionDisabled ? styles.sessionAddButtonDisabled : null,
            ]}
            onPress={() => newSessionAction?.open()}
          >
            <NavIcon name="plus" size={16} color={colors.accentFg} />
          </Pressable>
          <Pressable
            testID="import-sessions"
            accessibilityRole="button"
            accessibilityLabel={m.mobile.importSessions.entry}
            style={styles.sessionAddButton}
            onPress={() => setImportScope({})}
          >
            <NavIcon name="download" size={16} color={colors.accentFg} />
          </Pressable>
        </View>
      );
    }
    if (projectsPage && hasComputer) {
      return (
        <Pressable
          testID="add-project"
          accessibilityRole="button"
          accessibilityLabel={m.mobile.app.addProject}
          style={styles.sessionAddButton}
          onPress={() => setAddProjectOpen(true)}
        >
          <NavIcon name="plus" size={16} color={colors.accentFg} />
        </Pressable>
      );
    }
    if (computersPage) {
      return (
        <Pressable
          testID="settings-open"
          accessibilityRole="button"
          accessibilityLabel={m.mobile.app.settings}
          style={styles.textButton}
          onPress={() => openSettingsSection('general')}
        >
          <Text style={styles.textButtonLabel}>{m.mobile.app.settings}</Text>
        </Pressable>
      );
    }
    return undefined;
  };
  const projectDetailRight = detailRightFor(mainNav);
  const tabRootRight = tabRootRightFor(mainNav);
  // 手势返回时在面板下方渲染静态占位。下层页不能挂载真实页面：
  // 真实页面会启动同步、注册 relay 监听、订阅会话并改变父级状态。
  const swipeUnderlay =
    swipeUnderlayNav === null ? undefined : (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        {isTabRoot(swipeUnderlayNav) ? (
          <TabAppBar
            title={mainTitle(swipeUnderlayNav, hasComputer, m)}
            loading={appBarSyncing}
            right={tabRootRightFor(swipeUnderlayNav)}
          />
        ) : (
          <AppBar
            title={mainTitle(swipeUnderlayNav, hasComputer, m)}
            loading={appBarSyncing}
            right={detailRightFor(swipeUnderlayNav)}
            onBack={() => undefined}
          />
        )}
        <View
          testID="swipe-underlay-placeholder"
          style={{ flex: 1, backgroundColor: colors.bg }}
        />
        {isTabRoot(swipeUnderlayNav) && (
          <BottomNav
            active={swipeUnderlayNav.tab}
            onSelect={() => undefined}
            bottomPadding={underlayBottomPadding}
          />
        )}
      </View>
    );
  const fullBleed = screen === 'scan' || screen === 'pair-scan';
  // 扫码页全屏铺相机；一级页面的底部由 BottomNav 自行避让，其余页面保留底部安全区。
  const safeEdges: Edge[] = fullBleed
    ? []
    : showBottomNav
      ? ['top', 'left', 'right']
      : ['top', 'bottom', 'left', 'right'];

  return (
    <MessagesProvider language={language}>
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <AiSharingProvider>
      <RelayProvider
        options={relayOptions}
        {...(createRelay === undefined ? {} : { createRelay })}
        initialDesktopOnline={activeComputer?.online}
      >
        <ThemeProvider preference={themePreference}>
          <UpdateProvider
            serverUrl={state.serverUrl}
            installId={state.deviceId}
            computerIds={state.computers.map((computer) => computer.id)}
          >
          <InAppBrowserProvider>
            <BackActionsProvider value={backActions}>
              <SafeAreaView
                edges={safeEdges}
                style={{ flex: 1, backgroundColor: colors.bg }}
              >
                <StatusBar style={theme.scheme === 'dark' ? 'light' : 'dark'} />
                <SwipeBack
                  enabled={swipeBackEnabled}
                  onBack={handleSwipeBack}
                  onActiveChange={handleSwipeActive}
                  follow={handleSwipeFollow}
                  underlay={swipeUnderlay}
                >
                  {showAppBar &&
                    (tabRootBar ? (
                      <TabAppBar
                        title={mainTitle(mainNav, hasComputer, m)}
                        loading={appBarSyncing}
                        {...(tabRootRight === undefined
                          ? {}
                          : { right: tabRootRight })}
                      />
                    ) : (
                      <AppBar
                        title={mainTitle(mainNav, hasComputer, m)}
                        loading={appBarSyncing}
                        {...(projectDetailRight === undefined
                          ? {}
                          : { right: projectDetailRight })}
                        {...(canGoBack(mainNav) ? { onBack: goBack } : {})}
                      />
                    ))}
                  {screen === 'main' && !sessionDetail ? (
                    <ConnectionNotice
                      appError={error}
                      appBusy={busy}
                      {...(state?.serverUrl === undefined
                        ? {}
                        : { serverUrl: state.serverUrl })}
                      onRetryApp={() => void refresh()}
                      onClearAppError={() => setError(null)}
                    >
                      {content}
                    </ConnectionNotice>
                  ) : (
                    content
                  )}
                </SwipeBack>
                {screen === 'main' && (
                  <FileInbox
                    key={JSON.stringify([state.serverUrl, state.email])}
                    scope={JSON.stringify(['file-inbox', state.serverUrl, state.email])}
                    visible={inboxOpen}
                    setVisible={setInboxOpen}
                    onCount={setInboxCount}
                    computers={state.computers}
                    computer={activeComputer}
                    selectComputer={selectComputer}
                    onSent={(session) => {
                      setProjectsRefreshToken((value) => value + 1);
                      return selectSession(session);
                    }}
                  />
                )}
                <ImportSessionSheet
                  visible={importScope !== null}
                  relayOptions={relayOptions}
                  {...(importScope?.projectId === undefined
                    ? {}
                    : { projectId: importScope.projectId })}
                  onClose={() => setImportScope(null)}
                  onImported={(session) => {
                    setImportScope(null);
                    setProjectsRefreshToken((value) => value + 1);
                    void selectSession(session);
                  }}
                />
                <AddProjectSheet
                  visible={addProjectOpen}
                  relayOptions={relayOptions}
                  onClose={() => setAddProjectOpen(false)}
                  onAdded={() => {
                    setAddProjectOpen(false);
                    setProjectsRefreshToken((value) => value + 1);
                  }}
                />
                {showBottomNav && (
                  <BottomNav active={mainNav.tab} onSelect={selectTab} />
                )}
                <UpdateGate />
              </SafeAreaView>
            </BackActionsProvider>
          </InAppBrowserProvider>
          </UpdateProvider>
        </ThemeProvider>
      </RelayProvider>
      </AiSharingProvider>
    </SafeAreaProvider>
    </MessagesProvider>
  );
}
