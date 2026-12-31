import type { ErrorNoticeProps } from '../../ui/error-notice.js';
import { ErrorNotice } from '../../ui/error-notice.js';
import { usePageLoadError } from './connection-notice-context.js';

export type PageLoadErrorNoticeProps = Omit<ErrorNoticeProps, 'error'> & {
  error: unknown;
};

/**
 * Primary load-failure notice that yields to an active top connection banner.
 * Must be rendered below the ConnectionNotice that owns the page content.
 */
export function PageLoadErrorNotice({
  error,
  serverUrl,
  ...props
}: PageLoadErrorNoticeProps): React.ReactElement | null {
  const state = usePageLoadError(
    error,
    serverUrl === undefined ? {} : { serverUrl },
  );
  if (state.error === null) return null;
  return (
    <ErrorNotice
      error={state.error}
      {...(serverUrl === undefined ? {} : { serverUrl })}
      {...props}
    />
  );
}
