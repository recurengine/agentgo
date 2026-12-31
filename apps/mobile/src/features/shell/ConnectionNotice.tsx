import { useEffect, useRef, useState } from 'react';
import { useSharedRelay } from '../../platform/relay-provider.js';
import { useLanguage, useMessages } from '../../ui/i18n.js';
import { describeError, errorLabels, type ErrorInfo } from '../../platform/errors.js';
import { ErrorNotice } from '../../ui/error-notice.js';
import {
  ConnectionNoticeContext,
  type ConnectionNoticeFault,
} from './connection-notice-context.js';
import { ConnectingNotice } from './ConnectingNotice.js';

export interface ConnectionNoticeProps {
  /** App-level error (startup refresh, pairing, manual refresh). */
  appError?: string | null;
  /** True while the app-level retry request is in flight. */
  appBusy?: boolean;
  serverUrl?: string;
  onRetryApp?: () => void;
  /** Clear the app-level connection error after the relay recovers. */
  onClearAppError?: () => void;
  testID?: string;
  children?: React.ReactNode;
}

/**
 * App-level connection banner. Owns the single surface for relay errors and
 * de-duplicates app-level errors that share the same root cause.
 */
export function ConnectionNotice({
  appError = null,
  appBusy = false,
  serverUrl,
  onRetryApp,
  onClearAppError,
  testID = 'app-error',
  children,
}: ConnectionNoticeProps): React.ReactElement | null {
  const relay = useSharedRelay();
  const m = useMessages();
  const language = useLanguage();
  const labels = errorLabels(m, language);
  const [relayRetrying, setRelayRetrying] = useState(false);
  const wasReady = useRef(relay?.ready === true);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const context = serverUrl === undefined ? {} : { serverUrl };
  const relayInfo = relay?.error ? describeError(relay.error, context, labels) : null;
  const appInfo = appError ? describeError(appError, context, labels) : null;

  let info: ErrorInfo | null = appInfo ?? relayInfo;
  let source: 'relay' | 'app' | null =
    appInfo !== null ? 'app' : relayInfo !== null ? 'relay' : null;
  if (appInfo !== null && relayInfo !== null) {
    if (appInfo.kind === 'connection') {
      info = relayInfo;
      source = 'relay';
    } else {
      info = appInfo;
      source = 'app';
    }
  }
  // The relay socket can be healthy while the desktop is unreachable; surface
  // that state even though there is no transport error to describe.
  if (info === null && relay?.ready === true && relay.desktopStatus === 'offline') {
    info = describeError('desktop offline', context, labels);
    source = 'relay';
  }

  useEffect(() => {
    setRelayRetrying(false);
    if (retryTimer.current !== null) {
      clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
  }, [relay?.error, relay?.ready]);

  useEffect(
    () => () => {
      if (retryTimer.current !== null) clearTimeout(retryTimer.current);
    },
    [],
  );

  useEffect(() => {
    const ready = relay?.ready === true;
    if (ready && !wasReady.current && appInfo?.kind === 'connection') {
      onClearAppError?.();
      onRetryApp?.();
    }
    wasReady.current = ready;
  }, [relay?.ready, appInfo?.kind, onClearAppError, onRetryApp]);

  if (info === null && relay?.reconnecting !== true) {
    return (
      <ConnectionNoticeContext.Provider value={null}>
        {children}
      </ConnectionNoticeContext.Provider>
    );
  }

  if (info === null) {
    return (
      <ConnectionNoticeContext.Provider value={null}>
        <ConnectingNotice />
        {children}
      </ConnectionNoticeContext.Provider>
    );
  }

  const retrying = source === 'relay' ? relayRetrying : appBusy;
  const onRetry =
    source === 'relay'
      ? () => {
          setRelayRetrying(true);
          relay?.retry?.();
          if (retryTimer.current !== null) clearTimeout(retryTimer.current);
          retryTimer.current = setTimeout(() => {
            retryTimer.current = null;
            setRelayRetrying(false);
          }, 2000);
        }
      : onRetryApp;

  const retryingHint =
    source === 'relay' &&
    relay?.desktopStatus === 'connecting' &&
    info.kind === 'connection'
      ? m.errors.reconnecting
      : undefined;
  const hint =
    retryingHint === undefined
      ? info.hint
      : info.hint === undefined
        ? retryingHint
        : `${retryingHint} ${info.hint}`;
  const displayInfo: ErrorInfo =
    source === 'relay' && relay?.desktopStatus === 'connecting' && info.kind === 'connection'
      ? {
          ...info,
          title: m.errors.connectionLost,
          ...(hint === undefined ? {} : { hint }),
        }
      : { ...info, ...(hint === undefined ? {} : { hint }) };

  const fault: ConnectionNoticeFault | null =
    displayInfo.kind === 'connection' || displayInfo.kind === 'desktop'
      ? displayInfo.kind
      : null;

  return (
    <ConnectionNoticeContext.Provider value={fault}>
      <ErrorNotice
        error={displayInfo}
        variant="banner"
        {...(onRetry === undefined ? {} : { onRetry })}
        retrying={retrying}
        {...(serverUrl === undefined ? {} : { serverUrl })}
        testID={testID}
      />
      {children}
    </ConnectionNoticeContext.Provider>
  );
}
