import type { ReactNode } from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react-native';
import type { MobileAiRecipient } from '@agentgo/core/mobile';
import type { MobileRelayClient, MobileRelayOptions } from '../../../platform/relay';
import { SessionScreen } from '../../sessions/SessionScreen';
import { AiSharingControls, AiSharingProvider, SharingCancelled, useAiSharing } from '../AiSharing';

const options = {
  serverUrl: 'https://example.org', computerId: 'one', deviceId: 'device',
  getAccessToken: async () => null, pairingKey: 'fixture',
};
const first: MobileAiRecipient = {
  id: 'a'.repeat(64), provider: 'Example', model: 'demo', origin: 'https://gateway.example.org', idle: false,
};

function decision(allow: boolean) {
  return jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
    buttons?.[allow ? 1 : 0]?.onPress?.();
  });
}

const wrapper = ({ children }: { children: ReactNode }) => (
  <AiSharingProvider>{children}</AiSharingProvider>
);

afterEach(() => jest.restoreAllMocks());

describe('[mobile-privacy/authorize] informed AI sharing', () => {
  it('keeps the draft on refusal and on an older computer, and submits only after confirmation', async () => {
    const alert = decision(false);
    let available = true;
    const request = jest.fn(async (method: string, _params: Record<string, unknown>) => {
      if (method === 'get_ai_recipient') return available ? first : {};
      if (method === 'get_session') return {
        session: { id: 's1', agentId: 'fake-agent', title: 'Demo', status: 'completed',
          createdAt: 1, updatedAt: 1, lastUserMessageAt: 1, lastSeq: 0 }, storeEpoch: 'epoch',
      };
      if (method === 'list_agents') return { agents: [] };
      if (method === 'list_models') return { models: [] };
      if (method === 'start_turn') return { turn: { id: 't1', status: 'running' } };
      return {};
    });
    const createRelay = (callbacks: MobileRelayOptions) => ({
      connect: async () => callbacks.onConnected?.(),
      close: jest.fn(), subscribeSession: jest.fn(), unsubscribeSession: jest.fn(), request,
      listSessionEvents: async () => ({ events: [], firstSeq: 0, lastSeq: 0 }),
    }) as unknown as MobileRelayClient;
    const view = await render(
      <AiSharingProvider>
        <SessionScreen sessionId="s1" relayOptions={options} createRelay={createRelay} />
        <AiSharingControls />
      </AiSharingProvider>,
    );
    await waitFor(() => expect(view.getByTestId('session-status')).toHaveTextContent('completed'));
    expect(alert).not.toHaveBeenCalled();
    expect(view.getByTestId('ai-consent-status')).toHaveTextContent(/暂无有效授权/);
    await fireEvent.changeText(view.getByTestId('chat-input'), 'review my changes');
    const send = () => fireEvent.press(view.getByTestId('send'));
    await send();
    await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    expect(alert.mock.calls[0]?.[1]).toContain(first.origin);
    expect(alert.mock.calls[0]?.[1]).toContain(first.provider);
    expect(alert.mock.calls[0]?.[1]).toContain('项目文件');
    expect(request).toHaveBeenCalledWith('get_ai_recipient', { sessionId: 's1' });
    expect(JSON.stringify(request.mock.calls)).not.toContain('review my changes');
    expect(view.getByTestId('chat-input').props.value).toBe('review my changes');
    available = false;
    await send();
    await waitFor(() => expect(view.getByTestId('session-error')).toBeTruthy());
    expect(request.mock.calls.some(([method]) => method === 'start_turn')).toBe(false);
    expect(view.getByTestId('chat-input').props.value).toBe('review my changes');
    available = true;
    decision(true);
    await send();
    await waitFor(() => expect(request).toHaveBeenCalledWith('start_turn', expect.objectContaining({
      aiRecipientId: first.id, input: 'review my changes',
    })));
    expect(view.getByTestId('ai-consent-status')).toHaveTextContent(/已同意向 AI 服务共享数据/);
    await fireEvent.press(view.getByTestId('ai-revoke'));
    expect(view.queryByTestId('ai-revoke')).toBeNull();
    expect(view.getByTestId('ai-consent-status')).toHaveTextContent(/暂无有效授权/);
  });

  it('asks once across sessions and changed recipients, and again after revocation', async () => {
    const alert = decision(true);
    const relay = { request: jest.fn().mockResolvedValue(first) };
    const { result } = await renderHook(useAiSharing, { wrapper });
    await act(async () => {
      await result.current.authorize(relay, 's', 'start_turn');
      await result.current.authorize(relay, 'other', 'start_turn');
      await result.current.authorize(relay, 's', 'steer_turn');
      await result.current.authorize(relay, 's', 'respond_permission');
    });
    expect(alert).toHaveBeenCalledTimes(1);
    expect(result.current.acknowledged).toBe(true);
    relay.request.mockResolvedValue({ ...first, id: 'b'.repeat(64), model: 'other' });
    let guard: Awaited<ReturnType<typeof result.current.authorize>> | undefined;
    await act(async () => {
      guard = await result.current.authorize(relay, 's', 'set_session_model', { modelId: 'other', providerId: 'p' });
    });
    expect(guard).toEqual({ aiRecipientId: 'b'.repeat(64) });
    expect(alert).toHaveBeenCalledTimes(1);
    expect(relay.request).toHaveBeenLastCalledWith('get_ai_recipient', {
      sessionId: 's', switching: true, model: { modelId: 'other', providerId: 'p' },
    });
    await act(async () => result.current.revoke());
    expect(result.current.acknowledged).toBe(false);
    relay.request.mockResolvedValue(first);
    await act(async () => { await result.current.authorize(relay, 's', 'respond_plan_approval'); });
    expect(alert).toHaveBeenCalledTimes(2);
  });

  it('remembers the acknowledgement across app restarts', async () => {
    const alert = decision(true);
    const relay = { request: jest.fn().mockResolvedValue(first) };
    const firstMount = await renderHook(useAiSharing, { wrapper });
    await act(async () => { await firstMount.result.current.authorize(relay, 's', 'start_turn'); });
    expect(alert).toHaveBeenCalledTimes(1);
    await firstMount.unmount();
    const secondMount = await renderHook(useAiSharing, { wrapper });
    await waitFor(() => expect(secondMount.result.current.acknowledged).toBe(true));
    await act(async () => {
      await secondMount.result.current.authorize(relay, 'fresh-session', 'start_turn');
    });
    expect(alert).toHaveBeenCalledTimes(1);
    expect(relay.request).toHaveBeenLastCalledWith('get_ai_recipient', { sessionId: 'fresh-session' });
    await secondMount.unmount();
  });

  it('rejects missing or unsafe summaries and does not accept idle as an authorization to send', async () => {
    const alert = decision(true);
    const { result } = await renderHook(useAiSharing, { wrapper });
    for (const data of [{}, null, { ...first, origin: 'https://example.org/path' },
      { ...first, provider: 'fake\nname' }, { ...first, id: 'idle', idle: true }]) {
      const relay = { request: jest.fn().mockResolvedValue(data) };
      await expect(result.current.authorize(relay, 's', 'start_turn')).rejects.toThrow();
    }
    const idle = { request: jest.fn().mockResolvedValue({ id: 'idle', idle: true }) };
    await expect(result.current.authorize(idle, 's', 'set_session_mode')).resolves.toEqual({ aiRecipientId: 'idle' });
    expect(alert).not.toHaveBeenCalled();
  });

  it('cancels a pending confirmation when revoked', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const relay = { request: jest.fn().mockResolvedValue(first) };
    const { result } = await renderHook(useAiSharing, { wrapper });
    let pending: Promise<unknown> = Promise.resolve();
    await act(async () => { pending = result.current.authorize(relay, 's', 'start_turn'); });
    await waitFor(() => expect(alert).toHaveBeenCalled());
    await act(async () => { result.current.revoke(); });
    alert.mock.calls[0]?.[2]?.[1]?.onPress?.();
    await expect(pending).rejects.toBeInstanceOf(SharingCancelled);
    expect(result.current.acknowledged).toBe(false);
  });
});
