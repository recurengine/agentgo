import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AvailabilityState, EffortLevel, type ModelAvailability } from '@agentgo/proto/daemon';
import type { Session } from '@agentgo/client/daemon';
import { App } from './App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  desktopSettings,
  fakeSession,
  type FakeDaemon,
} from './test-utils.js';

function model(
  providerId: string,
  modelId: string,
  options: {
    providerName?: string;
    providerOfficial?: boolean;
    state?: AvailabilityState;
    reasons?: string[];
    levels?: EffortLevel[];
  } = {},
): ModelAvailability {
  return {
    model: { providerId, modelId },
    providerName: options.providerName ?? 'Fake',
    providerOfficial: options.providerOfficial ?? true,
    state: options.state ?? AvailabilityState.AVAILABLE,
    effectiveEffortLevels: options.levels ?? [
      EffortLevel.LOW,
      EffortLevel.MEDIUM,
      EffortLevel.HIGH,
    ],
    reasons: options.reasons ?? [],
  } as unknown as ModelAvailability;
}

function unauthenticatedModel(
  providerId: string,
  modelId: string,
  options: { providerName?: string } = {},
): ModelAvailability {
  return model(providerId, modelId, {
    ...options,
    state: AvailabilityState.UNAVAILABLE,
    reasons: ['agent_not_authenticated'],
  });
}

async function renderApp(
  daemon: FakeDaemon,
  settings = desktopSettings(),
): Promise<void> {
  render(
    <App
      daemonClient={daemon.client}
      initialSettings={settings}
      storage={new MemoryStorage()}
    />,
  );
  const newSession = await screen.findByTestId('new-session');
  await waitFor(() => expect((newSession as HTMLButtonElement).disabled).toBe(false));
}

async function createSession(): Promise<void> {
  fireEvent.click(screen.getByTestId('new-session'));
  const dialog = await screen.findByTestId('project-session-dialog');
  await waitFor(() =>
    expect(
      within(dialog).getByTestId('project-agent').querySelectorAll('option').length,
    ).toBeGreaterThan(0),
  );
  fireEvent.click(within(dialog).getByTestId('project-sync-worktree'));
  fireEvent.click(within(dialog).getByTestId('create-project-session'));
  await waitFor(() =>
    expect(screen.getByTestId('session-status').textContent).toBe('completed'),
  );
}

function setSessionModelCalls(daemon: FakeDaemon): unknown[][] {
  return (
    daemon.calls.setSessionModel as unknown as { mock: { calls: unknown[][] } }
  ).mock.calls;
}

describe('[desktop-chat/unavailable-model-send-blocked] 不可用模型发送门禁', () => {
  it('未登录官方模型禁用发送、隐藏选项且 Enter 不启动 turn', async () => {
    const session = {
      ...fakeSession,
      desiredModel: { providerId: 'fake', modelId: 'one' },
      desiredEffort: EffortLevel.MEDIUM,
    } as unknown as Session;
    const daemon = createFakeDaemon({
      models: [unauthenticatedModel('fake', 'one')],
      session,
    });
    await renderApp(daemon);
    await createSession();
    const createCalls = (
      daemon.client.createProjectSession as unknown as {
        mock: { calls: unknown[][] };
      }
    ).mock.calls;
    const createRequest = createCalls.at(-1)?.[0] as
      | { model?: unknown; effort?: unknown }
      | undefined;
    expect(createRequest?.model).toBeUndefined();
    expect(createRequest?.effort).toBeUndefined();
    await waitFor(() =>
      expect(screen.getByTestId('model-tree-trigger-label').textContent ?? '').toContain(
        '未登录',
      ),
    );

    fireEvent.click(screen.getByTestId('model-tree-trigger'));
    expect(screen.queryByTestId('model-tree-model-fake/one')).toBeNull();
    expect(screen.getByTestId('model-tree-providers-empty').textContent ?? '').toContain(
      '官方模型未登录',
    );
    expect(screen.getByTestId('model-tree-models-empty').textContent ?? '').toContain(
      '官方模型未登录',
    );

    const input = screen.getByTestId('chat-input');
    const send = screen.getByTestId('send') as HTMLButtonElement;
    fireEvent.change(input, { target: { value: 'hi' } });
    expect(send.disabled).toBe(true);
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(screen.getByTestId('chat-notice').textContent ?? '').toContain('未登录'),
    );
    expect(daemon.calls.startTurn).not.toHaveBeenCalled();
  });
});

