import { AiSharingProvider } from '../features/privacy/AiSharing.js';
import type { ReactElement } from 'react';
import { render } from '@testing-library/react-native';
import type { MobileRelayClient, MobileRelayOptions } from '../platform/relay.js';
import { RelayProvider, type RelayOptions } from '../platform/relay-provider.js';

const noopCreateRelay = (): MobileRelayClient =>
  ({
    connect: async () => undefined,
    close: () => undefined,
    request: async () => ({}),
    subscribeSession: () => undefined,
    unsubscribeSession: () => undefined,
    listSessionEvents: async () => ({ events: [], lastSeq: 0 }),
    listSessionChanges: async () => ({ items: [], hasMore: false }),
  }) as unknown as MobileRelayClient;

/**
 * Mount a screen under the app-wide RelayProvider. Screens no longer own a
 * relay connection themselves, so tests that pass `relayOptions`/`createRelay`
 * must mount the provider that consumes them; screens without relay props get
 * a null-options provider and a no-op client.
 */
export function wrapWithRelay(element: ReactElement): ReactElement {
  const props = element.props as {
    relayOptions?: RelayOptions | null;
    createRelay?: (options: MobileRelayOptions) => MobileRelayClient;
  };
  const createRelay = props.createRelay ?? noopCreateRelay;
  const options = props.relayOptions ?? null;
  return (
    <RelayProvider options={options} createRelay={createRelay}>
      <AiSharingProvider>{element}</AiSharingProvider>
    </RelayProvider>
  );
}

export function renderWithRelay(element: ReactElement): ReturnType<typeof render> {
  return render(wrapWithRelay(element));
}
