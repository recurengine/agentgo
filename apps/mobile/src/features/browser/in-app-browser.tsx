import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { View } from 'react-native';
import { BrowserScreen } from './BrowserScreen.js';
import { isHttpUrl, openInSystemBrowser } from './browser-url.js';

export interface InAppBrowserApi {
  /** Opens http(s) URLs inside the app; other schemes go to the OS. */
  openExternalUrl: (url: string) => void;
}

const fallbackApi: InAppBrowserApi = {
  openExternalUrl: (url) => openInSystemBrowser(url),
};

const InAppBrowserContext = createContext<InAppBrowserApi>(fallbackApi);

/**
 * Without a provider (e.g. isolated component tests) links degrade to the
 * system browser, which is the pre-WebView behavior.
 */
export function useInAppBrowser(): InAppBrowserApi {
  return useContext(InAppBrowserContext);
}

export function InAppBrowserProvider({
  children,
}: {
  children: ReactNode;
}): ReactElement {
  const [url, setUrl] = useState<string | null>(null);

  const openExternalUrl = useCallback((href: string) => {
    const value = href.trim();
    if (isHttpUrl(value)) {
      setUrl(value);
      return;
    }
    // mailto:, tel: and custom schemes stay with the OS.
    openInSystemBrowser(value);
  }, []);

  const api = useMemo(() => ({ openExternalUrl }), [openExternalUrl]);
  const close = useCallback(() => setUrl(null), []);
  const browserOpen = url !== null;

  return (
    <InAppBrowserContext.Provider value={api}>
      <View style={{ flex: 1 }}>
        <View
          style={{ flex: 1 }}
          accessibilityElementsHidden={browserOpen}
          importantForAccessibility={browserOpen ? 'no-hide-descendants' : 'auto'}
        >
          {children}
        </View>
        {url !== null && <BrowserScreen key={url} initialUrl={url} onClose={close} />}
      </View>
    </InAppBrowserContext.Provider>
  );
}
