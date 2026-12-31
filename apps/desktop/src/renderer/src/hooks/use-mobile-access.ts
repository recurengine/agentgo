import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import type { Language, Messages } from '@agentgo/i18n';
import type { PairedDevice } from '@agentgo/proto/server';
import { buildMobileLoginCredential } from '@agentgo/core/mobile-login';
import { fillTemplate } from '@agentgo/i18n';
import type { CloudUi } from '../lib/cloud-ui.js';
import { describeDesktopError, type ErrorInfo } from '../lib/errors.js';
import type { NavKey } from '../shell/nav.js';
import {
  OFFLINE_MOBILE_RELAY,
  type MobileRelayState,
  type SettingsGroup,
} from '../settings/types.js';

export interface UseMobileAccessOptions {
  client: DaemonClient | null;
  cloudUi: CloudUi | null;
  loggedIn: boolean;
  userId: string | null;
  nav: NavKey;
  settingsGroup: SettingsGroup;
  serverUrl: string;
  language: Language;
  t: Messages;
  serverEpochRef: MutableRefObject<number>;
  serverConfigGateRef: MutableRefObject<Promise<void>>;
}

export interface MobileAccessController {
  mobileAccessEnabled: boolean;
  mobileRelay: MobileRelayState;
  setMobileRelay: Dispatch<SetStateAction<MobileRelayState>>;
  mobileBusy: boolean;
  mobileError: ErrorInfo | null;
  enableMobileAccess: () => Promise<void>;
  refreshMobileLoginCredential: () => Promise<boolean>;
  disableMobileAccess: () => Promise<void>;
  createPermanentLoginCredential: () => Promise<void>;
  revokePermanentLoginCredential: () => Promise<void>;
  hasPermanentCredential: boolean;
  permanentCredentialMissing: boolean;
  loginCredentialPayload: string | null;
  loginCredentialExpiresAt: number | null;
  pairedDevices: PairedDevice[];
  revokeMobileDevice: (deviceId: string) => Promise<void>;
  resetMobilePairingKey: () => Promise<void>;
  mobileNotice: string | null;
  /** Clear mobile relay/credential state after logout or a server switch. */
  resetMobileAccess(clearComputerId: boolean): void;
}

/** 移动端访问设置页打开期间的 Daemon 中继状态刷新间隔。 */
const MOBILE_RELAY_POLL_MS = 2_000;
/** 已配对设备没有推送通道；页面打开期间按同一节奏轮询服务端。 */
const PAIRED_DEVICES_POLL_MS = MOBILE_RELAY_POLL_MS;

/** 永久凭证原文只在生成时返回一次；按服务器、账号和电脑保存在本机用于再次展示。 */
const PERMANENT_CREDENTIAL_STORAGE_PREFIX = 'agentgo.desktop.permanent-login-credential:';

function permanentCredentialStorageKey(
  serverUrl: string,
  userId: string,
  computerId: bigint,
): string {
  return `${PERMANENT_CREDENTIAL_STORAGE_PREFIX}${encodeURIComponent(serverUrl)}:${encodeURIComponent(userId)}:${computerId.toString()}`;
}

