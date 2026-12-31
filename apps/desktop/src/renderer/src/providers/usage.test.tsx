import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  ProviderUsageKind,
  ProviderUsageState,
  ProviderUsageWindowStatus,
  type CustomProvider,
  type OfficialSubscription,
  type ProviderUsage,
} from '@agentgo/proto/daemon';
import { App } from '../App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  createFakeServer,
  desktopSettings,
  fakeProvider,
} from '../test-utils.js';

function usage(
  id: string,
  overrides: Record<string, unknown> = {},
): ProviderUsage {
  const { kind: kindOverride, ...rest } = overrides;
  const kind =
    (kindOverride as ProviderUsageKind | undefined) ?? ProviderUsageKind.ADDED_PROVIDER;
  return {
    ref: { kind, id },
    state: ProviderUsageState.AVAILABLE,
    reason: '',
    planName: '',
    amounts: [],
    windows: [],
    fetchedAt: 1n,
    stale: false,
    staleReason: '',
    ...rest,
  } as unknown as ProviderUsage;
}

function officialSubscription(
  overrides: Partial<OfficialSubscription> = {},
): OfficialSubscription {
  return {
    agentId: 'claude',
    agentName: 'Claude Code',
    providerName: 'Anthropic',
    installed: true,
    authenticated: true,
    subscriptionLogin: true,
    loginStatus: 'authenticated',
    planName: '',
    ...overrides,
  } as unknown as OfficialSubscription;
}

const balanceUsage = usage('deepseek-1', {
  amounts: [
    {
      id: 'cny',
      label: 'CNY',
      unit: 'CNY',
      total: '110.00',
      granted: '10.00',
      toppedUp: '100.00',
      used: '',
    },
  ],
});

const windowUsage = usage('deepseek-1', {
  windows: [
    {
      id: 'five_hour',
      label: '5 小时',
      usedPercent: 30,
      resetsAt: BigInt(Date.now() + 3_600_000),
      status: ProviderUsageWindowStatus.OK,
      usedValueUsd: '',
      maxValueUsd: '',
    },
  ],
});

function deepSeekProvider(): CustomProvider {
  return {
    ...fakeProvider,
    providerId: 'deepseek-1',
    name: 'DeepSeek',
    presetId: 'deepseek',
    regionId: 'cn',
    category: 'cn_official',
  } as unknown as CustomProvider;
}

function renderPage(daemon: ReturnType<typeof createFakeDaemon>): void {
  const server = createFakeServer();
  render(
    <App
      daemonClient={daemon.client}
      createServer={() => server.server}
      initialSettings={desktopSettings()}
      storage={new MemoryStorage()}
    />,
  );
}

describe('[provider-catalogs/provider-groups] 供应商列表分组', () => {
  it('官方订阅在前、已添加供应商在后，列表项展示余量摘要', async () => {
    const daemon = createFakeDaemon({
      providers: [deepSeekProvider()],
      providerUsages: [balanceUsage],
      officialSubscriptions: [officialSubscription()],
      officialUsages: [
        usage('claude', {
          kind: ProviderUsageKind.OFFICIAL_SUBSCRIPTION,
          windows: [
            {
              id: 'five_hour',
              label: '5 小时',
              usedPercent: 20,
              resetsAt: 0n,
              status: ProviderUsageWindowStatus.OK,
              usedValueUsd: '',
              maxValueUsd: '',
            },
            {
              id: 'weekly_limit',
              label: '每周',
              usedPercent: 0,
              resetsAt: 0n,
              status: ProviderUsageWindowStatus.OK,
              usedValueUsd: '',
              maxValueUsd: '',
            },
          ],
        }),
      ],
    });
    renderPage(daemon);
    fireEvent.click(await screen.findByTestId('nav-providers'));
    await screen.findByTestId('provider-group-official');
    const officialGroup = screen.getByTestId('provider-group-official');
    const addedGroup = screen.getByTestId('provider-group-added');
    expect(
      officialGroup.compareDocumentPosition(addedGroup) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByTestId('official-subscription-claude')).toBeTruthy();
    expect(await screen.findByText(/余额 ¥110\.00/)).toBeTruthy();
    expect(await screen.findByText(/5h 80%/)).toBeTruthy();
    expect(await screen.findByText(/week 100%/)).toBeTruthy();
  });

  it('未登录的官方订阅仍可见并显示未登录', async () => {
    const daemon = createFakeDaemon({
      providers: [deepSeekProvider()],
      officialSubscriptions: [
        officialSubscription({ authenticated: false, loginStatus: 'unauthenticated' }),
      ],
    });
    renderPage(daemon);
    fireEvent.click(await screen.findByTestId('nav-providers'));
    await screen.findByTestId('official-subscription-claude');
    expect(screen.getAllByText('未登录').length).toBeGreaterThan(0);
  });
});