function hiddenOfficialWithCustomDaemon(): FakeDaemon {
  const session = {
    ...fakeSession,
    desiredModel: { providerId: 'anthropic', modelId: 'opus' },
    desiredEffort: EffortLevel.LOW,
  } as unknown as Session;
  return createFakeDaemon({
    models: [
      unauthenticatedModel('anthropic', 'opus', { providerName: 'Anthropic' }),
      unauthenticatedModel('anthropic', 'sonnet', { providerName: 'Anthropic' }),
      model('custom-1', 'kimi-k2', {
        providerName: 'Kimi CN',
        providerOfficial: false,
        levels: [EffortLevel.MEDIUM, EffortLevel.HIGH],
      }),
    ],
    session,
  });
}

describe('[desktop-chat/model-provider-auth-hidden] 未登录官方模型隐藏', () => {
  it('选择器不展示未登录官方模型，已添加供应商仍可选', async () => {
    const daemon = hiddenOfficialWithCustomDaemon();
    await renderApp(daemon);
    await createSession();

    await waitFor(() =>
      expect(screen.getByTestId('model-tree-trigger-label').textContent ?? '').toContain(
        'Kimi CN · kimi-k2',
      ),
    );
    fireEvent.click(screen.getByTestId('model-tree-trigger'));
    expect(screen.queryByTestId('model-tree-provider-anthropic')).toBeNull();
    expect(screen.queryByTestId('model-tree-model-anthropic/opus')).toBeNull();
    expect(screen.queryByTestId('model-tree-model-anthropic/sonnet')).toBeNull();
    expect(screen.getByTestId('model-tree-provider-custom-1')).toBeTruthy();
    expect(screen.getByTestId('model-tree-model-custom-1/kimi-k2')).toBeTruthy();
  });
});

describe('[desktop-chat/unavailable-current-model-fallback] 隐藏当前模型后自动回退', () => {
  it('自动回退到首个可用模型、同步会话、提示且只写入一次', async () => {
    const daemon = hiddenOfficialWithCustomDaemon();
    await renderApp(daemon);
    await createSession();

    await waitFor(() =>
      expect(daemon.calls.setSessionModel).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'session-1',
          model: { providerId: 'custom-1', modelId: 'kimi-k2' },
          effort: EffortLevel.MEDIUM,
          autoFallback: true,
        }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId('model-switch').textContent ?? '').toContain(
        '模型已调整为 kimi-k2',
      ),
    );
    expect(screen.queryByTestId('chat-notice')).toBeNull();
    expect(setSessionModelCalls(daemon)).toHaveLength(1);
  });
});

describe('[desktop-chat/model-provider-auth-empty] 未登录空态', () => {
  it('空态下调整强度不写回不可用模型', async () => {
    const session = {
      ...fakeSession,
      desiredModel: { providerId: 'anthropic', modelId: 'opus' },
      desiredEffort: EffortLevel.LOW,
    } as unknown as Session;
    const daemon = createFakeDaemon({
      models: [unauthenticatedModel('anthropic', 'opus', { providerName: 'Anthropic' })],
      session,
    });
    await renderApp(daemon);
    await createSession();

    await waitFor(() =>
      expect(screen.getByTestId('model-tree-trigger-label').textContent ?? '').toContain(
        '官方模型未登录',
      ),
    );
    fireEvent.click(screen.getByTestId('model-tree-trigger'));
    fireEvent.click(screen.getByTestId('model-tree-effort-high'));
    expect(screen.getByTestId('model-tree-trigger-label').textContent ?? '').toContain(
      '· high',
    );
    expect(daemon.calls.setSessionModel).not.toHaveBeenCalled();
  });
});

describe('[desktop-chat/model-provider-unavailable] 其他不可用原因', () => {
  it('仍显示并禁用', async () => {
    const session = {
      ...fakeSession,
      desiredModel: { providerId: 'fake', modelId: 'one' },
      desiredEffort: EffortLevel.MEDIUM,
    } as unknown as Session;
    const daemon = createFakeDaemon({
      models: [
        model('fake', 'one', {
          providerName: 'Fake',
          state: AvailabilityState.UNAVAILABLE,
          reasons: ['agent_no_model_switch'],
        }),
      ],
      session,
    });
    await renderApp(daemon);
    await createSession();

    await waitFor(() =>
      expect(screen.getByTestId('model-tree-trigger-label').textContent ?? '').toContain(
        '不支持切换',
      ),
    );
    fireEvent.click(screen.getByTestId('model-tree-trigger'));
    const option = screen.getByTestId('model-tree-model-fake/one') as HTMLButtonElement;
    expect(option.disabled).toBe(true);
    expect(option.textContent ?? '').toContain('不支持切换');
    expect(daemon.calls.setSessionModel).not.toHaveBeenCalled();
  });
});

