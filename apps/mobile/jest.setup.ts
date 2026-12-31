globalThis.__AGENTGO_DISABLE_VIRTUALIZATION__ = true;

// FlashList v2 is New-Architecture-only and cannot mount under the Jest RN
// mock. Render its data model through ScrollView so virtualization wiring
// (keys, row renderer, header/footer/empty) stays testable.
jest.mock('@shopify/flash-list', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { ScrollView } = require('react-native');
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const FlashList = React.forwardRef((props: any, ref: any) => {
    React.useImperativeHandle(ref, () => ({
      scrollToEnd: () => undefined,
      scrollToOffset: () => undefined,
    }));
    const data = props.data ?? [];
    const renderItem = props.renderItem as any;
    return React.createElement(
      ScrollView,
      {
        testID: props.testID,
        contentContainerStyle: props.contentContainerStyle,
        style: props.style,
        refreshControl: props.refreshControl,
        onScroll: props.onScroll,
        onScrollEndDrag: props.onScrollEndDrag,
        onMomentumScrollEnd: props.onMomentumScrollEnd,
        onContentSizeChange: props.onContentSizeChange,
        onLayout: props.onLayout,
        maintainVisibleContentPosition: props.maintainVisibleContentPosition,
      },
      props.ListHeaderComponent,
      data.length === 0 ? props.ListEmptyComponent : null,
      ...data.map((item: any, index: number) =>
        React.createElement(React.Fragment, { key: index }, renderItem({ item, index })),
      ),
      props.ListFooterComponent,
    );
  });
  return { FlashList };
});
globalThis.__AGENTGO_IMMEDIATE_EVENTS__ = true;

import * as mockReact from 'react';
import { View as mockView } from 'react-native';
import mockSafeAreaContext from 'react-native-safe-area-context/jest/mock';

jest.mock('react-native-safe-area-context', () => mockSafeAreaContext);

jest.mock('expo-sqlite/kv-store', () => {
  const store = new Map<string, string>();
  return { getItemSync: (key: string) => store.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => store.set(key, value),
    setItemSync: (key: string, value: string) => store.set(key, value) };
});

const mockSecureStore = new Map<string, string>();

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecureStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureStore.delete(key);
  }),
}));

jest.mock('expo-localization', () => ({
  getLocales: () => [{ languageCode: 'zh', languageTag: 'zh-CN' }],
}));

jest.mock('expo/fetch', () => ({
  fetch: jest.fn(async () => {
    throw new Error('network disabled in tests');
  }),
}));

jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true })),
  requestMediaLibraryPermissionsAsync: jest.fn(async () => ({ granted: true })),
  launchCameraAsync: jest.fn(async () => ({ canceled: true, assets: [] })),
  launchImageLibraryAsync: jest.fn(async () => ({ canceled: true, assets: [] })),
}));

jest.mock('expo-camera', () => ({
  CameraView: () => null,
  useCameraPermissions: jest.fn(() => [
    { granted: true, canAskAgain: true, status: 'granted', expires: 'never' },
    jest.fn(async () => ({ granted: true, canAskAgain: true, status: 'granted', expires: 'never' })),
  ]),
}));

jest.mock('expo-clipboard', () => ({
  getStringAsync: jest.fn(async () => ''),
  setStringAsync: jest.fn(async () => true),
}));

jest.mock('expo-mail-composer', () => ({
  isAvailableAsync: jest.fn(async () => true),
  composeAsync: jest.fn(async () => ({ status: 'sent' })),
  getClients: jest.fn(() => []),
  MailComposerStatus: {
    UNDETERMINED: 'undetermined',
    SENT: 'sent',
    SAVED: 'saved',
    CANCELLED: 'cancelled',
  },
}));

jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));

jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn(async (uri: string) => ({
    uri: `${uri}-jpeg`,
    width: 1,
    height: 1,
  })),
  SaveFormat: { JPEG: 'jpeg' },
}));

jest.mock('expo-file-system/legacy', () => ({
  readAsStringAsync: jest.fn(async () =>
    Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'),
  ),
  EncodingType: { Base64: 'base64', UTF8: 'utf8' },
}));

jest.mock('expo-video', () => ({
  useVideoPlayer: jest.fn(() => ({
    loop: false,
    pause: jest.fn(),
    addListener: jest.fn(() => ({ remove: jest.fn() })),
  })),
  VideoView: (props: {
    testID?: string;
    nativeControls?: boolean;
    fullscreenOptions?: unknown;
    contentFit?: string;
  }) =>
    mockReact.createElement(mockView, {
      testID: props.testID,
      nativeControls: props.nativeControls,
      fullscreenOptions: props.fullscreenOptions,
      contentFit: props.contentFit,
    } as unknown as mockReact.ComponentProps<typeof mockView>),
}));

const mockWebView = {
  goBack: jest.fn(),
  reload: jest.fn(),
};

jest.mock('react-native-webview', () => {
  type MockProps = {
    testID?: string;
    source?: { uri?: string };
    onLoadStart?: () => void;
    onLoadEnd?: () => void;
    onNavigationStateChange?: (state: unknown) => void;
    onShouldStartLoadWithRequest?: (request: unknown) => boolean;
  };
  const WebView = mockReact.forwardRef(function MockWebView(
    props: MockProps,
    ref: mockReact.Ref<unknown>,
  ) {
    mockReact.useImperativeHandle(ref, () => ({
      goBack: mockWebView.goBack,
      reload: mockWebView.reload,
    }));
    return mockReact.createElement(mockView, {
      testID: props.testID,
      accessibilityLabel: props.source?.uri,
      onLoadStart: props.onLoadStart,
      onLoadEnd: props.onLoadEnd,
      onNavigationStateChange: props.onNavigationStateChange,
      onShouldStartLoadWithRequest: props.onShouldStartLoadWithRequest,
    } as unknown as mockReact.ComponentProps<typeof mockView>);
  });
  return { __esModule: true, WebView, default: WebView, __mock: mockWebView };
});

jest.mock('react-native-svg', () => {
  const Svg = (props: object) => mockReact.createElement(mockView, props);
  return {
    __esModule: true,
    default: Svg,
    Svg,
    Circle: () => null,
    Path: () => null,
  };
});

beforeEach(() => {
  mockSecureStore.clear();
  mockWebView.goBack.mockClear();
  mockWebView.reload.mockClear();
});
