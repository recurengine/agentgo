import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactElement,
  type Ref,
} from 'react';
import { BackHandler, Platform, Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  WebView,
  type WebViewNavigation,
  type WebViewProps,
} from 'react-native-webview';
import { useMessages } from '../../ui/i18n.js';
import { AppBar } from '../../ui/AppBar.js';
import { NavIcon } from '../../ui/icons.js';
import { useTheme } from '../../ui/theme.js';
import { isHttpUrl, openInSystemBrowser, urlHost } from './browser-url.js';

interface LoadRequest {
  url: string;
}

interface WebViewHandle {
  goBack: () => void;
  reload: () => void;
}

type BrowserWebViewProps = WebViewProps & { ref?: Ref<WebViewHandle> };

// react-native-webview 14 的类声明默认泛型让 JSX 推断出 `never` props；
// 这里按运行时实际形态收窄成普通组件，保留 ref 方法。
const BrowserWebView = WebView as unknown as ComponentType<BrowserWebViewProps>;

// WKWebView ignores window.open/_blank; route those navigations into the same
// webview so in-app browsing keeps working on iOS.
const TARGET_BLANK_SCRIPT = `
(function () {
  var originalOpen = window.open;
  window.open = function (url) {
    if (typeof url === 'string' && /^https?:\\/\\//i.test(url)) {
      window.location.href = url;
      return null;
    }
    return originalOpen ? originalOpen.apply(window, arguments) : null;
  };
  document.addEventListener('click', function (event) {
    var target = event.target;
    var anchor =
      target && typeof target.closest === 'function'
        ? target.closest('a[target="_blank"]')
        : null;
    if (!anchor || !/^https?:\\/\\//i.test(anchor.href)) return;
    event.preventDefault();
    window.location.href = anchor.href;
  }, true);
})();
true;
`;

export function BrowserScreen({
  initialUrl,
  onClose,
}: {
  initialUrl: string;
  onClose: () => void;
}): ReactElement {
  const { styles, colors } = useTheme();
  const m = useMessages();
  const webViewRef = useRef<WebViewHandle | null>(null);
  const [currentUrl, setCurrentUrl] = useState(initialUrl);
  const [pageTitle, setPageTitle] = useState('');
  const [canGoBack, setCanGoBack] = useState(false);
  const [loading, setLoading] = useState(true);

  const host = urlHost(currentUrl);
  const title = pageTitle.trim().length > 0 ? pageTitle.trim() : host;

  const handleBack = useCallback(() => {
    if (canGoBack) {
      webViewRef.current?.goBack();
      return;
    }
    onClose();
  }, [canGoBack, onClose]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      handleBack();
      return true;
    });
    return () => subscription.remove();
  }, [handleBack]);

  const handleNavigationStateChange = useCallback((state: WebViewNavigation) => {
    setCurrentUrl(state.url);
    setPageTitle(state.title);
    setCanGoBack(state.canGoBack);
    setLoading(state.loading);
  }, []);

  const shouldStartLoad = useCallback((request: LoadRequest) => {
    if (isHttpUrl(request.url) || request.url === 'about:blank') return true;
    // mailto:, tel:, intent:// etc. never run inside the webview.
    openInSystemBrowser(request.url);
    return false;
  }, []);

  return (
    <SafeAreaView
      style={styles.browserOverlay}
      edges={['top', 'bottom', 'left', 'right']}
      testID="in-app-browser"
    >
      <AppBar
        testID="browser-app-bar"
        title={title}
        loading={loading}
        onBack={handleBack}
        {...(title === host
          ? {}
          : { subtitle: <Text style={styles.browserSubtitle}>{host}</Text> })}
        right={
          <Pressable
            testID="browser-open-external"
            accessibilityRole="button"
            accessibilityLabel={m.chat.browser.openInSystemBrowser}
            style={styles.mBarButton}
            onPress={() => openInSystemBrowser(currentUrl)}
          >
            <NavIcon name="external-link" size={18} color={colors.text2} />
          </Pressable>
        }
      />
      <View style={styles.browserBody}>
        <BrowserWebView
          ref={webViewRef}
          testID="browser-webview"
          source={{ uri: initialUrl }}
          originWhitelist={['http://*', 'https://*']}
          setSupportMultipleWindows={false}
          style={styles.browserWebView}
          containerStyle={styles.browserWebView}
          onLoadStart={() => setLoading(true)}
          onLoadEnd={() => setLoading(false)}
          onNavigationStateChange={handleNavigationStateChange}
          onShouldStartLoadWithRequest={shouldStartLoad}
          renderError={() => (
            <View style={styles.browserError}>
              <Text style={styles.browserErrorTitle}>{m.chat.browser.loadFailed}</Text>
              <Pressable
                testID="browser-retry"
                accessibilityRole="button"
                style={styles.browserErrorRetry}
                onPress={() => webViewRef.current?.reload()}
              >
                <Text style={styles.browserErrorRetryText}>{m.chat.browser.retry}</Text>
              </Pressable>
            </View>
          )}
          {...(Platform.OS === 'ios' ? { injectedJavaScript: TARGET_BLANK_SCRIPT } : {})}
        />
      </View>
    </SafeAreaView>
  );
}