function readStoredPermanentCredential(
  serverUrl: string,
  userId: string | null,
  computerId: bigint,
): string | null {
  if (userId === null) return null;
  try {
    const value = globalThis.localStorage?.getItem(
      permanentCredentialStorageKey(serverUrl, userId, computerId),
    );
    return value !== null && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function storePermanentCredential(
  serverUrl: string,
  userId: string | null,
  computerId: bigint,
  credential: string,
): void {
  if (userId === null) return;
  try {
    globalThis.localStorage?.setItem(
      permanentCredentialStorageKey(serverUrl, userId, computerId),
      credential,
    );
  } catch {
    // 本机存储不可用时仍可在当前页面展示，重启后需要撤销再生成。
  }
}

function clearStoredPermanentCredential(
  serverUrl: string,
  userId: string | null,
  computerId: bigint,
): void {
  if (userId === null) return;
  try {
    globalThis.localStorage?.removeItem(
      permanentCredentialStorageKey(serverUrl, userId, computerId),
    );
  } catch {
    // 忽略本机存储清理失败；服务端记录已经撤销。
  }
}

/** Owns mobile access relay state, login credentials and paired devices. */
export function useMobileAccess({
  client,
  cloudUi,
  loggedIn,
  userId,
  nav,
  settingsGroup,
  serverUrl,
  language,
  t,
  serverEpochRef,
  serverConfigGateRef,
}: UseMobileAccessOptions): MobileAccessController {
  const [mobileRelay, setMobileRelay] = useState<MobileRelayState>(OFFLINE_MOBILE_RELAY);
  const mobileAccessEnabled = mobileRelay.enabled;
  const [pairingKey, setPairingKey] = useState<string | null>(null);
  const [mobileNotice, setMobileNotice] = useState<string | null>(null);
  const [loginCredential, setLoginCredential] = useState<string | null>(null);
  const [loginCredentialExpiresAt, setLoginCredentialExpiresAt] = useState<number | null>(null);
  const [hasPermanentCredential, setHasPermanentCredential] = useState(false);
  const [permanentCredential, setPermanentCredential] = useState<string | null>(null);
  const [pairedDevices, setPairedDevices] = useState<PairedDevice[]>([]);
  const [computerId, setComputerId] = useState<bigint | null>(null);
  const [mobileBusy, setMobileBusy] = useState(false);
  const [mobileError, setMobileError] = useState<ErrorInfo | null>(null);
  /** 生成或撤销凭证后递增，忽略此前发出的配对状态轮询响应。 */
  const pairedStateVersionRef = useRef(0);

  const activeCredential = hasPermanentCredential ? permanentCredential : loginCredential;
  const loginCredentialPayload = useMemo(() => {
    if (activeCredential === null || pairingKey === null) return null;
    try {
      return buildMobileLoginCredential({
        serverUrl,
        credential: activeCredential,
        pairingKey,
      });
    } catch {
      return null;
    }
  }, [activeCredential, pairingKey, serverUrl]);
  const permanentCredentialMissing = hasPermanentCredential && permanentCredential === null;

  const resetMobileAccess = (clearComputerId: boolean): void => {
    pairedStateVersionRef.current += 1;
    setMobileRelay(OFFLINE_MOBILE_RELAY);
    setPairingKey(null);
    setMobileNotice(null);
    setLoginCredential(null);
    setLoginCredentialExpiresAt(null);
    setHasPermanentCredential(false);
    setPermanentCredential(null);
    setPairedDevices([]);
    if (clearComputerId) setComputerId(null);
  };

  const refreshPairedDevices = async (id: bigint): Promise<boolean | null> => {
    if (cloudUi === null) return null;
    const epoch = serverEpochRef.current;
    const response = await cloudUi.mobile.listPairedDevices({ computerId: id });
    if (epoch !== serverEpochRef.current) return null;
    setPairedDevices(response.devices);
    const hasPermanent = response.hasPermanentCredential === true;
    setHasPermanentCredential(hasPermanent);
    if (hasPermanent) {
      setPermanentCredential(readStoredPermanentCredential(serverUrl, userId, id));
      setLoginCredential(null);
      setLoginCredentialExpiresAt(null);
    } else {
      setPermanentCredential(null);
    }
    return hasPermanent;
  };

  const createMobileLoginCredential = async (id: bigint): Promise<void> => {
    if (cloudUi === null) return;
    const epoch = serverEpochRef.current;
    const response = await cloudUi.mobile.createLoginCredential({ computerId: id });
    if (epoch !== serverEpochRef.current) return;
    setLoginCredential(response.credential.length === 0 ? null : response.credential);
    setLoginCredentialExpiresAt(Number(response.expiresAt));
  };

  /** 先读取这台电脑的凭证类型；永久凭证存在时不能再用一次性凭证覆盖它。 */
  const loadMobileCredentialState = async (id: bigint): Promise<void> => {
    const permanent = await refreshPairedDevices(id);
    if (permanent === null || permanent) return;
    await createMobileLoginCredential(id);
  };

  const enableMobileAccess = async (): Promise<void> => {
    await serverConfigGateRef.current;
    if (client === null || cloudUi === null || !loggedIn) return;
    const epoch = serverEpochRef.current;
    setMobileBusy(true);
    setMobileError(null);
    try {
      const info = await client.getMobileRelayInfo({});
      if (epoch !== serverEpochRef.current) return;
      setComputerId(info.computerId);
      setPairingKey(info.pairingKey.length === 0 ? null : info.pairingKey);
      setMobileNotice(null);
      await client.setMobileRelay({ enabled: true });
      if (epoch !== serverEpochRef.current) return;
      const updated = await client
        .getMobileRelayInfo({})
        .catch(() => ({ ...info, enabled: true }));
      if (epoch !== serverEpochRef.current) return;
      setComputerId(updated.computerId);
      setPairingKey(updated.pairingKey.length === 0 ? null : updated.pairingKey);
      setMobileRelay({
        enabled: updated.enabled,
        connected: updated.connected,
        authLost: updated.authLost,
        lastError: updated.lastError,
      });
      await loadMobileCredentialState(updated.computerId);
    } catch (error) {
      if (epoch === serverEpochRef.current) {
        setMobileError(describeDesktopError(error, t, language, { serverUrl }));
      }
    } finally {
      setMobileBusy(false);
    }
  };

  const disableMobileAccess = async (): Promise<void> => {
    if (client === null) return;
    setMobileBusy(true);
    setMobileError(null);
    try {
      await client.setMobileRelay({ enabled: false });
      pairedStateVersionRef.current += 1;
      setMobileRelay(OFFLINE_MOBILE_RELAY);
      setPairingKey(null);
      setMobileNotice(null);
      setLoginCredential(null);
      setLoginCredentialExpiresAt(null);
      setHasPermanentCredential(false);
      setPermanentCredential(null);
      setPairedDevices([]);
    } catch (error) {
      setMobileError(describeDesktopError(error, t, language, { serverUrl }));
    } finally {
      setMobileBusy(false);
    }
  };

  const refreshMobileLoginCredential = async (): Promise<boolean> => {
    if (computerId === null || hasPermanentCredential) return false;
    const epoch = serverEpochRef.current;
    setMobileBusy(true);
    try {
      await createMobileLoginCredential(computerId);
      return true;
    } catch (error) {
      if (epoch === serverEpochRef.current) {
        setMobileError(describeDesktopError(error, t, language, { serverUrl }));
      }
      return false;
    } finally {
      setMobileBusy(false);
    }
  };

  const createPermanentLoginCredential = async (): Promise<void> => {
    if (computerId === null || cloudUi === null) return;
    const epoch = serverEpochRef.current;
    setMobileBusy(true);
    setMobileError(null);
    try {
      const response = await cloudUi.mobile.createLoginCredential({
        computerId,
        permanent: true,
      });
      if (epoch !== serverEpochRef.current) return;
      if (response.credential.length === 0) return;
      storePermanentCredential(serverUrl, userId, computerId, response.credential);
      pairedStateVersionRef.current += 1;
      setHasPermanentCredential(true);
      setPermanentCredential(response.credential);
      setLoginCredential(null);
      setLoginCredentialExpiresAt(null);
    } catch (error) {
      if (epoch === serverEpochRef.current) {
        setMobileError(describeDesktopError(error, t, language, { serverUrl }));
      }
    } finally {
      setMobileBusy(false);
    }
  };

  const revokePermanentLoginCredential = async (): Promise<void> => {
    if (computerId === null || cloudUi === null) return;
    const epoch = serverEpochRef.current;
    setMobileBusy(true);
    setMobileError(null);
    try {
      await cloudUi.mobile.revokeLoginCredential({ computerId });
      if (epoch !== serverEpochRef.current) return;
      clearStoredPermanentCredential(serverUrl, userId, computerId);
      pairedStateVersionRef.current += 1;
      setHasPermanentCredential(false);
      setPermanentCredential(null);
      setLoginCredential(null);
      setLoginCredentialExpiresAt(null);
      await createMobileLoginCredential(computerId);
    } catch (error) {
      if (epoch === serverEpochRef.current) {
        setMobileError(describeDesktopError(error, t, language, { serverUrl }));
      }
    } finally {
      setMobileBusy(false);
    }
  };

  const revokeMobileDevice = async (deviceId: string): Promise<void> => {
    if (computerId === null || cloudUi === null) return;
    const epoch = serverEpochRef.current;
    setMobileBusy(true);
    try {
      await cloudUi.mobile.revokePairing({ computerId, deviceId });
      if (epoch !== serverEpochRef.current) return;
      await refreshPairedDevices(computerId);
    } catch (error) {
      if (epoch === serverEpochRef.current) {
        setMobileError(describeDesktopError(error, t, language, { serverUrl }));
      }
    } finally {
      setMobileBusy(false);
    }
  };

  const resetMobilePairingKey = async (): Promise<void> => {
    if (client === null) return;
    setMobileBusy(true);
    setMobileError(null);
    setMobileNotice(null);
    try {
      const result = await client.resetMobilePairingKey({});
      setLoginCredential(null);
      setLoginCredentialExpiresAt(null);
      setPairingKey(result.pairingKey.length === 0 ? null : result.pairingKey);
      const info = await client.getMobileRelayInfo({});
      setComputerId(info.computerId);
      setMobileRelay({
        enabled: info.enabled,
        connected: info.connected,
        authLost: info.authLost,
        lastError: info.lastError,
      });
      await loadMobileCredentialState(info.computerId);
      setMobileNotice(
        result.allRevoked
          ? t.desktop.errors.pairingResetSuccess
          : fillTemplate(t.desktop.errors.pairingResetPartial, {
              error: result.revocationError || t.desktop.errors.unknownError,
            }),
      );
    } catch (error) {
      setMobileError(describeDesktopError(error, t, language, { serverUrl }));
    } finally {
      setMobileBusy(false);
    }
  };

  // 设置页恢复：以 Daemon 的 enabled/connected/authLost 为准，并在已开启时
  // 恢复凭证与设备列表，避免停留在“生成中”。永久凭证存在时不会重新生成一次性凭证。
  useEffect(() => {
    if (client === null || !loggedIn || nav !== 'settings') return;
    let cancelled = false;
    const epoch = serverEpochRef.current;
    void (async () => {
      try {
        if (cloudUi === null) return;
        let info = await client.getMobileRelayInfo({});
        if (cancelled || epoch !== serverEpochRef.current) return;
        if (info.enabled && info.authLost) {
          // Daemon 标记认证失败但云会话已登录：重新 provision 中继。
          await client.setMobileRelay({ enabled: true });
          if (cancelled || epoch !== serverEpochRef.current) return;
          info = await client.getMobileRelayInfo({});
          if (cancelled || epoch !== serverEpochRef.current) return;
        }
        setComputerId(info.computerId);
        setPairingKey(info.pairingKey.length === 0 ? null : info.pairingKey);
        setMobileRelay({
          enabled: info.enabled,
          connected: info.connected,
          authLost: info.authLost,
          lastError: info.lastError,
        });
        if (!info.enabled) {
          setPairingKey(null);
          return;
        }
        await loadMobileCredentialState(info.computerId);
      } catch {
        // 恢复失败时保留 Daemon 报告的状态，等待用户或下次进入重试。
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, nav, loggedIn, cloudUi]);

  // 已配对设备没有推送通道：设置页保持打开时轮询服务端，手机扫码配对后
  // 列表与计数在数秒内出现，不必重启桌面端。失败静默，等待下一次轮询收敛。
  useEffect(() => {
    if (
      cloudUi === null ||
      !loggedIn ||
      nav !== 'settings' ||
      settingsGroup !== 'mobile' ||
      !mobileAccessEnabled ||
      computerId === null
    ) {
      return undefined;
    }
    let cancelled = false;
    const timer = setInterval(() => {
      const epoch = serverEpochRef.current;
      const stateVersion = pairedStateVersionRef.current;
      void cloudUi.mobile
        .listPairedDevices({ computerId })
        .then((response) => {
          if (
            cancelled ||
            epoch !== serverEpochRef.current ||
            stateVersion !== pairedStateVersionRef.current
          ) {
            return;
          }
          setPairedDevices(response.devices);
          const hasPermanent = response.hasPermanentCredential === true;
          setHasPermanentCredential(hasPermanent);
          if (hasPermanent) {
            setPermanentCredential(readStoredPermanentCredential(serverUrl, userId, computerId));
            setLoginCredential(null);
            setLoginCredentialExpiresAt(null);
          } else {
            setPermanentCredential(null);
          }
        })
        .catch(() => undefined);
    }, PAIRED_DEVICES_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [cloudUi, nav, loggedIn, settingsGroup, mobileAccessEnabled, computerId]);

  // 设置页保持打开时轮询 Daemon 中继状态：覆盖启用后 socket 异步连上、运行中
  // 掉线与自动重连，避免「连接中…／在线」停留在陈旧状态。
  useEffect(() => {
    if (client === null || !loggedIn || nav !== 'settings' || settingsGroup !== 'mobile') {
      return undefined;
    }
    let cancelled = false;
    const timer = setInterval(() => {
      void client
        .getMobileRelayInfo({})
        .then((info) => {
          if (cancelled) return;
          setMobileRelay({
            enabled: info.enabled,
            connected: info.connected,
            authLost: info.authLost,
            lastError: info.lastError,
          });
        })
        .catch(() => undefined);
    }, MOBILE_RELAY_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [client, nav, loggedIn, settingsGroup, setMobileRelay]);

  return {
    mobileAccessEnabled,
    mobileRelay,
    setMobileRelay,
    mobileBusy,
    mobileError,
    enableMobileAccess,
    refreshMobileLoginCredential,
    disableMobileAccess,
    createPermanentLoginCredential,
    revokePermanentLoginCredential,
    hasPermanentCredential,
    permanentCredentialMissing,
    loginCredentialPayload,
    loginCredentialExpiresAt: hasPermanentCredential ? null : loginCredentialExpiresAt,
    pairedDevices,
    revokeMobileDevice,
    resetMobilePairingKey,
    mobileNotice,
    resetMobileAccess,
  };
}
