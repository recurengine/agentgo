import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { renderWithRelay } from '../../../testing/render.js';
import type { MobileSession } from '@agentgo/core/mobile';
import type { MobileRelayClient } from '../../../platform/relay';
import { SessionsScreen } from '../SessionsScreen';

const relayOptions = {
  serverUrl: 'http://127.0.0.1:1',
  computerId: 'c1',
  getAccessToken: async () => 'token',
  deviceId: 'd1',
  pairingKey: 'pairing-key',
};

const sessions: MobileSession[] = Array.from({ length: 40 }, (_, index) => ({
  id: `s-${index}`,
  agentId: 'fake-agent',
  status: 'completed',
  title: `Session ${index}`,
  projectId: 'p1',
  createdAt: 1_000 + index,
  updatedAt: 2_000 + index,
  lastUserMessageAt: 2_000 + index,
  lastSeq: 1,
}));

afterEach(() => {
  globalThis.__AGENTGO_DISABLE_VIRTUALIZATION__ = true;
});

describe('sessions list virtualization', () => {
  it('renders through FlashList and keeps selection working', async () => {
    globalThis.__AGENTGO_DISABLE_VIRTUALIZATION__ = false;
    const fake = {
      connect: jest.fn(async () => undefined),
      request: jest.fn(async (method: string) => {
        if (method === 'list_sessions') return { sessions };
        if (method === 'list_projects') {
          return {
            projects: [
              {
                id: 'p1',
                name: 'Demo',
                path: '/demo',
                currentBranch: 'main',
                sessionCount: sessions.length,
                branchCount: 0,
                worktreeCount: 0,
              },
            ],
          };
        }
        return {};
      }),
      close: jest.fn(),
    };
    const onSelect = jest.fn();
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake as unknown as MobileRelayClient}
        onSelect={onSelect}
      />,
    );
    expect(view.getByTestId('sessions-list')).toBeTruthy();
    await waitFor(() => {
      expect(view.getByTestId('session-row-s-0')).toBeTruthy();
      expect(view.getAllByText('Demo').length).toBeGreaterThan(0);
    });
    await act(async () => {
      await Promise.resolve();
    });
    await fireEvent.press(view.getByTestId('session-row-s-0'));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 's-0' }), 'Demo');
  });
});
