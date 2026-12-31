import { createContext, useContext } from 'react';
import type { ErrorKind } from '../../platform/errors.js';
import { describeError, errorLabels } from '../../platform/errors.js';
import { useLanguage, useMessages } from '../../ui/i18n.js';

/** Fault classes owned by the top connection banner. */
export type ConnectionNoticeFault = Extract<ErrorKind, 'connection' | 'desktop'>;

/**
 * Fault currently owned by the top connection banner.
 * `undefined` means there is no ConnectionNotice ancestor; `null` means the
 * banner container is mounted but no connection fault is currently shown.
 */
export const ConnectionNoticeContext = createContext<
  ConnectionNoticeFault | null | undefined
>(undefined);

export interface PageLoadError {
  /** Null when the global connection banner owns this failure. */
  error: unknown;
  covered: boolean;
}

/**
 * Connection and desktop-offline failures are owned by the global connection
 * banner for the whole page. Suppress them inline whenever the banner
 * container is mounted, even while the banner is temporarily inactive, so the
 * same failure never jumps between the top banner and a page-level notice.
 * Only whole-page/region load errors should use this; operation results
 * (send, delete, pagination, …) must stay next to the action.
 */
export function usePageLoadError(
  error: unknown,
  options: { serverUrl?: string } = {},
): PageLoadError {
  const connectionNotice = useContext(ConnectionNoticeContext);
  const m = useMessages();
  const language = useLanguage();
  if (error === null || error === undefined) {
    return { error, covered: false };
  }
  if (connectionNotice === undefined) {
    return { error, covered: false };
  }
  const info = describeError(
    error,
    options.serverUrl === undefined ? {} : { serverUrl: options.serverUrl },
    errorLabels(m, language),
  );
  // A page loader can observe transport failures or desktop-offline states
  // while the shared relay temporarily reports the other, so both kinds are
  // covered by the global banner container regardless of its active state.
  const covered = info.kind === 'connection' || info.kind === 'desktop';
  return { error: covered ? null : error, covered };
}