describe('[provider-usage/detail-display] 供应商详情余量', () => {
  it('展示金额、窗口、剩余百分比与重置时间', async () => {
    const daemon = createFakeDaemon({
      providers: [deepSeekProvider()],
      providerUsages: [windowUsage],
    });
    renderPage(daemon);
    fireEvent.click(await screen.findByTestId('nav-providers'));
    await screen.findByTestId('provider-usage-block');
    expect(screen.getByTestId('usage-window-five_hour').textContent).toContain('剩余 70%');
    expect(screen.getByTestId('usage-window-five_hour').textContent).toContain('5h');
    expect(screen.getByTestId('usage-window-five_hour').textContent).toContain('重置');
  });

  it('unsupported 不显示余量块，配置行提示未识别', async () => {
    const daemon = createFakeDaemon({
      providers: [deepSeekProvider()],
      providerUsages: [
        usage('deepseek-1', {
          state: ProviderUsageState.UNSUPPORTED,
          reason: 'unsupported_provider',
        }),
      ],
    });
    renderPage(daemon);
    fireEvent.click(await screen.findByTestId('nav-providers'));
    await screen.findByTestId('provider-detail');
    await waitFor(() =>
      expect(screen.getByTestId('provider-usage-config-row').textContent).toContain(
        '未识别，可手动配置',
      ),
    );
    expect(screen.queryByTestId('provider-usage-block')).toBeNull();
  });
});

