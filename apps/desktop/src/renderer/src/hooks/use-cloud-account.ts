import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { serverError } from '@agentgo/client/errors';
import type { DaemonClient, DaemonCloudSession } from '@agentgo/client/daemon';
import {
  LoginProvider,
  LoginStatus,
  type PairedDevice,
  ServerErrorCode,
} from '@agentgo/proto/server';
import type { Messages } from '@agentgo/i18n';
import { normalizeServerUrl, type DesktopSettings } from '../lib/settings.js';
import { writeClipboardText } from '../lib/clipboard.js';
import { resolveDesktopDefaultServerUrl } from '../lib/build-info.js';
import { resolveServerStartup } from '../lib/server-config.js';
import type { CloudUi } from '../lib/cloud-ui.js';
import {
  describeDesktopError,
  localizedErrorInfo,
  type ErrorInfo,
} from '../lib/errors.js';
import type { NavKey } from '../shell/nav.js';
import {
  type LoginFlow,
  type MobileRelayState,
  type ServerHealthState,
  type SettingsGroup,
} from '../settings/types.js';
import { useMobileAccess } from './use-mobile-access.js';

export interface UseCloudAccountOptions {
  client: DaemonClient | null;
  cloudUi: CloudUi | null;
  settings: DesktopSettings;
  serverUrl: string;
  devServerUrlOverride: string | null;
  updateRuntimeServerUrl: (serverUrl: string) => void;
  t: Messages;
  settingsGroup: SettingsGroup;
  nav: NavKey;
  /** Clears state owned outside this hook when the runtime server address changes. */
  onServerRuntimeChanged: () => void;
}

export interface UseCloudAccountResult {
  loggedIn: boolean;
  user: DaemonCloudSession['user'] | null;
  serverHealth: ServerHealthState;
  setServerHealth: Dispatch<SetStateAction<ServerHealthState>>;
  serverHealthNonce: number;
  setServerHealthNonce: Dispatch<SetStateAction<number>>;
  serverUrlDraft: string;
  setServerUrlDraft: Dispatch<SetStateAction<string>>;
  serverUrlError: ErrorInfo | null;
  setServerUrlError: Dispatch<SetStateAction<ErrorInfo | null>>;
  saveServerUrl: () => Promise<void>;
  loginBusy: boolean;
  loginError: ErrorInfo | null;
  loginFlow: LoginFlow | null;
  loginCopied: boolean;
  startGitHubLogin: () => Promise<void>;
  copyLoginCode: () => Promise<void>;
  openGitHubVerification: (uri: string) => void;
  cancelLogin: (message?: string | ErrorInfo | null) => void;
  logout: () => void;
  mobileAccessEnabled: boolean;
  mobileRelay: MobileRelayState;
  mobileBusy: boolean;
  mobileError: ErrorInfo | null;
  enableMobileAccess: () => Promise<void>;
  refreshMobileLoginCredential: () => Promise<boolean>;
  createPermanentLoginCredential: () => Promise<void>;
  revokePermanentLoginCredential: () => Promise<void>;
  hasPermanentCredential: boolean;
  permanentCredentialMissing: boolean;
  disableMobileAccess: () => Promise<void>;
  loginCredentialPayload: string | null;
  loginCredentialExpiresAt: number | null;
  pairedDevices: PairedDevice[];
  revokeMobileDevice: (deviceId: string) => Promise<void>;
  resetMobilePairingKey: () => Promise<void>;
  mobileNotice: string | null;
}

/**
 * Owns the cloud session, server URL runtime reconciliation, GitHub device
 * login polling and mobile relay/account state.
 */
