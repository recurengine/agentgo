import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState, BackHandler, Platform } from 'react-native';
import {
  applyCheckFailure,
  applyForcedCheckResult,
  applyUpdateCheckResult,
  beginCheck,
  checkForcedUpdate,
  checkUpdate,
  failUpdate,
  initialUpdateState,
  isUpdateRequired,
  isValidDownloadTarget,
  startDownload,
  startInstalling,
  startVerifying,
  updateDownloadProgress,
  type UpdatePlatform,
  type UpdateState,
} from '@agentgo/client/updates';
import { aboutVersion, getBuildInfo } from '../../build-info.js';
import { mobileOsVersion } from '../../platform/device-label.js';
import { downloadApk, installApk } from '../../../modules/app-updater/src/index.js';

export interface UpdateContextValue {
  state: UpdateState;
  supported: boolean;
  canQuit: boolean;
  checkNow(): Promise<void>;
  startUpdate(): Promise<void>;
  quit(): void;
}

const noop = async (): Promise<void> => {};
export const UpdateContext = createContext<UpdateContextValue>({
  state: initialUpdateState(''),
  supported: false,
  canQuit: false,
  checkNow: noop,
  startUpdate: noop,
  quit: () => {},
});

interface UpdateConfig {
  baseUrl: string;
  platform: UpdatePlatform;
  arch: string;
  format: string;
  currentVersion: string;
}

function resolveConfig(serverUrl: string): UpdateConfig | null {
  // iOS installs and updates are managed by the App Store, including TestFlight.
  if (Platform.OS !== 'android') return null;
  const baseUrl = serverUrl.trim();
  const currentVersion = aboutVersion(getBuildInfo()).trim();
  if (baseUrl === '' || currentVersion === '') return null;
  return {
    baseUrl,
    platform: 'android',
    arch: 'arm64',
    format: 'apk',
    currentVersion,
  };
}

function errorMessage(caught: unknown): string {
  return caught instanceof Error && caught.message !== '' ? caught.message : 'unknown error';
}

export interface UpdateProviderProps {
  children: ReactNode;
  /** 当前应用服务地址；升级检查与业务请求使用同一地址。 */
  serverUrl?: string | undefined;
  /** 安装级设备标识；随启动升级检查发送。 */
  installId?: string | undefined;
  /** 已配对电脑 ID；随启动升级检查发送，空数组表示没有配对。 */
  computerIds?: readonly string[] | undefined;
}

export function UpdateProvider({
  children,
  serverUrl = '',
  installId = '',
  computerIds = [],
}: UpdateProviderProps): React.ReactElement {
  const config = useMemo(() => resolveConfig(serverUrl), [serverUrl]);
  const [state, setState] = useState<UpdateState>(() =>
    initialUpdateState(config?.currentVersion ?? aboutVersion(getBuildInfo()).trim()),
  );
  const stateRef = useRef(state);
  const checkingRef = useRef(false);
  const lastForcedCheckRef = useRef(0);
  const lastCheckKindRef = useRef<'forced' | 'manual'>('forced');
  const recheckOnActiveRef = useRef(false);
  const profileRef = useRef({ installId, computerIds });
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  useEffect(() => {
    profileRef.current = { installId, computerIds };
  }, [installId, computerIds]);

  const runForcedCheck = useCallback(
    async (force = false): Promise<void> => {
      if (config === null) return;
      if (checkingRef.current) return;
      const now = Date.now();
      if (!force && now - lastForcedCheckRef.current < 30_000) return;
      checkingRef.current = true;
      lastForcedCheckRef.current = now;
      lastCheckKindRef.current = 'forced';
      setState((current) => beginCheck(current));
      try {
        const profile = profileRef.current;
        const result = await checkForcedUpdate({
          baseUrl: config.baseUrl,
          platform: config.platform,
          arch: config.arch,
          format: config.format,
          currentVersion: config.currentVersion,
          profile: {
            installId: profile.installId,
            os: Platform.OS,
            osVersion: mobileOsVersion(),
            computerIds: profile.computerIds,
          },
        });
        setState((current) => applyForcedCheckResult(current, result));
      } catch (caught) {
        setState((current) => applyCheckFailure(current, errorMessage(caught)));
      } finally {
        checkingRef.current = false;
      }
    },
    [config],
  );

  const runUpdateCheck = useCallback(async (): Promise<void> => {
    if (config === null) return;
    if (checkingRef.current) return;
    checkingRef.current = true;
    lastCheckKindRef.current = 'manual';
    setState((current) => beginCheck(current));
    try {
      const result = await checkUpdate({
        baseUrl: config.baseUrl,
        platform: config.platform,
        arch: config.arch,
        format: config.format,
        currentVersion: config.currentVersion,
      });
      setState((current) => applyUpdateCheckResult(current, result));
    } catch (caught) {
      setState((current) => applyCheckFailure(current, errorMessage(caught)));
    } finally {
      checkingRef.current = false;
    }
  }, [config]);

  useEffect(() => {
    if (config === null) return;
    const timer = setTimeout(() => {
      void runForcedCheck(true);
    }, 0);
    return () => clearTimeout(timer);
  }, [config, runForcedCheck]);

  useEffect(() => {
    if (config === null) return;
    const subscription = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      const force = recheckOnActiveRef.current;
      recheckOnActiveRef.current = false;
      void runForcedCheck(force);
    });
    return () => subscription.remove();
  }, [config, runForcedCheck]);

  useEffect(() => {
    if (config === null) return;
    const timer = setInterval(() => {
      if (AppState.currentState === 'active' && stateRef.current.status === 'error') {
        if (lastCheckKindRef.current === 'forced') {
          void runForcedCheck(true);
        } else {
          void runUpdateCheck();
        }
      }
    }, 30_000);
    return () => clearInterval(timer);
  }, [config, runForcedCheck, runUpdateCheck]);

  const checkNow = useCallback(async (): Promise<void> => {
    await runUpdateCheck();
  }, [runUpdateCheck]);

  const startUpdate = useCallback(async (): Promise<void> => {
    if (config === null) return;
    const current = stateRef.current;
    const target = current.latest;
    if (target === null || !isValidDownloadTarget(target, config.platform)) {
      setState((s) => failUpdate(s, 'invalid update target'));
      return;
    }
    setState((s) => startDownload(s));
    try {
      const path = await downloadApk(
        target.downloadUrl,
        target.sha256,
        target.sizeBytes,
        (progress) => setState((s) => updateDownloadProgress(s, progress)),
      );
      setState((s) => startVerifying(s));
      const launched = await installApk(path);
      if (!launched) {
        setState((s) => failUpdate(s, 'install_permission'));
        return;
      }
      recheckOnActiveRef.current = true;
      setState((s) => startInstalling(s));
    } catch (caught) {
      setState((s) => failUpdate(s, errorMessage(caught)));
    }
  }, [config]);

  const quit = useCallback((): void => {
    if (Platform.OS === 'android') BackHandler.exitApp();
  }, []);

  const value = useMemo<UpdateContextValue>(
    () => ({
      state,
      supported: config !== null,
      canQuit: Platform.OS === 'android',
      checkNow,
      startUpdate,
      quit,
    }),
    [state, config, checkNow, startUpdate, quit],
  );

  return <UpdateContext.Provider value={value}>{children}</UpdateContext.Provider>;
}

export function useAppUpdate(): UpdateContextValue {
  return useContext(UpdateContext);
}

export { isUpdateRequired };