describe('[desktop-management/providers-usage-config] 用量查询配置', () => {
  it('打开配置、选择适配器并保存', async () => {
    const daemon = createFakeDaemon({
      providers: [deepSeekProvider()],
      providerUsages: [balanceUsage],
    });
    renderPage(daemon);
    fireEvent.click(await screen.findByTestId('nav-providers'));
    fireEvent.click(await screen.findByTestId('provider-usage-config'));
    await screen.findByTestId('provider-usage-config-dialog');
    fireEvent.change(screen.getByTestId('usage-config-adapter'), {
      target: { value: 'opencode-go' },
    });
    fireEvent.click(screen.getByTestId('save-usage-config'));
    await waitFor(() =>
      expect(daemon.calls.setProviderUsageConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: 'deepseek-1',
          enabled: true,
          adapter: 'opencode-go',
        }),
      ),
    );
    await waitFor(() =>
      expect(screen.queryByTestId('provider-usage-config-dialog')).toBeNull(),
    );
  });

  it('取消不提交配置', async () => {
    const daemon = createFakeDaemon({
      providers: [deepSeekProvider()],
      providerUsages: [balanceUsage],
    });
    renderPage(daemon);
    fireEvent.click(await screen.findByTestId('nav-providers'));
    fireEvent.click(await screen.findByTestId('provider-usage-config'));
    await screen.findByTestId('provider-usage-config-dialog');
    fireEvent.click(screen.getByTestId('cancel-usage-config'));
    expect(screen.queryByTestId('provider-usage-config-dialog')).toBeNull();
    expect(daemon.calls.setProviderUsageConfig).not.toHaveBeenCalled();
  });

  it('[desktop-management/providers-usage-template] 选择模板填充规则、清空适配器并保存回显', async () => {
    const newApiRecipe = {
      schemaVersion: 1,
      label: 'NewAPI 余额',
      request: { method: 'GET', path: '/api/usage/token/', auth: 'bearer' },
      extract: {
        amounts: [
          {
            id: { const: 'balance' },
            label: { const: '余额' },
            unit: { const: 'USD' },
            total: { div: [{ path: 'quota' }, { const: 500000 }] },
          },
        ],
      },
    };
    const daemon = createFakeDaemon({
      providers: [deepSeekProvider()],
      providerUsages: [balanceUsage],
      usageConfig: {
        enabled: true,
        adapter: '',
        baseUrl: '',
        variant: '',
        organizationId: '',
        projectId: '',
        hasExtraCredentials: false,
        detectedAdapter: 'deepseek-balance',
        adapters: [
          { id: 'deepseek-balance', label: 'DeepSeek 余额' },
        ],
        template: '',
        customRecipeJson: '',
        templates: [
          {
            id: 'newapi',
            label: 'NewAPI 余额',
            recipeJson: JSON.stringify(newApiRecipe),
          },
          {
            id: 'custom',
            label: '自定义声明式规则',
            recipeJson: JSON.stringify({
              ...newApiRecipe,
              label: '自定义用量规则',
              request: { method: 'GET', path: '/v1/balance', auth: 'bearer' },
            }),
          },
        ],
      } as never,
    });
    renderPage(daemon);
    fireEvent.click(await screen.findByTestId('nav-providers'));
    fireEvent.click(await screen.findByTestId('provider-usage-config'));
    await screen.findByTestId('provider-usage-config-dialog');
    fireEvent.change(screen.getByTestId('usage-config-adapter'), {
      target: { value: 'deepseek-balance' },
    });
    fireEvent.change(screen.getByTestId('usage-config-template'), {
      target: { value: 'newapi' },
    });
    expect((screen.getByTestId('usage-config-adapter') as HTMLSelectElement).value).toBe('');
    expect(
      (screen.getByTestId('usage-config-custom-recipe') as HTMLTextAreaElement).value,
    ).toContain('/api/usage/token/');
    fireEvent.click(screen.getByTestId('save-usage-config'));
    await waitFor(() =>
      expect(daemon.calls.setProviderUsageConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: 'deepseek-1',
          adapter: '',
          template: 'newapi',
          customRecipeJson: expect.stringContaining('/api/usage/token/'),
        }),
      ),
    );
    await waitFor(() =>
      expect(screen.queryByTestId('provider-usage-config-dialog')).toBeNull(),
    );

    fireEvent.click(await screen.findByTestId('provider-usage-config'));
    await screen.findByTestId('provider-usage-config-dialog');
    expect(
      (screen.getByTestId('usage-config-template') as HTMLSelectElement).value,
    ).toBe('newapi');
    expect(
      (screen.getByTestId('usage-config-custom-recipe') as HTMLTextAreaElement).value,
    ).toContain('/api/usage/token/');
  });

  it('[desktop-management/providers-usage-template] 清空模板时自定义规则适配器恢复自动识别', async () => {
    const daemon = createFakeDaemon({
      providers: [deepSeekProvider()],
      providerUsages: [balanceUsage],
      usageConfig: {
        enabled: true,
        adapter: '',
        baseUrl: '',
        variant: '',
        organizationId: '',
        projectId: '',
        hasExtraCredentials: false,
        detectedAdapter: 'deepseek-balance',
        adapters: [
          { id: 'deepseek-balance', label: 'DeepSeek 余额' },
          { id: 'custom-usage', label: '自定义规则' },
        ],
        template: '',
        customRecipeJson: '',
        templates: [
          {
            id: 'newapi',
            label: 'NewAPI 余额',
            recipeJson: JSON.stringify({ schemaVersion: 1, label: 'NewAPI 余额' }),
          },
        ],
      } as never,
    });
    renderPage(daemon);
    fireEvent.click(await screen.findByTestId('nav-providers'));
    fireEvent.click(await screen.findByTestId('provider-usage-config'));
    await screen.findByTestId('provider-usage-config-dialog');
    fireEvent.change(screen.getByTestId('usage-config-template'), {
      target: { value: 'newapi' },
    });
    fireEvent.change(screen.getByTestId('usage-config-adapter'), {
      target: { value: 'custom-usage' },
    });
    fireEvent.change(screen.getByTestId('usage-config-template'), {
      target: { value: '' },
    });
    expect((screen.getByTestId('usage-config-adapter') as HTMLSelectElement).value).toBe('');
    fireEvent.click(screen.getByTestId('save-usage-config'));
    await waitFor(() =>
      expect(daemon.calls.setProviderUsageConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: 'deepseek-1',
          adapter: '',
          template: '',
          customRecipeJson: '',
        }),
      ),
    );
  });

  it('[desktop-management/providers-usage-template-invalid] 非法规则 JSON 阻止保存', async () => {
    const daemon = createFakeDaemon({
      providers: [deepSeekProvider()],
      providerUsages: [balanceUsage],
      usageConfig: {
        enabled: true,
        adapter: '',
        baseUrl: '',
        variant: '',
        organizationId: '',
        projectId: '',
        hasExtraCredentials: false,
        detectedAdapter: 'deepseek-balance',
        adapters: [{ id: 'deepseek-balance', label: 'DeepSeek 余额' }],
        template: '',
        customRecipeJson: '',
        templates: [
          {
            id: 'newapi',
            label: 'NewAPI 余额',
            recipeJson: JSON.stringify({ schemaVersion: 1, label: 'NewAPI 余额' }),
          },
          {
            id: 'custom',
            label: '自定义声明式规则',
            recipeJson: JSON.stringify({ schemaVersion: 1, label: '自定义用量规则' }),
          },
        ],
      } as never,
    });
    renderPage(daemon);
    fireEvent.click(await screen.findByTestId('nav-providers'));
    fireEvent.click(await screen.findByTestId('provider-usage-config'));
    await screen.findByTestId('provider-usage-config-dialog');
    fireEvent.change(screen.getByTestId('usage-config-template'), {
      target: { value: 'newapi' },
    });
    fireEvent.change(screen.getByTestId('usage-config-custom-recipe'), {
      target: { value: '{"schemaVersion":1,"label":"编辑后"}' },
    });
    expect((screen.getByTestId('usage-config-template') as HTMLSelectElement).value).toBe(
      'custom',
    );
    fireEvent.change(screen.getByTestId('usage-config-custom-recipe'), {
      target: { value: '{' },
    });
    fireEvent.click(screen.getByTestId('save-usage-config'));
    expect(await screen.findByText('自定义规则必须是合法的 JSON 对象')).toBeTruthy();
    expect(daemon.calls.setProviderUsageConfig).not.toHaveBeenCalled();
    expect(screen.getByTestId('provider-usage-config-dialog')).toBeTruthy();
  });
});

