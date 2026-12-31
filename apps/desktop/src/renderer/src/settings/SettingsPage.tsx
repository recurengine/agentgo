import {
  useEffect,
  useState,
  type Dispatch,
  type ReactElement,
  type SetStateAction,
} from 'react';
import type { DaemonClient, DaemonCloudSession } from '@agentgo/client/daemon';
import { fillTemplate, formatTime } from '@agentgo/i18n';
import type { Messages } from '@agentgo/i18n';
import { useLanguage, useMessages } from '../lib/i18n.js';
import type { AgentInfo, ModelAvailability } from '@agentgo/proto/daemon';
import type { PairedDevice } from '@agentgo/proto/server';
import { QRCodeSVG } from 'qrcode.react';
import {
  aboutVersion,
  formatBuildTime,
  formatGitVersion,
  getDesktopBuildInfo,
} from '../lib/build-info.js';
import { modelKey } from '../lib/model-picker.js';
import type { DesktopSettings } from '../lib/settings.js';
import type { ErrorInfo } from '../lib/errors.js';
import { ErrorNotice } from '../shell/error-notice.js';
import { StorageSettingsSection } from './StorageSettings.js';
import { HostPowerCard } from './HostPowerCard.js';
import { HelpFeedbackSection } from './HelpFeedbackSection.js';
import { UpdateSettingsSection } from './UpdateSettingsSection.js';
import { useHostPowerStatus } from '../hooks/use-host-power-status.js';
import { Icon } from '../shell/icons.js';
import type {
  LoginFlow,
  MobileRelayState,
  ServerHealthState,
  SettingsGroup,
} from './types.js';

export interface SettingsPageProps {
  settingsGroup: SettingsGroup;
  onOpenAccount: () => void;
  settings: DesktopSettings;
  updateSettings: (next: DesktopSettings) => void;
  agents: readonly AgentInfo[];
  defaultAgentId: string;
  makeDefaultAgent: (value: string) => void;
  clearDefaultAgent: () => void;
  models: readonly ModelAvailability[];
  configuredDefaultKey: string;
  updateDefaultModel: (value: string) => void;
  clearDefaultModel: () => void;
  loggedIn: boolean;
  user: DaemonCloudSession['user'] | null;
  t: Messages;
  loginFlow: LoginFlow | null;
  loginBusy: boolean;
  loginError: ErrorInfo | null;
  loginCopied: boolean;
  startGitHubLogin: () => Promise<void>;
  copyLoginCode: () => Promise<void>;
  openGitHubVerification: (uri: string) => void;
  cancelLogin: (message?: string | null) => void;
  logout: () => void;
  serverUrl: string;
  serverUrlDraft: string;
  setServerUrlDraft: Dispatch<SetStateAction<string>>;
  serverUrlError: ErrorInfo | null;
  setServerUrlError: Dispatch<SetStateAction<ErrorInfo | null>>;
  saveServerUrl: () => Promise<void>;
  serverHealth: ServerHealthState;
  setServerHealth: Dispatch<SetStateAction<ServerHealthState>>;
  serverHealthNonce: number;
  setServerHealthNonce: Dispatch<SetStateAction<number>>;
  client: DaemonClient | null;
  mobileAccessEnabled: boolean;
  mobileRelay: MobileRelayState;
  mobileBusy: boolean;
  enableMobileAccess: () => Promise<void>;
  refreshMobileLoginCredential: () => Promise<boolean>;
  createPermanentLoginCredential: () => Promise<void>;
  revokePermanentLoginCredential: () => Promise<void>;
  hasPermanentCredential: boolean;
  permanentCredentialMissing: boolean;
  disableMobileAccess: () => Promise<void>;
  loginCredentialPayload: string | null;
  loginCredentialExpiresAt: number | null;
  pairedDevices: readonly PairedDevice[];
  revokeMobileDevice: (deviceId: string) => Promise<void>;
  resetMobilePairingKey: () => Promise<void>;
  mobileNotice: string | null;
  mobileError: ErrorInfo | null;
}

/**
 * 设备 ID 前缀 `device-<时间戳>` 对所有设备相同，只展示唯一的末 8 位；
 * 完整值通过 title 保留。
 */
function shortDeviceId(deviceId: string): string {
  return `#${deviceId.length > 8 ? deviceId.slice(-8) : deviceId}`;
}

