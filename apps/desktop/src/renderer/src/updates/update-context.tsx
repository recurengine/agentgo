import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { initialUpdateState } from '@agentgo/client/updates';
import { aboutVersion, getDesktopBuildInfo } from '../lib/build-info.js';
import type { DesktopUpdateSnapshot } from '../../../shared/updates.js';

export interface DesktopUpdateContextValue {
  snapshot: DesktopUpdateSnapshot;
  checkNow(): Promise<void>;
  startUpdate(): Promise<void>;
  quit(): void;
}

const NO_SNAPSHOT: DesktopUpdateSnapshot = {
  supported: false,
  canQuit: true,
  state: initialUpdateState(''),
};

const noop = async (): Promise<void> => {};
const UpdateContext = createContext<DesktopUpdateContextValue>({
  snapshot: NO_SNAPSHOT,
  checkNow: noop,
  startUpdate: noop,
  quit: () => {},
});

export function DesktopUpdateProvider({ children }: { children: ReactNode }): React.ReactElement {
  const api = typeof window === 'undefined' ? undefined : window.agentgo?.updates;
  const [snapshot, setSnapshot] = useState<DesktopUpdateSnapshot>(() => {
    if (api === undefined) return NO_SNAPSHOT;
    return {
      supported: true,
      canQuit: true,
      state: initialUpdateState(aboutVersion(getDesktopBuildInfo())),
    };
  });

  useEffect(() => {
    if (api === undefined) return;
    let active = true;
    void api.getState().then((next) => {
      if (active) setSnapshot(next);
    });
    const unsubscribe = api.onStateChange(setSnapshot);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [api]);

  const checkNow = useCallback(async (): Promise<void> => {
    await api?.check();
  }, [api]);
  const startUpdate = useCallback(async (): Promise<void> => {
    await api?.start();
  }, [api]);
  const quit = useCallback((): void => {
    api?.quit();
  }, [api]);

  const value = useMemo<DesktopUpdateContextValue>(
    () => ({ snapshot, checkNow, startUpdate, quit }),
    [snapshot, checkNow, startUpdate, quit],
  );
  return <UpdateContext.Provider value={value}>{children}</UpdateContext.Provider>;
}

export function useDesktopUpdate(): DesktopUpdateContextValue {
  return useContext(UpdateContext);
}