describe('[desktop-chat/create-session-model] 创建会话不携带当前模型', () => {
  it('由 Daemon 按项目配置解析初始模型与 effort', async () => {
    const session = {
      ...fakeSession,
      desiredModel: { providerId: 'fake', modelId: 'one' },
      desiredEffort: EffortLevel.HIGH,
    } as unknown as Session;
    const daemon = createFakeDaemon({
      models: [model('fake', 'one')],
      session,
      defaultModel: {
        model: { providerId: 'fake', modelId: 'one' },
        effort: EffortLevel.MEDIUM,
      },
    });
    await renderApp(daemon, desktopSettings());
    await waitFor(() => expect(daemon.client.listModels).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByTestId('new-session'));
    const dialog = await screen.findByTestId('project-session-dialog');
    await waitFor(() =>
      expect(
        within(dialog).getByTestId('project-agent').querySelectorAll('option').length,
      ).toBeGreaterThan(0),
    );
    fireEvent.click(within(dialog).getByTestId('project-sync-worktree'));
    fireEvent.click(within(dialog).getByTestId('create-project-session'));
    await waitFor(() =>
      expect(daemon.client.createProjectSession).toHaveBeenCalledWith(
        expect.objectContaining({ agentId: 'fake-agent' }),
      ),
    );
    const request = (
      daemon.client.createProjectSession as unknown as { mock: { calls: Array<[Record<string, unknown>]> } }
    ).mock.calls.at(-1)?.[0];
    expect(request?.model).toBeUndefined();
    expect(request?.effort).toBeUndefined();
  });

  it('创建失败显示错误且不进入会话', async () => {
    const daemon = createFakeDaemon({ models: [model('fake', 'one')] });
    (
      daemon.client.createProjectSession as unknown as {
        mockRejectedValueOnce(error: unknown): void;
      }
    ).mockRejectedValueOnce(new Error('model unavailable: agent_not_authenticated'));
    await renderApp(daemon);
    fireEvent.click(screen.getByTestId('new-session'));
    const dialog = await screen.findByTestId('project-session-dialog');
    await waitFor(() =>
      expect(
        within(dialog).getByTestId('project-agent').querySelectorAll('option').length,
      ).toBeGreaterThan(0),
    );
    fireEvent.click(within(dialog).getByTestId('project-sync-worktree'));
    fireEvent.click(within(dialog).getByTestId('create-project-session'));
    await waitFor(() =>
      expect(
        within(dialog).getByTestId('project-session-error').textContent ?? '',
      ).toBe('操作失败，请重试'),
    );
    fireEvent.click(within(dialog).getByTestId('project-session-error-details'));
    expect(
      within(dialog).getByTestId('project-session-error-detail').textContent ?? '',
    ).toContain('agent_not_authenticated');
    expect(screen.getByTestId('project-session-dialog')).toBeTruthy();
  });
});

describe('[desktop-chat/default-model-hydration-active-session] 活动会话不被默认模型改写', () => {
  it('打开会话后修改默认模型，会话 desired 模型保持不变', async () => {
    const session = {
      ...fakeSession,
      desiredModel: { providerId: 'fake', modelId: 'one' },
      desiredEffort: EffortLevel.LOW,
    } as unknown as Session;
    const daemon = createFakeDaemon({
      models: [model('fake', 'one'), model('fake', 'two')],
      session,
      sessions: [session],
      defaultModel: {
        model: { providerId: 'fake', modelId: 'one' },
        effort: EffortLevel.LOW,
      },
    });
    await renderApp(daemon);

    fireEvent.click(await screen.findByTestId('session-session-1'));
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('completed'));
    await waitFor(() =>
      expect(
        screen.getByTestId('model-tree-trigger-label').textContent ?? '',
      ).toContain('Fake · one · low'),
    );

    fireEvent.click(screen.getByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-general'));
    const select = (await screen.findByTestId(
      'default-model-select',
    )) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe('fake/one'));
    fireEvent.change(select, { target: { value: 'fake/two' } });
    await waitFor(() =>
      expect(daemon.calls.setDefaultModel).toHaveBeenCalledWith(
        expect.objectContaining({
          model: expect.objectContaining({ providerId: 'fake', modelId: 'two' }),
        }),
      ),
    );

    fireEvent.click(screen.getByTestId('nav-sessions'));
    await waitFor(() =>
      expect(
        screen.getByTestId('model-tree-trigger-label').textContent ?? '',
      ).toContain('Fake · one · low'),
    );
    expect(daemon.calls.setSessionModel).not.toHaveBeenCalled();
  });
});