/** 服务端返回的配对时间是 epoch 毫秒 bigint，按当前语言与本地时间展示。 */
function formatPairedAt(pairedAt: bigint, language: 'zh-CN' | 'en'): string | null {
  const date = new Date(Number(pairedAt));
  if (Number.isNaN(date.getTime())) return null;
  return formatTime(pairedAt, language, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function SettingsPage({
  settingsGroup,
  onOpenAccount,
  settings,
  updateSettings,
  agents,
  defaultAgentId,
  makeDefaultAgent,
  clearDefaultAgent,
  models,
  configuredDefaultKey,
  updateDefaultModel,
  clearDefaultModel,
  loggedIn,
  user,
  t,
  loginFlow,
  loginBusy,
  loginError,
  loginCopied,
  startGitHubLogin,
  copyLoginCode,
  openGitHubVerification,
  cancelLogin,
  logout,
  serverUrl,
  serverUrlDraft,
  setServerUrlDraft,
  serverUrlError,
  setServerUrlError,
  saveServerUrl,
  serverHealth,
  setServerHealth,
  serverHealthNonce,
  setServerHealthNonce,
  client,
  mobileAccessEnabled,
  mobileRelay,
  mobileBusy,
  enableMobileAccess,
  refreshMobileLoginCredential,
  createPermanentLoginCredential,
  revokePermanentLoginCredential,
  hasPermanentCredential,
  permanentCredentialMissing,
  disableMobileAccess,
  loginCredentialPayload,
  loginCredentialExpiresAt,
  pairedDevices,
  revokeMobileDevice,
  resetMobilePairingKey,
  mobileNotice,
  mobileError,
}: SettingsPageProps): ReactElement {
  const m = useMessages().desktop.settings;
  const language = useLanguage();
  const buildInfo = getDesktopBuildInfo();
  const version = aboutVersion(buildInfo);
  const [resetPairingConfirm, setResetPairingConfirm] = useState(false);
  const [revokeConfirmId, setRevokeConfirmId] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<'credential' | 'url' | null>(null);
  const [credentialRefreshed, setCredentialRefreshed] = useState(false);
  const [credentialRefreshing, setCredentialRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const hostPower = useHostPowerStatus({
    client,
    enabled: loggedIn && settingsGroup === 'mobile' && mobileAccessEnabled,
  });

  useEffect(() => {
    if (copiedField === null) return;
    const timer = window.setTimeout(() => setCopiedField(null), 1600);
    return () => window.clearTimeout(timer);
  }, [copiedField]);

  useEffect(() => {
    if (!credentialRefreshed) return;
    const timer = window.setTimeout(() => setCredentialRefreshed(false), 5000);
    return () => window.clearTimeout(timer);
  }, [credentialRefreshed]);

  useEffect(() => {
    if (settingsGroup !== 'mobile' || !mobileAccessEnabled || loginCredentialExpiresAt === null) {
      return;
    }
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [settingsGroup, mobileAccessEnabled, loginCredentialExpiresAt]);

  useEffect(() => {
    if (revokeConfirmId === null) return;
    if (!pairedDevices.some((device) => device.deviceId === revokeConfirmId)) {
      setRevokeConfirmId(null);
    }
  }, [pairedDevices, revokeConfirmId]);

  // 服务器联通状态由 Daemon 检测，renderer 不向服务端地址发起请求。
  useEffect(() => {
    if (settingsGroup !== 'server' || client === null) return;
    let cancelled = false;
    setServerHealth({ state: 'checking' });
    void client.cloud
      .checkServerHealth()
      .then((health) => {
        if (cancelled) return;
        setServerHealth(
          health.online
            ? { state: 'online', latency: health.latency }
            : { state: 'offline' },
        );
      })
      .catch(() => {
        if (!cancelled) setServerHealth({ state: 'offline' });
      });
    return () => {
      cancelled = true;
    };
  }, [client, serverHealthNonce, serverUrl, settingsGroup, setServerHealth]);

  const mobileStatusText = !mobileAccessEnabled
    ? m.mobile.statusOff
    : mobileRelay.authLost
      ? m.mobile.statusRelogin
      : mobileRelay.connected
        ? m.mobile.statusOnline
        : m.mobile.statusConnecting;
  const mobileStatusDescription = !mobileAccessEnabled
    ? m.mobile.descOff
    : mobileRelay.authLost
      ? m.mobile.descRelogin
      : mobileRelay.connected
        ? m.mobile.descOnline
        : m.mobile.descConnecting;
  const mobileStatusChipClass = `status-chip ${
    !mobileAccessEnabled
      ? 'rc-relay-off'
      : mobileRelay.authLost
        ? 'rc-relay-warn'
        : mobileRelay.connected
          ? 'rc-relay-on'
          : 'rc-relay-off'
  }`;
  const mobileStatusDotClass = !mobileAccessEnabled
    ? 'dot'
    : mobileRelay.authLost
      ? 'dot dot-relay-warn'
      : mobileRelay.connected
        ? 'dot dot-relay-on'
        : 'dot dot-relay-off';
  const mobileStatusIconClass = `mobile-status-icon${
    !mobileAccessEnabled ? ' is-off' : mobileRelay.authLost ? ' is-warn' : ''
  }`;

  let credentialExpiryLabel: string | null = null;
  let credentialExpired = false;
  if (loginCredentialExpiresAt !== null) {
    const remaining = loginCredentialExpiresAt - now;
    credentialExpired = remaining <= 0;
    if (credentialExpired) {
      credentialExpiryLabel = m.mobile.credentialExpired;
    } else {
      const minutes = Math.floor(remaining / 60_000);
      const seconds = Math.floor((remaining % 60_000) / 1000);
      credentialExpiryLabel = fillTemplate(m.mobile.credentialValidUntil, {
        time: formatTime(loginCredentialExpiresAt, language, {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
        remaining: `${minutes}:${String(seconds).padStart(2, '0')}`,
      });
    }
  }

  const copyCredential = (): void => {
    if (loginCredentialPayload === null) return;
    void navigator.clipboard?.writeText(loginCredentialPayload);
    setCopiedField('credential');
  };

  const copyAccessUrl = (): void => {
    void navigator.clipboard?.writeText(serverUrl);
    setCopiedField('url');
  };

  const refreshCredential = async (): Promise<void> => {
    setCredentialRefreshing(true);
    try {
      if (await refreshMobileLoginCredential()) {
        setCredentialRefreshed(true);
      }
    } finally {
      setCredentialRefreshing(false);
    }
  };

  const togglePermanentCredential = async (): Promise<void> => {
    setCredentialRefreshed(false);
    if (hasPermanentCredential) {
      await revokePermanentLoginCredential();
    } else {
      await createPermanentLoginCredential();
    }
  };

  return (
          <section data-testid="settings-page" className="session-view">
            <div className="detail-scroll">
              <div className="settings-wrap">
                {settingsGroup === 'general' && (
                <div id="settings-general">
                  <div className="settings-group-head">
                    <h2 className="settings-group-title">{m.groups.general.title}</h2>
                  </div>
                  <div className="settings-block">
                    <div className="settings-block-title">{m.general.appearance}</div>
                    <div className="setting-card">
                      <div className="setting-row">
                        <div className="setting-main">
                          <div className="setting-label">{m.general.theme}</div>
                          <div className="setting-desc">{m.general.themeDesc}</div>
                        </div>
                        <div className="setting-control">
                          <div className="segmented">
                            {(
                              [
                                ['system', 'monitor', m.general.themeSystem],
                                ['light', 'sun', m.general.themeLight],
                                ['dark', 'moon', m.general.themeDark],
                              ] as const
                            ).map(([value, iconName, label]) => (
                              <button
                                key={value}
                                type="button"
                                className={settings.theme === value ? 'is-active' : ''}
                                onClick={() =>
                                  updateSettings({ ...settings, theme: value })
                                }
                              >
                                <Icon name={iconName} className="ic-sm" />
                                {label}
                              </button>
                            ))}
                          </div>
                          <select
                            className="sr-only"
                            data-testid="theme-select"
                            value={settings.theme}
                            onChange={(event) =>
                              updateSettings({
                                ...settings,
                                theme: event.target.value as DesktopSettings['theme'],
                              })
                            }
                          >
                            <option value="system">{m.general.themeSystem}</option>
                            <option value="light">{m.general.themeLight}</option>
                            <option value="dark">{m.general.themeDark}</option>
                          </select>
                        </div>
                      </div>
                      <div className="setting-row">
                        <div className="setting-main">
                          <div className="setting-label">{m.general.language}</div>
                          <div className="setting-desc">{m.general.languageDesc}</div>
                        </div>
                        <div className="setting-control">
                          <div className="segmented">
                            {(
                              [
                                ['zh-CN', t.common.languageZh],
                                ['en', t.common.languageEn],
                              ] as const
                            ).map(([value, label]) => (
                              <button
                                key={value}
                                type="button"
                                className={settings.language === value ? 'is-active' : ''}
                                onClick={() =>
                                  updateSettings({ ...settings, language: value })
                                }
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                          <select
                            className="sr-only"
                            data-testid="language-select"
                            value={settings.language}
                            onChange={(event) =>
                              updateSettings({
                                ...settings,
                                language: event.target.value as DesktopSettings['language'],
                              })
                            }
                          >
                            <option value="zh-CN">{t.common.languageZh}</option>
                            <option value="en">{t.common.languageEn}</option>
                          </select>
                        </div>
                      </div>
                    </div>
                  </div>
                  <div className="settings-block">
                    <div className="settings-block-title">{m.general.behavior}</div>
                    <div className="setting-card">
                      <div className="setting-row">
                        <div className="setting-main">
                          <div className="setting-label">{m.general.defaultAgent}</div>
                          <div className="setting-desc">{m.general.defaultAgentDesc}</div>
                        </div>
                        <div className="setting-control">
                          <select
                            className="select"
                            data-testid="default-agent-select"
                            value={defaultAgentId}
                            onChange={(event) => {
                              if (event.target.value.length === 0) {
                                clearDefaultAgent();
                              } else {
                                makeDefaultAgent(event.target.value);
                              }
                            }}
                          >
                            <option value="">{m.general.auto}</option>
                            {agents.map((agent) => (
                              <option key={agent.id} value={agent.id}>
                                {agent.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <div className="setting-row">
                        <div className="setting-main">
                          <div className="setting-label">{m.general.defaultModel}</div>
                          <div className="setting-desc">{m.general.defaultModelDesc}</div>
                        </div>
                        <div className="setting-control">
                          <select
                            className="select"
                            data-testid="default-model-select"
                            value={configuredDefaultKey}
                            onChange={(event) => {
                              if (event.target.value.length === 0) {
                                clearDefaultModel();
                              } else {
                                updateDefaultModel(event.target.value);
                              }
                            }}
                          >
                            <option value="">{m.general.notSet}</option>
                            {configuredDefaultKey.length > 0 &&
                              !models.some(
                                (availability) =>
                                  modelKey(availability.model) === configuredDefaultKey,
                              ) && (
                                <option value={configuredDefaultKey} disabled>
                                  {fillTemplate(m.general.currentUnavailable, { model: configuredDefaultKey })}
                                </option>
                              )}
                            {models.map((availability) => {
                              const providerName =
                                availability.providerName ||
                                availability.model?.providerId ||
                                '';
                              return (
                                <option
                                  key={modelKey(availability.model)}
                                  value={modelKey(availability.model)}
                                >
                                  {providerName} · {availability.model?.modelId ?? ''}
                                </option>
                              );
                            })}
                          </select>
                        </div>
                      </div>
                      <div className="setting-row">
                        <div className="setting-main">
                          <div className="setting-label">{m.general.showToolCallBlocks}</div>
                          <div className="setting-desc">
                            {m.general.showToolCallBlocksDesc}
                          </div>
                        </div>
                        <div className="setting-control">
                          <input
                            type="checkbox"
                            role="switch"
                            className="switch-input"
                            aria-label={m.general.showToolCallBlocks}
                            data-testid="show-tool-call-blocks-toggle"
                            checked={settings.showToolCallBlocks}
                            onChange={(event) =>
                              updateSettings({
                                ...settings,
                                showToolCallBlocks: event.target.checked,
                              })
                            }
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
                )}
                {settingsGroup === 'user' && (
                <div id="settings-user">
                  <div className="settings-group-head">
                    <h2 className="settings-group-title">{m.groups.user.title}</h2>
                  </div>
                  <div className="settings-block">
                    <div className="setting-card">
                      {!loggedIn ? (
                        loginFlow === null ? (
                          <div className="setting-row">
                            <div className="setting-main">
                              <div className="setting-label">{t.common.login}</div>
                              <div className="setting-desc">
                                {m.user.localHint}
                              </div>
                            </div>
                            <div className="setting-control">
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                data-testid="github-login"
                                disabled={loginBusy}
                                onClick={() => void startGitHubLogin()}
                              >
                                {loginBusy ? t.common.loading : t.common.signInWithGitHub}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="setting-row">
                              <div className="setting-main">
                                <div className="setting-label">{t.common.loginCodeLabel}</div>
                                <div className="setting-desc">{t.common.loginCodeHint}</div>
                              </div>
                              <div
                                className="setting-control"
                                style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}
                              >
                                <code className="code-inline" data-testid="github-login-code">
                                  {loginFlow.userCode}
                                </code>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  data-testid="github-login-copy"
                                  onClick={() => void copyLoginCode()}
                                >
                                  {loginCopied ? t.common.loginCopied : t.common.loginCopyCode}
                                </button>
                              </div>
                            </div>
                            <div className="setting-row">
                              <div className="setting-main">
                                <div className="setting-label">{m.github}</div>
                                <div className="setting-desc">{loginFlow.verificationUri}</div>
                              </div>
                              <div
                                className="setting-control"
                                style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}
                              >
                                <button
                                  type="button"
                                  className="btn btn-primary btn-sm"
                                  data-testid="github-login-open"
                                  onClick={() =>
                                    openGitHubVerification(loginFlow.verificationUri)
                                  }
                                >
                                  {t.common.loginOpenGitHub}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  data-testid="github-login-cancel"
                                  onClick={() => cancelLogin(null)}
                                >
                                  {t.common.loginCancel}
                                </button>
                              </div>
                            </div>
                          </>
                        )
                      ) : (
                        <>
                          <div className="setting-row">
                            <div className="setting-main">
                              <div className="setting-label">{m.user.name}</div>
                            </div>
                            <div className="setting-control">
                              <span data-testid="user-name">
                                {user?.name || user?.email || '—'}
                              </span>
                            </div>
                          </div>
                          <div className="setting-row">
                            <div className="setting-main">
                              <div className="setting-label">{m.user.email}</div>
                            </div>
                            <div className="setting-control">
                              <span data-testid="user-email">{user?.email ? user.email : '—'}</span>
                            </div>
                          </div>
                          <div className="setting-row">
                            <div className="setting-main">
                              <div className="setting-label">{m.user.status}</div>
                            </div>
                            <div className="setting-control">
                              <span className="tag tag-ok" data-testid="user-status">
                                {m.server.signedIn}
                              </span>
                            </div>
                          </div>
                          <div className="setting-row">
                            <div className="setting-main">
                              <div className="setting-label">{m.user.accountId}</div>
                              <div className="setting-desc">{m.user.accountIdDesc}</div>
                            </div>
                            <div className="setting-control">
                              <code className="code-inline" data-testid="user-id">
                                {user?.id ?? '—'}
                              </code>
                            </div>
                          </div>
                          <div className="setting-row">
                            <div className="setting-main">
                              <div className="setting-label">{m.user.logout}</div>
                            </div>
                            <div className="setting-control">
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={logout}
                              >
                                {t.common.logout}
                              </button>
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                    {!loggedIn && loginError !== null && (
                      <ErrorNotice error={loginError} testID="login-error" />
                    )}
                  </div>
                </div>
                )}
                {settingsGroup === 'server' && (
                <div id="settings-server">
                  <div className="settings-group-head">
                    <h2 className="settings-group-title">{m.server.title}</h2>
                  </div>
                  <div className="settings-block">
                    <div className="settings-block-title">{m.server.connection}</div>
                    <div className="setting-card">
                      <div className="setting-row setting-row--stacked">
                        <div className="setting-main">
                          <div className="setting-label">{m.server.address}</div>
                        </div>
                        <div className="setting-control">
                          <input
                            className="input"
                            type="url"
                            inputMode="url"
                            spellCheck={false}
                            aria-label={m.server.address}
                            aria-invalid={serverUrlError !== null}
                            data-testid="server-url-input"
                            value={serverUrlDraft}
                            onChange={(event) => {
                              setServerUrlDraft(event.target.value);
                              if (serverUrlError !== null) setServerUrlError(null);
                            }}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') void saveServerUrl();
                            }}
                          />
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            data-testid="save-server-url"
                            onClick={() => void saveServerUrl()}
                          >
                            {m.server.saveAndConnect}
                          </button>
                        </div>
                        {loggedIn && (
                          <div className="setting-desc" data-testid="server-url-switch-warning">
                            {m.server.switchWarning}
                          </div>
                        )}
                        {serverUrlError !== null && (
                          <ErrorNotice
                            error={serverUrlError}
                            testID="server-url-error"
                            variant="compact"
                            className="setting-error"
                          />
                        )}
                      </div>
                      <div className="setting-row">
                        <div className="setting-main">
                          <div className="setting-label">{m.server.connectivity}</div>
                          <div className="setting-desc">
                            {serverHealth.state === 'online'
                              ? fillTemplate(m.server.connectedLatency, {
                                  latency: serverHealth.latency ?? 0,
                                })
                              : m.server.healthHint}
                          </div>
                        </div>
                        <div className="setting-control">
                          <span
                            data-testid="server-connectivity"
                            className={
                              serverHealth.state === 'online'
                                ? 'tag tag-ok'
                                : serverHealth.state === 'offline'
                                  ? 'tag tag-warn'
                                  : 'tag'
                            }
                          >
                            {serverHealth.state === 'checking'
                              ? m.server.checking
                              : serverHealth.state === 'online'
                                ? m.server.connected
                                : serverHealth.state === 'offline'
                                  ? m.server.unreachable
                                  : m.server.unchecked}
                          </span>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            data-testid="check-server"
                            onClick={() => setServerHealthNonce((value) => value + 1)}
                          >
                            {m.server.checkAgain}
                          </button>
                        </div>
                      </div>
                      <div className="setting-row">
                        <div className="setting-main">
                          <div className="setting-label">{m.user.status}</div>
                        </div>
                        <div className="setting-control">
                          <span className={!loggedIn ? 'tag' : 'tag tag-ok'}>
                            {!loggedIn ? m.server.signedOut : m.server.signedIn}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
                )}
                {settingsGroup === 'mobile' && (
                <div id="settings-mobile">
                  <div className="settings-group-head">
                    <h2 className="settings-group-title">{m.mobile.title}</h2>
                  </div>
                  {!loggedIn ? (
                    <div className="settings-block">
                      <div className="setting-card">
                        <div className="setting-row">
                          <div className="setting-main">
                            <div className="setting-label">{m.mobile.access}</div>
                            <div className="setting-desc">{m.mobile.loginRequired}</div>
                          </div>
                          <div className="setting-control">
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              data-testid="mobile-go-login"
                              onClick={onOpenAccount}
                            >
                              {t.common.goToLogin}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="settings-block">
                        <div className="setting-card">
                          <div className="mobile-status-row">
                            <div className={mobileStatusIconClass}>
                              <Icon name="wifi" />
                            </div>
                            <div className="setting-main">
                              <div className="mobile-status-title">
                                <span>{m.mobile.access}</span>
                                <span
                                  className={mobileStatusChipClass}
                                  data-testid="mobile-access-status"
                                  aria-live="polite"
                                >
                                  <span className={mobileStatusDotClass} />
                                  {mobileStatusText}
                                </span>
                              </div>
                              <div className="setting-desc">{mobileStatusDescription}</div>
                            </div>
                            <input
                              type="checkbox"
                              role="switch"
                              className="switch-input"
                              aria-label={m.mobile.enableAria}
                              data-testid="mobile-access-toggle"
                              checked={mobileAccessEnabled}
                              disabled={mobileBusy}
                              onChange={(event) => {
                                if (event.target.checked) {
                                  void enableMobileAccess();
                                } else {
                                  void disableMobileAccess();
                                }
                              }}
                            />
                          </div>
                          {mobileAccessEnabled && (
                            <div className="mobile-url-row">
                              <span className="mobile-url-label">{m.mobile.accessUrl}</span>
                              <code className="mono" title={serverUrl}>
                                {serverUrl}
                              </code>
                              <button
                                type="button"
                                className="icon-btn"
                                aria-label={m.mobile.copyAccessUrl}
                                title={m.mobile.copyAccessUrl}
                                onClick={copyAccessUrl}
                              >
                                <Icon name={copiedField === 'url' ? 'check' : 'copy'} />
                              </button>
                            </div>
                          )}
                          {mobileAccessEnabled && mobileRelay.authLost && (
                            <div className="mobile-banner mobile-banner-warn">
                              <Icon name="alert-triangle" />
                              <div className="mobile-banner-body">
                                <strong>{m.mobile.relayAuthLost}</strong>
                                <span data-testid="mobile-access-last-error">
                                  {mobileRelay.lastError.length > 0
                                    ? mobileRelay.lastError
                                    : m.mobile.relayFallback}
                                </span>
                              </div>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={onOpenAccount}
                              >
                                {m.mobile.relogin}
                              </button>
                            </div>
                          )}
                          {mobileAccessEnabled &&
                            !mobileRelay.authLost &&
                            mobileRelay.lastError.length > 0 && (
                              <div
                                className="mobile-banner mobile-banner-warn"
                                data-testid="mobile-access-last-error"
                              >
                                <Icon name="alert-triangle" />
                                <div className="mobile-banner-body">
                                  <span>{mobileRelay.lastError}</span>
                                </div>
                              </div>
                            )}
                        </div>
                      </div>

                      {mobileAccessEnabled && (
                        <HostPowerCard
                          status={hostPower}
                          keepAwake={settings.keepAwake}
                          updateKeepAwake={(enabled) =>
                            updateSettings({ ...settings, keepAwake: enabled })
                          }
                          openPowerSettings={() => {
                            const request = window.agentgo?.openPowerSettings?.();
                            void request?.catch(() => undefined);
                          }}
                        />
                      )}

                      {!mobileAccessEnabled && (
                        <div className="mobile-disabled-hint">
                          <Icon name="info" />
                          <span>
                            {m.mobile.disabledHint}
                          </span>
                        </div>
                      )}

                      {mobileAccessEnabled && (
                        <>
                          <div className="settings-block">
                            <div className="settings-block-head">
                              <div className="settings-block-title">{m.mobile.scanAccess}</div>
                              <div className="settings-block-actions">
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  data-testid="toggle-permanent-credential"
                                  disabled={mobileBusy}
                                  onClick={() => void togglePermanentCredential()}
                                >
                                  <Icon name="shield" />
                                  {hasPermanentCredential
                                    ? m.mobile.revokePermanentCredential
                                    : m.mobile.generatePermanentCredential}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  data-testid="refresh-login-credential"
                                  disabled={mobileBusy || hasPermanentCredential}
                                  onClick={() => void refreshCredential()}
                                >
                                  <Icon
                                    name="refresh"
                                    className={credentialRefreshing ? 'ic is-spinning' : 'ic'}
                                  />
                                  {m.mobile.refreshCredential}
                                </button>
                              </div>
                            </div>
                            <div className="setting-card">
                              <div className="mobile-pair-body">
                                {loginCredentialPayload !== null && (
                                  <div
                                    className="login-qr"
                                    data-testid="login-qr"
                                    role="img"
                                    aria-label={m.mobile.qrAria}
                                  >
                                    <QRCodeSVG
                                      value={loginCredentialPayload}
                                      size={168}
                                      level="M"
                                    />
                                    <small>{m.mobile.qrCaption}</small>
                                  </div>
                                )}
                                <div className="mobile-pair-main">
                                  <ol className="mobile-steps">
                                    <li>
                                      <span className="mobile-step-num">1</span>
                                      <span>
                                        {m.mobile.step1}
                                      </span>
                                    </li>
                                    <li>
                                      <span className="mobile-step-num">2</span>
                                      <span>
                                        {m.mobile.step2}
                                      </span>
                                    </li>
                                  </ol>
                                  <div className="mobile-credential-head">
                                    <span className="mobile-credential-label">{m.mobile.credential}</span>
                                    {hasPermanentCredential && loginCredentialPayload !== null && (
                                      <span
                                        className="mobile-expiry"
                                        data-testid="login-credential-permanent"
                                      >
                                        <Icon name="shield" />
                                        {m.mobile.permanentCredentialValid}
                                      </span>
                                    )}
                                    {credentialExpiryLabel !== null && (
                                      <span
                                        className={
                                          credentialExpired
                                            ? 'mobile-expiry is-warn'
                                            : 'mobile-expiry'
                                        }
                                        data-testid="login-credential-expiry"
                                      >
                                        <Icon name="clock" />
                                        {credentialExpiryLabel}
                                      </span>
                                    )}
                                  </div>
                                  <div className="login-credential-row">
                                    <code
                                      className="login-credential mono"
                                      data-testid="login-credential"
                                    >
                                      {loginCredentialPayload ??
                                        (permanentCredentialMissing
                                          ? m.mobile.permanentCredentialMissing
                                          : m.mobile.credentialGenerating)}
                                    </code>
                                    {loginCredentialPayload !== null && (
                                      <button
                                        type="button"
                                        className="btn btn-ghost btn-sm"
                                        data-testid="copy-login-credential"
                                        onClick={copyCredential}
                                      >
                                        <Icon
                                          name={copiedField === 'credential' ? 'check' : 'copy'}
                                        />
                                        {copiedField === 'credential' ? t.common.copied : t.common.copy}
                                      </button>
                                    )}
                                  </div>
                                  {!(hasPermanentCredential && permanentCredentialMissing) && (
                                    <p className="mobile-pair-hint">
                                      {hasPermanentCredential
                                        ? m.mobile.permanentCredentialHint
                                        : m.mobile.credentialHint}
                                    </p>
                                  )}
                                  {credentialRefreshed && (
                                    <p
                                      className="mobile-pair-notice"
                                      role="status"
                                      data-testid="login-credential-refreshed"
                                    >
                                      <Icon name="check" />
                                      {m.mobile.credentialRefreshed}
                                    </p>
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>

                          <div className="settings-block">
                            <div className="settings-block-head">
                              <div className="settings-block-title">
                                {m.mobile.pairedDevices}
                                <span className="count-badge">{pairedDevices.length}</span>
                              </div>
                            </div>
                            <div className="setting-card">
                              {pairedDevices.map((device) => {
                                const pairedAt =
                                  device.pairedAt > 0n
                                    ? formatPairedAt(device.pairedAt, language)
                                    : null;
                                return (
                                  <div
                                    key={device.deviceId}
                                    className={
                                      revokeConfirmId === device.deviceId
                                        ? 'device-row is-confirming'
                                        : 'device-row'
                                    }
                                    data-testid={`paired-device-${device.deviceId}`}
                                  >
                                    <div className="icon-tile">
                                      <Icon name="smartphone" />
                                    </div>
                                    <div className="row-main">
                                      <div className="row-title">
                                        {device.deviceName || device.deviceId}
                                      </div>
                                      <div className="row-sub">
                                        <span className="mono" title={device.deviceId}>
                                          {shortDeviceId(device.deviceId)}
                                        </span>
                                        {pairedAt !== null ? ` · ${fillTemplate(m.mobile.pairedAt, { time: pairedAt })}` : ''}
                                      </div>
                                    </div>
                                    {revokeConfirmId === device.deviceId ? (
                                      <div className="row-actions">
                                        <span className="revoke-hint">
                                          {m.mobile.revokeHint}
                                        </span>
                                        <button
                                          type="button"
                                          className="btn btn-text btn-sm"
                                          data-testid="cancel-revoke-mobile-device"
                                          onClick={() => setRevokeConfirmId(null)}
                                        >
                                          {t.common.cancel}
                                        </button>
                                        <button
                                          type="button"
                                          className="btn btn-danger-ghost btn-sm"
                                          data-testid="confirm-revoke-mobile-device"
                                          disabled={mobileBusy}
                                          onClick={() => {
                                            setRevokeConfirmId(null);
                                            void revokeMobileDevice(device.deviceId);
                                          }}
                                        >
                                          {m.mobile.revoke}
                                        </button>
                                      </div>
                                    ) : (
                                      <div className="row-actions">
                                        <button
                                          type="button"
                                          className="btn btn-text btn-sm"
                                          data-testid={`revoke-mobile-device-${device.deviceId}`}
                                          disabled={mobileBusy}
                                          onClick={() => setRevokeConfirmId(device.deviceId)}
                                        >
                                          {m.mobile.revoke}
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                              {pairedDevices.length === 0 && (
                                <div className="mobile-empty-state">
                                  <div className="mobile-empty-icon">
                                    <Icon name="smartphone" />
                                  </div>
                                  <div className="mobile-empty-title">{m.mobile.emptyPaired}</div>
                                  <div className="mobile-empty-desc">
                                    {m.mobile.emptyPairedDesc}
                                  </div>
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="settings-block">
                            <div className="settings-block-head">
                              <div className="settings-block-title">{m.mobile.security}</div>
                            </div>
                            <div className="setting-card">
                              <div className="setting-row">
                                <div className="setting-main">
                                  <div className="setting-label">{m.mobile.resetKey}</div>
                                  <div className="setting-desc">
                                    {m.mobile.resetKeyDesc}
                                  </div>
                                </div>
                                <div className="setting-control">
                                  <button
                                    type="button"
                                    className="btn btn-danger-ghost btn-sm"
                                    data-testid="reset-pairing-key"
                                    disabled={mobileBusy}
                                    onClick={() => setResetPairingConfirm(true)}
                                  >
                                    {m.mobile.resetKey}
                                  </button>
                                </div>
                              </div>
                              {resetPairingConfirm && (
                                <div
                                  className="mobile-confirm-panel"
                                  data-testid="reset-pairing-key-confirm-panel"
                                >
                                  <Icon name="alert-triangle" />
                                  <span className="mobile-confirm-text">
                                    {pairedDevices.length > 0
                                      ? fillTemplate(m.mobile.resetConfirmWithDevices, {
                                          count: pairedDevices.length,
                                        })
                                      : m.mobile.resetConfirm}
                                  </span>
                                  <button
                                    type="button"
                                    className="btn btn-text btn-sm"
                                    data-testid="reset-pairing-key-cancel"
                                    onClick={() => setResetPairingConfirm(false)}
                                  >
                                    {t.common.cancel}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-danger-ghost btn-sm"
                                    data-testid="reset-pairing-key-confirm"
                                    disabled={mobileBusy}
                                    onClick={() => {
                                      setResetPairingConfirm(false);
                                      void resetMobilePairingKey();
                                    }}
                                  >
                                    {m.mobile.confirmReset}
                                  </button>
                                </div>
                              )}
                              {mobileNotice !== null && !resetPairingConfirm && (
                                <p
                                  className="mobile-result-notice"
                                  role="status"
                                  data-testid="mobile-access-notice"
                                >
                                  <Icon name="info" />
                                  {mobileNotice}
                                </p>
                              )}
                            </div>
                          </div>
                        </>
                      )}

                      {mobileError !== null && (
                        <ErrorNotice
                          error={mobileError}
                          testID="mobile-access-error"
                          variant="compact"
                          className="setting-error"
                        />
                      )}
                    </>
                  )}
                </div>
                )}
                {settingsGroup === 'storage' && (
                  <StorageSettingsSection client={client} />
                )}
                {settingsGroup === 'help' && (
                  <HelpFeedbackSection version={version} />
                )}
                {settingsGroup === 'about' && (
                <div id="settings-about">
                  <div className="settings-group-head">
                    <h2 className="settings-group-title">{m.groups.about.title}</h2>
                  </div>
                  <div className="about-hero">
                    <div className="about-logo">
                      <Icon name="spark" />
                    </div>
                    <div>
                      <div className="about-name">agentgo</div>
                      <div className="about-tag">{m.about.tagline}</div>
                    </div>
                    <span className="tag" data-testid="settings-about-version">
                      v{version}
                    </span>
                  </div>
                  <div className="settings-block">
                    <div className="setting-card">
                      <div className="setting-row">
                        <div className="setting-main">
                          <div className="setting-label">{m.about.version}</div>
                          <div className="setting-desc">{fillTemplate(m.about.versionDesc, { version })}</div>
                        </div>
                        <span className="tag tag-ok">{m.about.stable}</span>
                      </div>
                      <div className="setting-row" data-testid="settings-about-commit">
                        <div className="setting-main">
                          <div className="setting-label">{m.about.gitVersion}</div>
                          <div className="setting-desc mono" title={buildInfo?.commit}>
                            {formatGitVersion(buildInfo, t.common.buildInfo)}
                          </div>
                        </div>
                        <span className="tag">Git</span>
                      </div>
                      <div className="setting-row" data-testid="settings-about-build-time">
                        <div className="setting-main">
                          <div className="setting-label">{m.about.buildTime}</div>
                          <div className="setting-desc mono">{formatBuildTime(buildInfo, t.common.buildInfo)}</div>
                        </div>
                        <span className="tag">{m.about.build}</span>
                      </div>
                      <div className="setting-row">
                        <div className="setting-main">
                          <div className="setting-label">{m.about.build}</div>
                          <div className="setting-desc mono">macOS · aarch64</div>
                        </div>
                        <span className="tag">2026</span>
                      </div>
                      <div className="setting-row">
                        <div className="setting-main">
                          <div className="setting-label">{m.about.license}</div>
                          <div className="setting-desc">{m.about.licenseName}</div>
                        </div>
                        <span className="tag">MIT</span>
                      </div>
                    </div>
                  </div>
                  <UpdateSettingsSection />
                </div>
                )}
              </div>
            </div>
          </section>
  );
}