export function useCloudAccount({
  client,
  cloudUi,
  settings,
  serverUrl,
  devServerUrlOverride,
  updateRuntimeServerUrl,
  t,
  settingsGroup,
  nav,
  onServerRuntimeChanged,
}: UseCloudAccountOptions): UseCloudAccountResult {
  const [cloudSession, setCloudSession] = useState<DaemonCloudSession | null>(null);
  const buildDefaultUrl = resolveDesktopDefaultServerUrl();
  const loggedIn = cloudSession?.loggedIn === true;
  const user = cloudSession?.user ?? null;
  const [serverHealth, setServerHealth] = useState<ServerHealthState>({ state: 'idle' });
  const [serverHealthNonce, setServerHealthNonce] = useState(0);
  const [serverUrlDraft, setServerUrlDraft] = useState(serverUrl);
  const [serverUrlError, setServerUrlError] = useState<ErrorInfo | null>(null);
  /** Invalidates in-flight login/mobile responses after the address changes. */
  const serverEpochRef = useRef(0);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<ErrorInfo | null>(null);
  const [loginFlow, setLoginFlow] = useState<LoginFlow | null>(null);
  const [loginCopied, setLoginCopied] = useState(false);
  const loginTimer = useRef<number | null>(null);
  const serverConfigGateRef = useRef<Promise<void>>(Promise.resolve());
  const serverConfigEpochRef = useRef(0);
  const mobile = useMobileAccess({
    client,
    cloudUi,
    loggedIn,
    userId: user?.id ?? null,
    nav,
    settingsGroup,
    serverUrl,
    language: settings.language,
    t,
    serverEpochRef,
    serverConfigGateRef,
  });

  // Reset unsaved address edits whenever the server page opens or the
  // effective address changes (e.g. a save or a dev override).
  useEffect(() => {
    if (settingsGroup !== 'server') return;
    setServerUrlDraft(serverUrl);
    setServerUrlError(null);
  }, [settingsGroup, serverUrl]);

  const saveServerUrl = async (): Promise<void> => {
    const next = normalizeServerUrl(serverUrlDraft);
    if (next === null) {
      setServerUrlError(localizedErrorInfo(t.desktop.errors.invalidServerUrl));
      return;
    }
    setServerUrlDraft(next);
    setServerUrlError(null);
    if (client === null) {
      setServerUrlError(localizedErrorInfo(t.desktop.errors.serverUrlSaveFailed));
      return;
    }
    // 用户保存必须排在启动对账之后，并让未完成的对账放弃写回。
    await serverConfigGateRef.current;
    serverConfigEpochRef.current += 1;
    const previousRuntime = cloudSession?.serverUrl ?? null;
    let reply: { serverUrl: string; online: boolean; latency: number };
    try {
      reply = await client.cloud.setServerConfig(next, { savePreference: true });
    } catch (error) {
      setServerUrlError(
        describeDesktopError(error, t, settings.language, { serverUrl: next }),
      );
      return;
    }
    updateRuntimeServerUrl(reply.serverUrl);
    const runtimeChanged =
      previousRuntime === null || previousRuntime !== reply.serverUrl;
    if (runtimeChanged) {
      serverEpochRef.current += 1;
      onServerRuntimeChanged();
      setCloudSession(null);
      setLoginError(null);
      if (loginTimer.current !== null) {
        window.clearTimeout(loginTimer.current);
        loginTimer.current = null;
      }
      setLoginFlow(null);
      setLoginCopied(false);
      setLoginBusy(false);
      mobile.resetMobileAccess(true);
      setServerHealth({ state: 'idle' });
    }
    try {
      const session = await client.cloud.getCloudSession();
      updateRuntimeServerUrl(session.serverUrl);
      setCloudSession(session);
    } catch {
      // 保存已经成功；保留当前会话状态，等待下一次刷新。
    }
    setServerHealthNonce((value) => value + 1);
  };

  // 启动时以 Daemon 的用户偏好/运行时地址为准对账；桌面端不持久化服务器地址。
  // 用户保存会递增 epoch，未完成的对账不得覆盖保存结果。
  useEffect(() => {
    if (client === null) return;
    let cancelled = false;
    const epoch = serverConfigEpochRef.current;
    const run = (async () => {
      try {
        let session = await client.cloud.getCloudSession();
        if (cancelled || serverConfigEpochRef.current !== epoch) return;
        const plan = resolveServerStartup({
          daemonPreference: session.hasServerUrlPreference
            ? normalizeServerUrl(session.preferenceServerUrl)
            : null,
          daemonRuntime: normalizeServerUrl(session.serverUrl),
          devOverride: devServerUrlOverride,
          buildDefaultUrl,
        });
        const runtimeBefore = session.serverUrl;
        if (plan.push) {
          await client.cloud.setServerConfig(plan.effectiveUrl, {
            savePreference: false,
          });
          if (cancelled || serverConfigEpochRef.current !== epoch) return;
          session = await client.cloud.getCloudSession();
          if (cancelled || serverConfigEpochRef.current !== epoch) return;
        }
        if (session.serverUrl !== runtimeBefore) serverEpochRef.current += 1;
        updateRuntimeServerUrl(session.serverUrl);
        setCloudSession(session);
      } catch {
        if (!cancelled && serverConfigEpochRef.current === epoch) {
          setCloudSession(null);
        }
      } finally {
        if (!cancelled) window.agentgo?.updates?.serverReady?.();
      }
    })();
    serverConfigGateRef.current = run;
    return () => {
      cancelled = true;
    };
  }, [
    client,
    devServerUrlOverride,
    buildDefaultUrl,
    updateRuntimeServerUrl,
  ]);

  const clearLoginTimer = (): void => {
    if (loginTimer.current !== null) {
      window.clearTimeout(loginTimer.current);
      loginTimer.current = null;
    }
  };

  const cancelLogin = (message: string | ErrorInfo | null = null): void => {
    clearLoginTimer();
    setLoginFlow(null);
    setLoginBusy(false);
    setLoginCopied(false);
    if (message !== null) {
      setLoginError(
        typeof message === 'string' ? localizedErrorInfo(message) : message,
      );
    }
  };

  const openGitHubVerification = (uri: string): void => {
    window.open(uri, '_blank', 'noopener,noreferrer');
  };

  function scheduleLoginPoll(flow: LoginFlow): void {
    clearLoginTimer();
    if (flow.expiresAt <= Date.now()) {
      cancelLogin(t.common.loginExpired);
      return;
    }
    loginTimer.current = window.setTimeout(
      () => void pollLogin(flow),
      Math.max(1, flow.intervalSeconds) * 1000,
    );
  }

  async function pollLogin(flow: LoginFlow): Promise<void> {
    if (cloudUi === null) {
      cancelLogin(t.common.loginFailed);
      return;
    }
    try {
      const response = await cloudUi.auth.pollLogin({ loginSessionId: flow.sessionId });
      if (
        response.status === LoginStatus.PENDING ||
        response.status === LoginStatus.SLOW_DOWN
      ) {
        const fallback =
          response.status === LoginStatus.SLOW_DOWN
            ? flow.intervalSeconds + 5
            : flow.intervalSeconds;
        scheduleLoginPoll({
          ...flow,
          intervalSeconds: response.intervalSeconds > 0 ? response.intervalSeconds : fallback,
        });
        return;
      }
      if (response.status === LoginStatus.AUTHORIZED) {
        // Daemon 已保存服务端令牌；桌面端只读取用户信息，不接触令牌。
        const epoch = serverEpochRef.current;
        const session =
          client === null ? null : await client.cloud.getCloudSession().catch(() => null);
        if (epoch !== serverEpochRef.current) return;
        if (session === null || !session.loggedIn) {
          cancelLogin(t.common.loginFailed);
          return;
        }
        clearLoginTimer();
        setCloudSession(session);
        setLoginFlow(null);
        setLoginBusy(false);
        setLoginCopied(false);
        setLoginError(null);
        return;
      }
      switch (response.status) {
        case LoginStatus.EXPIRED:
          cancelLogin(t.common.loginExpired);
          return;
        case LoginStatus.DENIED:
          cancelLogin(t.common.loginDenied);
          return;
        case LoginStatus.ORG_NOT_ALLOWED:
          cancelLogin(t.common.loginOrgRequired);
          return;
        default:
          cancelLogin(t.common.loginFailed);
          return;
      }
    } catch (error) {
      const code = serverError(error)?.code;
      if (code === ServerErrorCode.PROVIDER_NOT_CONFIGURED) {
        cancelLogin(t.common.loginNotConfigured);
        return;
      }
      if (code === ServerErrorCode.PROVIDER_UNAVAILABLE || code === ServerErrorCode.PROVIDER_RATE_LIMITED) {
        cancelLogin(t.common.loginUnavailable);
        return;
      }
      if (code === ServerErrorCode.LOGIN_SESSION_INVALID) {
        cancelLogin(t.common.loginSessionExpired);
        return;
      }
      cancelLogin(describeDesktopError(error, t, settings.language, { serverUrl }));
    }
  }

  const startGitHubLogin = async (): Promise<void> => {
    await serverConfigGateRef.current;
    if (loginBusy) return;
    if (cloudUi === null) {
      setLoginError(localizedErrorInfo(t.common.loginUnavailable));
      return;
    }
    clearLoginTimer();
    const epoch = serverEpochRef.current;
    setLoginBusy(true);
    setLoginError(null);
    setLoginFlow(null);
    setLoginCopied(false);
    try {
      const response = await cloudUi.auth.login({
        provider: LoginProvider.GITHUB,
      });
      if (epoch !== serverEpochRef.current) return;
      if (
        response.loginSessionId.length === 0 ||
        response.userCode.length === 0 ||
        response.verificationUri.length === 0
      ) {
        setLoginError(localizedErrorInfo(t.common.loginFailed));
        return;
      }
      const flow: LoginFlow = {
        sessionId: response.loginSessionId,
        userCode: response.userCode,
        verificationUri: response.verificationUri,
        intervalSeconds: response.intervalSeconds > 0 ? response.intervalSeconds : 5,
        expiresAt: Number(response.expiresAt),
      };
      const copied = await writeClipboardText(flow.userCode);
      if (epoch !== serverEpochRef.current) return;
      setLoginFlow(flow);
      setLoginCopied(copied);
      setLoginBusy(false);
      openGitHubVerification(flow.verificationUri);
      void pollLogin(flow);
    } catch (error) {
      if (epoch !== serverEpochRef.current) return;
      setLoginBusy(false);
      const code = serverError(error)?.code;
      if (code === ServerErrorCode.PROVIDER_NOT_CONFIGURED) {
        setLoginError(localizedErrorInfo(t.common.loginNotConfigured));
      } else if (
        code === ServerErrorCode.PROVIDER_UNAVAILABLE ||
        code === ServerErrorCode.PROVIDER_RATE_LIMITED
      ) {
        setLoginError(localizedErrorInfo(t.common.loginUnavailable));
      } else {
        setLoginError(describeDesktopError(error, t, settings.language, { serverUrl }));
      }
    } finally {
      if (epoch === serverEpochRef.current) setLoginBusy(false);
    }
  };

  const copyLoginCode = async (): Promise<void> => {
    if (loginFlow === null) return;
    if (await writeClipboardText(loginFlow.userCode)) setLoginCopied(true);
  };

  useEffect(() => {
    return () => {
      if (loginTimer.current !== null) window.clearTimeout(loginTimer.current);
    };
  }, []);

  const logout = (): void => {
    cancelLogin(null);
    // Daemon 负责撤销服务端会话并关闭手机中继；桌面只清理本地展示状态。
    if (client !== null) void client.cloud.logout().catch(() => undefined);
    setCloudSession(null);
    mobile.resetMobileAccess(false);
  };

  return {
    loggedIn,
    user,
    serverHealth,
    setServerHealth,
    serverHealthNonce,
    setServerHealthNonce,
    serverUrlDraft,
    setServerUrlDraft,
    serverUrlError,
    setServerUrlError,
    saveServerUrl,
    loginBusy,
    loginError,
    loginFlow,
    loginCopied,
    startGitHubLogin,
    copyLoginCode,
    openGitHubVerification,
    cancelLogin,
    logout,
    mobileAccessEnabled: mobile.mobileAccessEnabled,
    mobileRelay: mobile.mobileRelay,
    mobileBusy: mobile.mobileBusy,
    mobileError: mobile.mobileError,
    enableMobileAccess: mobile.enableMobileAccess,
    refreshMobileLoginCredential: mobile.refreshMobileLoginCredential,
    createPermanentLoginCredential: mobile.createPermanentLoginCredential,
    revokePermanentLoginCredential: mobile.revokePermanentLoginCredential,
    hasPermanentCredential: mobile.hasPermanentCredential,
    permanentCredentialMissing: mobile.permanentCredentialMissing,
    disableMobileAccess: mobile.disableMobileAccess,
    loginCredentialPayload: mobile.loginCredentialPayload,
    loginCredentialExpiresAt: mobile.loginCredentialExpiresAt,
    pairedDevices: mobile.pairedDevices,
    revokeMobileDevice: mobile.revokeMobileDevice,
    resetMobilePairingKey: mobile.resetMobilePairingKey,
    mobileNotice: mobile.mobileNotice,
  };
}