describe('[desktop-management/providers-official-detail] 官方订阅只读详情', () => {
  it('展示额度与登录态，无编辑/删除', async () => {
    const daemon = createFakeDaemon({
      providers: [deepSeekProvider()],
      providerUsages: [balanceUsage],
      officialSubscriptions: [officialSubscription()],
      officialUsages: [
        usage('claude', {
          kind: ProviderUsageKind.OFFICIAL_SUBSCRIPTION,
          windows: [
            {
              id: 'five_hour',
              label: '5 小时',
              usedPercent: 30,
              resetsAt: 0n,
              status: ProviderUsageWindowStatus.OK,
              usedValueUsd: '',
              maxValueUsd: '',
            },
          ],
        }),
      ],
    });
    renderPage(daemon);
    fireEvent.click(await screen.findByTestId('nav-providers'));
    fireEvent.click(await screen.findByTestId('official-subscription-claude'));
    const detail = await screen.findByTestId('official-subscription-detail');
    expect(detail.textContent).toContain('Claude Code');
    expect(detail.textContent).toContain('剩余 70%');
    expect(screen.queryByTestId('edit-provider')).toBeNull();
    expect(screen.queryByTestId('delete-provider')).toBeNull();

    fireEvent.click(screen.getByTestId('official-usage-refresh'));
    await waitFor(() =>
      expect(daemon.calls.getProviderUsage).toHaveBeenCalledWith(
        expect.objectContaining({
          target: expect.objectContaining({
            kind: ProviderUsageKind.OFFICIAL_SUBSCRIPTION,
            id: 'claude',
          }),
        }),
      ),
    );
  });
});

describe('[provider-usage/auto-refresh] 60 秒可见刷新', () => {
  it('进入页面查询一次，可见时每 60 秒刷新，隐藏时暂停', async () => {
    vi.useFakeTimers();
    try {
      const daemon = createFakeDaemon({
        providers: [deepSeekProvider()],
        providerUsages: [balanceUsage],
      });
      renderPage(daemon);
      fireEvent.click(screen.getByTestId('nav-providers'));
      await act(async () => {
        await Promise.resolve();
      });
      expect(daemon.calls.listProviderUsages).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(daemon.calls.listProviderUsages).toHaveBeenCalledTimes(2);

      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(daemon.calls.listProviderUsages).toHaveBeenCalledTimes(2);

      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      });
      document.dispatchEvent(new Event('visibilitychange'));
      await act(async () => {
        await Promise.resolve();
      });
      expect(daemon.calls.listProviderUsages).toHaveBeenCalledTimes(3);
    } finally {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      });
      vi.useRealTimers();
    }
  });
});

describe('[provider-usage/last-good] stale 提示', () => {
  it('详情显示上次结果与失败原因', async () => {
    const daemon = createFakeDaemon({
      providers: [deepSeekProvider()],
      providerUsages: [
        usage('deepseek-1', {
          stale: true,
          staleReason: 'upstream_error',
          amounts: balanceUsage.amounts,
        }),
      ],
    });
    renderPage(daemon);
    fireEvent.click(await screen.findByTestId('nav-providers'));
    const block = await screen.findByTestId('provider-usage-block');
    expect(block.textContent).toContain('上次');
    expect(block.textContent).toContain('刷新失败');
    expect(block.textContent).not.toContain('重试');
    expect(screen.getByTestId('provider-usage-refresh')).toBeTruthy();
  });

  it('余量不可用时只保留顶部刷新，不显示重试', async () => {
    const daemon = createFakeDaemon({
      providers: [deepSeekProvider()],
      providerUsages: [
        usage('deepseek-1', {
          state: ProviderUsageState.UNAVAILABLE,
          reason: 'credential_missing',
        }),
      ],
    });
    renderPage(daemon);
    fireEvent.click(await screen.findByTestId('nav-providers'));
    const block = await screen.findByTestId('provider-usage-block');
    expect(block.textContent).toContain('无法获取余量');
    expect(block.textContent).not.toContain('重试');
    expect(screen.getByTestId('provider-usage-refresh')).toBeTruthy();
  });
});
