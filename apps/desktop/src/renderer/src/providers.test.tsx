import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  EffortLevel,
  ProviderOauthStatus,
  type CustomProvider,
} from '@agentgo/proto/daemon';
import { App } from './App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  createFakeServer,
  desktopSettings,
  fakeProject,
  fakeProvider,
  fakeSession,
} from './test-utils.js';

function renderProviders(
  daemon: ReturnType<typeof createFakeDaemon>,
  server = createFakeServer(),
): ReturnType<typeof createFakeServer> {
  render(
    <App
      daemonClient={daemon.client}
      createServer={() => server.server}
      initialSettings={desktopSettings()}
      storage={new MemoryStorage()}
    />,
  );
  return server;
}

const capabilities = (contextWindow: number) => ({
  toolCalling: true,
  vision: false,
  reasoning: true,
  contextWindow,
  effortLevels: ['low', 'medium', 'high'],
});

const planFamilyCatalog = {
  version: 'plan-family-v1',
  presets: [
    {
      presetId: 'demo-payg',
      name: 'Demo 按量',
      category: 'cn_official',
      familyId: 'demo',
      familyName: 'Demo',
      variantLabel: '按量',
      websiteUrl: 'https://demo.example.com',
      apiKeyUrl: '',
      keywords: ['demo'],
      regions: [
        {
          regionId: 'cn',
          name: '默认',
          endpoints: [
            { protocol: 'openai_chat', baseUrl: 'https://payg.example.com/v1', authStyle: '' },
          ],
        },
      ],
      models: [
        {
          modelId: 'demo-payg-model',
          upstreamModelId: 'demo-payg-model',
          capabilities: capabilities(128000),
          bindings: [{ protocol: 'openai_chat', upstreamModelId: 'demo-payg-model' }],
        },
      ],
    },
    {
      presetId: 'demo-coding-plan',
      name: 'Demo Coding Plan',
      category: 'cn_official',
      familyId: 'demo',
      familyName: 'Demo',
      variantLabel: 'Coding Plan',
      defaultModelId: 'demo-coding-model',
      defaultEffort: 'high',
      websiteUrl: 'https://demo.example.com',
      apiKeyUrl: '',
      keywords: ['demo'],
      regions: [
        {
          regionId: 'cn',
          name: '默认',
          endpoints: [
            {
              protocol: 'anthropic_messages',
              baseUrl: 'https://coding.example.com/anthropic',
              authStyle: '',
            },
          ],
        },
      ],
      models: [
        {
          modelId: 'demo-coding-model',
          upstreamModelId: 'demo-coding-model',
          capabilities: capabilities(128000),
          bindings: [
            { protocol: 'anthropic_messages', upstreamModelId: 'demo-coding-model' },
          ],
        },
      ],
    },
  ],
}

const endpointCustomCatalog = {
  version: 'endpoint-custom-v1',
  presets: [
    {
      presetId: 'edge-vendor',
      name: 'Edge Vendor',
      category: 'third_party',
      familyId: '',
      familyName: '',
      variantLabel: '',
      websiteUrl: 'https://edge.example.com',
      apiKeyUrl: '',
      keywords: ['edge'],
      regions: [
        {
          regionId: 'global',
          name: '默认',
          endpoints: [
            {
              protocol: 'openai_chat',
              baseUrl: 'https://edge.example.com/v1',
              authStyle: 'header',
              authHeader: 'api-key',
              headers: { 'X-Tenant': 'demo' },
              query: { 'api-version': '2024-10-21' },
              extraBodyJson: '{"temperature":0.2}',
              allowLoopback: true,
            },
          ],
        },
      ],
      models: [
        {
          modelId: 'edge-model',
          upstreamModelId: 'edge-model',
          capabilities: capabilities(128000),
          bindings: [{ protocol: 'openai_chat', upstreamModelId: 'edge-model' }],
        },
      ],
    },
  ],
}

describe('[desktop-management/providers] 模型供应商页', () => {
  it('只显示已添加供应商，编辑保留完整端点与模型', async () => {
    const provider = {
      ...fakeProvider,
      endpoints: [
        { protocol: 1, baseUrl: 'https://api.example.com', authStyle: '', keyRef: '' },
        {
          protocol: 2,
          baseUrl: 'https://api.example.com/v1',
          authStyle: '',
          keyRef: '',
        },
      ],
      models: [
        ...fakeProvider.models,
        {
          modelId: 'model-2',
          upstreamModelId: 'model-2',
          bindings: [{ protocol: 2, upstreamModelId: 'model-2' }],
          capabilities: {
            toolCalling: true,
            vision: false,
            reasoning: false,
            contextWindow: 128000n,
            effortLevels: [1, 2, 3],
          },
        },
      ],
    } as unknown as CustomProvider;
    const daemon = createFakeDaemon({ providers: [provider] });
    renderProviders(daemon);

    fireEvent.click(await screen.findByTestId('nav-providers'));
    const detail = await screen.findByTestId('provider-detail');
    expect(detail.textContent).toContain('Custom Provider');
    expect(detail.textContent).toContain('Anthropic Messages');
    expect(detail.textContent).toContain('https://api.example.com');

    fireEvent.click(screen.getByTestId('edit-provider'));
    expect(
      screen.getByText('修改名称、密钥、端点或模型；API Key 留空表示保留原密钥。'),
    ).toBeTruthy();
    const nameInput = (await screen.findByTestId('provider-name')) as HTMLInputElement;
    expect(nameInput.value).toBe('Custom Provider');
    expect(nameInput.disabled).toBe(false);
    expect((screen.getByTestId('preset-search') as HTMLInputElement).disabled).toBe(true);
    fireEvent.change(nameInput, { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByTestId('save-provider'));
    await waitFor(() =>
      expect(daemon.calls.upsertCustomProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: 'custom-1',
          name: 'Renamed',
          apiKey: '',
          endpoints: expect.arrayContaining([
            expect.objectContaining({ protocol: 1, baseUrl: 'https://api.example.com' }),
            expect.objectContaining({ protocol: 2, baseUrl: 'https://api.example.com/v1' }),
          ]),
          models: expect.arrayContaining([
            expect.objectContaining({ modelId: 'model-1' }),
            expect.objectContaining({ modelId: 'model-2' }),
          ]),
        }),
      ),
    );
    expect(daemon.calls.upsertCustomProvider.mock.calls[0]?.[0].endpoints).toHaveLength(2);
    expect(daemon.calls.upsertCustomProvider.mock.calls[0]?.[0].models).toHaveLength(2);
  });

  it('[desktop-management/providers] 已知预设显示官方供应商图标', async () => {
    const provider = {
      ...fakeProvider,
      name: 'DeepSeek',
      presetId: 'deepseek',
    } as unknown as CustomProvider;
    const daemon = createFakeDaemon({ providers: [provider] });
    renderProviders(daemon);

    fireEvent.click(await screen.findByTestId('nav-providers'));
    await screen.findByTestId('provider-detail');
    const mark = document.querySelector('.provider-logo[data-brand="deepseek"]');
    expect(mark?.querySelector('svg')).not.toBeNull();
    expect(mark?.textContent).toBe('');
  });

  it('[desktop-shell/toast-no-cross-page] 非会话页提示不进入会话通知', async () => {
    const daemon = createFakeDaemon({
      projects: [fakeProject],
      sessions: [fakeSession],
    });
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );

    fireEvent.click(await screen.findByTestId('session-session-1'));
    await waitFor(() =>
      expect(screen.getByTestId('session-status').textContent).toBe('completed'),
    );

    fireEvent.click(screen.getByTestId('nav-projects'));
    await screen.findByTestId('project-project-1');
    fireEvent.click(screen.getByTestId('project-more-actions-project-1'));
    fireEvent.click(await screen.findByTestId('project-remove'));
    await screen.findByTestId('project-delete-dialog');
    fireEvent.click(screen.getByTestId('confirm-project-delete'));
    const toast = await screen.findByTestId('toast');
    expect(toast.textContent).toContain('已移除项目');

    fireEvent.click(screen.getByTestId('nav-sessions'));
    await waitFor(() =>
      expect(screen.getByTestId('session-status').textContent).toBe('completed'),
    );
    expect(
      screen.queryByTestId('chat-notice')?.textContent ?? '',
    ).not.toContain('已移除项目');
    expect(screen.queryByTestId('page-notice')).toBeNull();
  });

  it('[desktop-management/default-model-settings-only] 供应商详情不提供设为默认模型', async () => {
    const daemon = createFakeDaemon({ providers: [fakeProvider] });
    renderProviders(daemon);

    fireEvent.click(await screen.findByTestId('nav-providers'));
    await screen.findByTestId('provider-detail');
    expect(screen.getByText('模型可用性')).toBeTruthy();
    expect(screen.queryByTestId('set-default-model')).toBeNull();

    fireEvent.click(screen.getByTestId('nav-settings'));
    expect(await screen.findByTestId('default-model-select')).toBeTruthy();
  });

  it('[desktop-management/providers-actions-placement] 编辑与删除位于详情标题行右侧', async () => {
    const daemon = createFakeDaemon({ providers: [fakeProvider] });
    renderProviders(daemon);

    fireEvent.click(await screen.findByTestId('nav-providers'));
    const head = await screen.findByTestId('provider-detail-head');
    expect(within(head).getByTestId('edit-provider')).toBeTruthy();
    expect(within(head).getByTestId('delete-provider')).toBeTruthy();
    expect(
      head.querySelector('.head-actions')?.contains(screen.getByTestId('edit-provider')),
    ).toBe(true);
    expect(
      screen.getByTestId('provider-detail').querySelector('.settings-block .toolbar'),
    ).toBeNull();
    expect(screen.queryByTestId('delete-provider-list-custom-1')).toBeNull();
  });

  it('[desktop-management/providers-delete-confirm] 取消、关闭、Escape 与遮罩均不删除', async () => {
    const daemon = createFakeDaemon({ providers: [fakeProvider] });
    renderProviders(daemon);

    fireEvent.click(await screen.findByTestId('nav-providers'));
    await screen.findByTestId('provider-detail');

    fireEvent.click(screen.getByTestId('delete-provider'));
    const dialog = await screen.findByTestId('provider-delete-dialog');
    expect(dialog.textContent).toContain('Custom Provider');
    expect(daemon.calls.deleteCustomProvider).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('cancel-provider-delete'));
    expect(screen.queryByTestId('provider-delete-dialog')).toBeNull();

    fireEvent.click(screen.getByTestId('delete-provider'));
    await screen.findByTestId('provider-delete-dialog');
    fireEvent.click(screen.getByTestId('close-provider-delete'));
    expect(screen.queryByTestId('provider-delete-dialog')).toBeNull();

    fireEvent.click(screen.getByTestId('delete-provider'));
    await screen.findByTestId('provider-delete-dialog');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('provider-delete-dialog')).toBeNull();

    fireEvent.click(screen.getByTestId('delete-provider'));
    const overlay = await screen.findByTestId('provider-delete-dialog');
    fireEvent.click(overlay);
    expect(screen.queryByTestId('provider-delete-dialog')).toBeNull();

    expect(daemon.calls.deleteCustomProvider).not.toHaveBeenCalled();
    expect(screen.getByTestId('provider-detail').textContent).toContain('Custom Provider');
  });

  it('[desktop-management/providers-delete-result] 确认后删除、刷新并选中下一个或显示空态', async () => {
    const secondProvider = {
      ...fakeProvider,
      providerId: 'custom-2',
      name: 'Second Provider',
    } as unknown as CustomProvider;
    const daemon = createFakeDaemon({ providers: [fakeProvider, secondProvider] });
    renderProviders(daemon);

    fireEvent.click(await screen.findByTestId('nav-providers'));
    expect((await screen.findByTestId('provider-detail')).textContent).toContain(
      'Custom Provider',
    );

    const callsBeforeFirst = daemon.calls.listProviders.mock.calls.length;
    fireEvent.click(screen.getByTestId('delete-provider'));
    await screen.findByTestId('provider-delete-dialog');
    fireEvent.click(screen.getByTestId('confirm-provider-delete'));

    await waitFor(() =>
      expect(daemon.calls.deleteCustomProvider).toHaveBeenCalledWith({
        providerId: 'custom-1',
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('provider-detail').textContent).toContain('Second Provider'),
    );
    await waitFor(() =>
      expect(daemon.calls.listProviders.mock.calls.length).toBe(callsBeforeFirst + 1),
    );

    const callsBeforeSecond = daemon.calls.listProviders.mock.calls.length;
    fireEvent.click(screen.getByTestId('delete-provider'));
    await screen.findByTestId('provider-delete-dialog');
    fireEvent.click(screen.getByTestId('confirm-provider-delete'));

    await waitFor(() =>
      expect(daemon.calls.deleteCustomProvider).toHaveBeenCalledWith({
        providerId: 'custom-2',
      }),
    );
    await waitFor(() => expect(screen.getByTestId('providers-empty')).toBeTruthy());
    await waitFor(() =>
      expect(daemon.calls.listProviders.mock.calls.length).toBe(callsBeforeSecond + 1),
    );
  });

  it('[desktop-management/providers-delete-result] 删除失败保留弹窗与供应商', async () => {
    const daemon = createFakeDaemon({ providers: [fakeProvider] });
    daemon.calls.deleteCustomProvider.mockRejectedValueOnce(new Error('provider in use'));
    renderProviders(daemon);

    fireEvent.click(await screen.findByTestId('nav-providers'));
    await screen.findByTestId('provider-detail');
    fireEvent.click(screen.getByTestId('delete-provider'));
    await screen.findByTestId('provider-delete-dialog');
    fireEvent.click(screen.getByTestId('confirm-provider-delete'));

    const error = await screen.findByTestId('provider-delete-error');
    expect(error.textContent).toBe('操作失败，请重试');
    fireEvent.click(screen.getByTestId('provider-delete-error-details'));
    expect(screen.getByTestId('provider-delete-error-detail').textContent).toContain(
      'provider in use',
    );
    expect(screen.getByTestId('provider-delete-dialog')).toBeTruthy();
    expect(screen.getByTestId('provider-detail').textContent).toContain('Custom Provider');
    expect(daemon.calls.deleteCustomProvider).toHaveBeenCalledTimes(1);
  });

  it('从多地区预设添加模型并自动填充 Base URL', async () => {
    const daemon = createFakeDaemon();
    const server = renderProviders(daemon);

    fireEvent.click(await screen.findByTestId('nav-providers'));
    await screen.findByTestId('providers-empty');
    expect(screen.queryByTestId('provider-detail')).toBeNull();
    expect(server.calls.getProviderPresets).toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('add-provider-empty'));
    const search = await screen.findByTestId('preset-search');
    expect(screen.getAllByTestId('provider-dialog')).toHaveLength(1);
    expect(screen.queryByTestId('preset-menu')).toBeNull();
    expect((screen.getByTestId('provider-name') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId('provider-api-key') as HTMLInputElement).disabled).toBe(true);
    fireEvent.focus(search);
    expect(await screen.findByTestId('preset-menu')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'zzz' } });
    expect(screen.queryByTestId('preset-test-vendor')).toBeNull();
    fireEvent.change(search, { target: { value: 'test' } });
    fireEvent.click(await screen.findByTestId('preset-test-vendor'));
    expect(screen.queryByTestId('preset-menu')).toBeNull();
    expect(screen.getAllByTestId('provider-dialog')).toHaveLength(1);
    expect((screen.getByTestId('provider-name') as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByTestId('provider-api-key') as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByTestId('preset-search') as HTMLInputElement).value).toBe('Test Vendor');
    expect(screen.queryByTestId('selected-preset')).toBeNull();
    expect(screen.queryByTestId('clear-preset')).toBeNull();
    fireEvent.click(await screen.findByTestId('region-global'));

    expect((screen.getByTestId('provider-name') as HTMLInputElement).value).toBe(
      'Test Vendor（国际）',
    );
    expect((screen.getByTestId('provider-endpoint-0') as HTMLInputElement).value).toBe(
      'https://global.example.com/anthropic',
    );
    expect((screen.getByTestId('provider-endpoint-1') as HTMLInputElement).value).toBe(
      'https://global.example.com/v1',
    );

    fireEvent.change(screen.getByTestId('provider-name'), {
      target: { value: 'My Vendor' },
    });
    fireEvent.change(screen.getByTestId('provider-api-key'), {
      target: { value: 'sk-test' },
    });
    fireEvent.click(screen.getByTestId('save-provider'));

    await waitFor(() =>
      expect(daemon.calls.upsertCustomProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'My Vendor',
          apiKey: 'sk-test',
          presetId: 'test-vendor',
          regionId: 'global',
          category: 'official',
        }),
      ),
    );
    const request = daemon.calls.upsertCustomProvider.mock.calls[0]?.[0];
    expect(request.endpoints).toHaveLength(2);
    expect(request.endpoints[0]?.baseUrl).toBe('https://global.example.com/anthropic');
    expect(request.models).toHaveLength(1);
    expect(request.models[0]?.bindings.map((binding: { protocol: number }) => binding.protocol)).toEqual([
      1, 2,
    ]);

    const detail = await screen.findByTestId('provider-detail');
    expect(detail.textContent).toContain('My Vendor');
    expect(detail.textContent).toContain('来源预设 test-vendor（global）');
  });

  it('[desktop-management/providers-preset-inline] 已选预设回填搜索框并可继续搜索', async () => {
    const daemon = createFakeDaemon();
    renderProviders(daemon);

    fireEvent.click(await screen.findByTestId('nav-providers'));
    fireEvent.click(await screen.findByTestId('add-provider-empty'));
    expect(
      screen.queryByText('搜索并选择厂商或中转站，按地区自动填充各协议 Base URL。'),
    ).toBeNull();
    const search = (await screen.findByTestId('preset-search')) as HTMLInputElement;
    fireEvent.focus(search);
    fireEvent.click(await screen.findByTestId('preset-test-vendor'));

    expect(search.value).toBe('Test Vendor');
    expect(screen.queryByTestId('selected-preset')).toBeNull();
    expect(screen.queryByTestId('clear-preset')).toBeNull();
    expect((screen.getByTestId('provider-name') as HTMLInputElement).disabled).toBe(false);

    fireEvent.change(search, { target: { value: 'zzz' } });
    expect(search.value).toBe('zzz');
    expect(screen.queryByTestId('preset-test-vendor')).toBeNull();
    expect(screen.getByText('没有匹配的供应商')).toBeTruthy();
    expect((screen.getByTestId('provider-name') as HTMLInputElement).disabled).toBe(true);
  });

  it('目录不可用时回退内置预设并提示来源', async () => {
    const daemon = createFakeDaemon();
    const fake = createFakeServer();
    (
      fake.server.llm as unknown as {
        getProviderPresets: () => Promise<never>;
      }
    ).getProviderPresets = async () => {
      throw new Error('offline');
    };
    renderProviders(daemon, fake);

    fireEvent.click(await screen.findByTestId('nav-providers'));
    fireEvent.click(await screen.findByTestId('add-provider-empty'));
    expect(await screen.findByTestId('catalog-source')).toBeTruthy();
    fireEvent.focus(await screen.findByTestId('preset-search'));
    fireEvent.click(await screen.findByTestId('preset-family-kimi'));
    expect(await screen.findByTestId('preset-kimi')).toBeTruthy();
  });

  it('[desktop-management/providers-add-plan-variant] 选择厂商与套餐版本后回填端点、模型与默认值', async () => {
    const daemon = createFakeDaemon();
    const server = renderProviders(daemon);
    server.calls.getProviderPresets.mockResolvedValue(planFamilyCatalog);

    fireEvent.click(await screen.findByTestId('nav-providers'));
    fireEvent.click(await screen.findByTestId('add-provider-empty'));
    const search = await screen.findByTestId('preset-search');
    fireEvent.focus(search);

    expect(screen.getByTestId('preset-family-demo').textContent).toContain('Demo');
    expect(screen.queryByTestId('preset-demo-coding-plan')).toBeNull();
    fireEvent.click(screen.getByTestId('preset-family-demo'));
    fireEvent.click(await screen.findByTestId('preset-demo-coding-plan'));

    expect((screen.getByTestId('preset-search') as HTMLInputElement).value).toBe(
      'Demo Coding Plan',
    );
    expect((screen.getByTestId('provider-name') as HTMLInputElement).value).toBe(
      'Demo Coding Plan',
    );
    expect((screen.getByTestId('provider-endpoint-0') as HTMLInputElement).value).toBe(
      'https://coding.example.com/anthropic',
    );
    expect(screen.getByTestId('provider-model-demo-coding-model')).toBeTruthy();
    expect(screen.queryByTestId('provider-model-demo-payg-model')).toBeNull();

    fireEvent.change(screen.getByTestId('provider-api-key'), {
      target: { value: 'sk-demo' },
    });
    fireEvent.click(screen.getByTestId('save-provider'));

    await waitFor(() =>
      expect(daemon.calls.upsertCustomProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          presetId: 'demo-coding-plan',
          regionId: 'cn',
          category: 'cn_official',
          defaultModelId: 'demo-coding-model',
          defaultEffort: EffortLevel.HIGH,
        }),
      ),
    );
    const request = daemon.calls.upsertCustomProvider.mock.calls[0]?.[0];
    expect(request.endpoints).toHaveLength(1);
    expect(request.endpoints[0]?.baseUrl).toBe('https://coding.example.com/anthropic');
    expect(request.models).toHaveLength(1);
  });

  it('[desktop-management/providers-add-plan-search] 搜索套餐版本名可直接选中对应版本', async () => {
    const daemon = createFakeDaemon();
    const server = renderProviders(daemon);
    server.calls.getProviderPresets.mockResolvedValue(planFamilyCatalog);

    fireEvent.click(await screen.findByTestId('nav-providers'));
    fireEvent.click(await screen.findByTestId('add-provider-empty'));
    const search = await screen.findByTestId('preset-search');
    fireEvent.focus(search);
    fireEvent.change(search, { target: { value: 'Coding Plan' } });

    expect(await screen.findByTestId('preset-family-demo')).toBeTruthy();
    fireEvent.click(await screen.findByTestId('preset-demo-coding-plan'));
    expect((screen.getByTestId('preset-search') as HTMLInputElement).value).toBe(
      'Demo Coding Plan',
    );
    expect((screen.getByTestId('provider-endpoint-0') as HTMLInputElement).value).toBe(
      'https://coding.example.com/anthropic',
    );
  });
});


describe('[desktop-management/providers-endpoint-auth] 端点鉴权与请求定制', () => {
  async function openCustomProviderForm() {
    const daemon = createFakeDaemon();
    const server = renderProviders(daemon);
    fireEvent.click(await screen.findByTestId('nav-providers'));
    fireEvent.click(await screen.findByTestId('add-provider-empty'));
    const search = await screen.findByTestId('preset-search');
    fireEvent.focus(search);
    fireEvent.click(await screen.findByTestId('preset-custom'));
    fireEvent.change(screen.getByTestId('provider-name'), {
      target: { value: 'Local Runtime' },
    });
    fireEvent.change(screen.getByTestId('provider-endpoint-0'), {
      target: { value: 'http://localhost:11434/anthropic' },
    });
    fireEvent.change(screen.getByTestId('provider-model-input'), {
      target: { value: 'llama3.2' },
    });
    fireEvent.click(screen.getByTestId('add-provider-model'));
    return { daemon, server };
  }

  it('[desktop-management/providers-endpoint-auth-none] 无认证端点可无 Key 保存', async () => {
    const { daemon } = await openCustomProviderForm();
    fireEvent.change(screen.getByTestId('provider-endpoint-auth-style-0'), {
      target: { value: 'none' },
    });
    expect(screen.getByTestId('provider-api-key-hint').textContent).toContain('无需认证');
    fireEvent.click(screen.getByTestId('provider-endpoint-loopback-0'));
    fireEvent.click(screen.getByTestId('save-provider'));

    await waitFor(() =>
      expect(daemon.calls.upsertCustomProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          apiKey: '',
          endpoints: [
            expect.objectContaining({
              baseUrl: 'http://localhost:11434/anthropic',
              authStyle: 'none',
              allowLoopback: true,
            }),
          ],
        }),
      ),
    );
  });

  it('[desktop-management/providers-endpoint-auth-header] 自定义 Header 与高级字段', async () => {
    const { daemon } = await openCustomProviderForm();
    fireEvent.change(screen.getByTestId('provider-endpoint-auth-style-0'), {
      target: { value: 'header' },
    });
    fireEvent.change(screen.getByTestId('provider-endpoint-auth-header-0'), {
      target: { value: 'api-key' },
    });
    fireEvent.change(screen.getByTestId('provider-api-key'), {
      target: { value: 'sk-azure' },
    });
    fireEvent.change(screen.getByTestId('provider-endpoint-headers-0'), {
      target: { value: 'X-Tenant: demo' },
    });
    fireEvent.change(screen.getByTestId('provider-endpoint-query-0'), {
      target: { value: 'api-version=2024-10-21' },
    });
    fireEvent.change(screen.getByTestId('provider-endpoint-extra-body-0'), {
      target: { value: '{"temperature": 0.2}' },
    });
    fireEvent.click(screen.getByTestId('provider-endpoint-loopback-0'));
    fireEvent.click(screen.getByTestId('save-provider'));

    await waitFor(() =>
      expect(daemon.calls.upsertCustomProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          apiKey: 'sk-azure',
          endpoints: [
            expect.objectContaining({
              authStyle: 'header',
              authHeader: 'api-key',
              headers: { 'X-Tenant': 'demo' },
              query: { 'api-version': '2024-10-21' },
              extraBodyJson: '{"temperature":0.2}',
              allowLoopback: true,
            }),
          ],
        }),
      ),
    );
  });

  it('[desktop-management/providers-endpoint-invalid-advanced] 非法高级字段阻止保存', async () => {
    const { daemon } = await openCustomProviderForm();
    fireEvent.change(screen.getByTestId('provider-endpoint-auth-style-0'), {
      target: { value: 'none' },
    });
    fireEvent.change(screen.getByTestId('provider-endpoint-extra-body-0'), {
      target: { value: '{bad' },
    });
    fireEvent.click(screen.getByTestId('save-provider'));
    await waitFor(() =>
      expect(screen.getByTestId('provider-error').textContent).toContain(
        '附加请求体必须是合法的 JSON 对象',
      ),
    );
    expect(daemon.calls.upsertCustomProvider).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('provider-endpoint-extra-body-0'), {
      target: { value: '{"temperature": 0.2}' },
    });
    fireEvent.change(screen.getByTestId('provider-endpoint-headers-0'), {
      target: { value: 'BadHeader' },
    });
    fireEvent.click(screen.getByTestId('save-provider'));
    await waitFor(() =>
      expect(screen.getByTestId('provider-error').textContent).toContain(
        '附加请求头格式无效',
      ),
    );
    expect(daemon.calls.upsertCustomProvider).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('provider-endpoint-headers-0'), {
      target: { value: 'X-Tenant: demo' },
    });
    fireEvent.click(screen.getByTestId('save-provider'));
    await waitFor(() =>
      expect(daemon.calls.upsertCustomProvider).toHaveBeenCalledTimes(1),
    );
  });

  it('[provider-catalogs/preset-endpoint-customization] 预设端点字段回填并随创建提交', async () => {
    const daemon = createFakeDaemon();
    const server = renderProviders(daemon);
    server.calls.getProviderPresets.mockResolvedValue(endpointCustomCatalog);
    fireEvent.click(await screen.findByTestId('nav-providers'));
    fireEvent.click(await screen.findByTestId('add-provider-empty'));
    const search = await screen.findByTestId('preset-search');
    fireEvent.focus(search);
    fireEvent.click(await screen.findByTestId('preset-edge-vendor'));

    expect(
      (screen.getByTestId('provider-endpoint-auth-style-0') as HTMLSelectElement).value,
    ).toBe('header');
    expect(
      (screen.getByTestId('provider-endpoint-auth-header-0') as HTMLInputElement).value,
    ).toBe('api-key');
    expect(
      (screen.getByTestId('provider-endpoint-headers-0') as HTMLTextAreaElement).value,
    ).toContain('X-Tenant: demo');
    expect(
      (screen.getByTestId('provider-endpoint-query-0') as HTMLTextAreaElement).value,
    ).toBe('api-version=2024-10-21');
    expect(
      (screen.getByTestId('provider-endpoint-extra-body-0') as HTMLTextAreaElement).value,
    ).toContain('"temperature": 0.2');
    expect(
      (screen.getByTestId('provider-endpoint-loopback-0') as HTMLInputElement).checked,
    ).toBe(true);

    fireEvent.change(screen.getByTestId('provider-api-key'), {
      target: { value: 'sk-edge' },
    });
    fireEvent.click(screen.getByTestId('save-provider'));
    await waitFor(() =>
      expect(daemon.calls.upsertCustomProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          presetId: 'edge-vendor',
          endpoints: [
            expect.objectContaining({
              baseUrl: 'https://edge.example.com/v1',
              authStyle: 'header',
              authHeader: 'api-key',
              headers: { 'X-Tenant': 'demo' },
              query: { 'api-version': '2024-10-21' },
              extraBodyJson: '{"temperature":0.2}',
              allowLoopback: true,
            }),
          ],
        }),
      ),
    );
  });

  it('免鉴权供应商详情显示无需 Key', async () => {
    const provider = {
      ...fakeProvider,
      keyRef: '',
      endpoints: [
        {
          protocol: 1,
          baseUrl: 'http://localhost:11434/anthropic',
          authStyle: 'none',
          keyRef: '',
        },
      ],
    } as unknown as CustomProvider;
    const daemon = createFakeDaemon({ providers: [provider] });
    renderProviders(daemon);
    fireEvent.click(await screen.findByTestId('nav-providers'));
    const detail = await screen.findByTestId('provider-detail');
    expect(detail.textContent).toContain('无需 Key');
  });
});


describe('[desktop-management/providers-oauth-login] OAuth 预设登录后保存', () => {
  const oauthCatalog = {
    version: 'oauth-v1',
    presets: [
      {
        presetId: 'github-copilot',
        name: 'GitHub Copilot',
        category: 'third_party',
        familyId: '',
        familyName: '',
        variantLabel: '',
        websiteUrl: 'https://github.com/features/copilot',
        apiKeyUrl: '',
        keywords: ['github', 'copilot'],
        regions: [
          {
            regionId: 'global',
            name: '默认',
            endpoints: [
              {
                protocol: 'openai_chat',
                baseUrl: 'https://api.githubcopilot.com',
                authStyle: 'bearer',
                headers: { 'Copilot-Integration-Id': 'vscode-chat' },
              },
            ],
          },
        ],
        models: [
          {
            modelId: 'claude-sonnet-5',
            upstreamModelId: 'claude-sonnet-5',
            capabilities: capabilities(200000),
            bindings: [{ protocol: 'openai_chat', upstreamModelId: 'claude-sonnet-5' }],
          },
        ],
      },
    ],
  };

  it('展示设备码并按授权结果提交 credentialRef', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const daemon = createFakeDaemon();
    daemon.calls.startProviderOAuth.mockResolvedValueOnce({
      loginId: 'login-1',
      userCode: 'ABCD-EFGH',
      verificationUri: 'https://github.com/login/device',
      expiresAt: BigInt(Date.now() + 900_000),
      intervalSeconds: 1,
    });
    daemon.calls.pollProviderOAuth.mockResolvedValueOnce({
      status: ProviderOauthStatus.AUTHORIZED,
      credentialRef: 'oauth-ref-1',
      intervalSeconds: 0,
    });
    const server = renderProviders(daemon);
    server.calls.getProviderPresets.mockResolvedValue(oauthCatalog);

    fireEvent.click(await screen.findByTestId('nav-providers'));
    fireEvent.click(await screen.findByTestId('add-provider-empty'));
    const search = await screen.findByTestId('preset-search');
    fireEvent.focus(search);
    fireEvent.change(search, { target: { value: 'github' } });
    fireEvent.click(await screen.findByTestId('preset-github-copilot'));

    expect(screen.queryByTestId('provider-api-key')).toBeNull();
    expect(screen.getByTestId('provider-oauth-start')).toBeTruthy();
    fireEvent.click(screen.getByTestId('save-provider'));
    expect((await screen.findByTestId('provider-error')).textContent).toContain(
      '请先完成 OAuth 登录',
    );
    expect(daemon.calls.upsertCustomProvider).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('provider-oauth-start'));
    await waitFor(() =>
      expect(daemon.calls.startProviderOAuth).toHaveBeenCalledWith({ presetId: 'github-copilot' }),
    );
    expect(daemon.calls.startProviderOAuth.mock.calls[0]?.[0]).toEqual({
      presetId: 'github-copilot',
    });
    expect((await screen.findByTestId('provider-oauth-code')).textContent).toBe('ABCD-EFGH');
    expect(screen.getByTestId('provider-oauth-uri').textContent).toBe(
      'https://github.com/login/device',
    );
    expect(open).toHaveBeenCalledWith(
      'https://github.com/login/device',
      '_blank',
      'noopener,noreferrer',
    );

    await waitFor(
      () => expect(screen.getByTestId('provider-oauth-status').textContent).toContain('OAuth 已登录'),
      { timeout: 2500 },
    );
    expect(daemon.calls.pollProviderOAuth).toHaveBeenCalledWith({ loginId: 'login-1' });

    fireEvent.click(screen.getByTestId('save-provider'));
    await waitFor(() =>
      expect(daemon.calls.upsertCustomProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'GitHub Copilot',
          apiKey: '',
          credentialRef: 'oauth-ref-1',
          presetId: 'github-copilot',
          regionId: 'global',
          category: 'third_party',
        }),
      ),
    );
    const request = daemon.calls.upsertCustomProvider.mock.calls[0]?.[0];
    expect(request).not.toHaveProperty('apiKey', 'sk-');
    expect(request.endpoints[0]?.baseUrl).toBe('https://api.githubcopilot.com');
    expect(await screen.findByTestId('provider-detail')).toBeTruthy();
    open.mockRestore();
  });

  const xaiOauthPreset = {
    presetId: 'xai-oauth',
    name: 'xAI OAuth',
    category: 'official',
    familyId: '',
    familyName: '',
    variantLabel: '',
    websiteUrl: 'https://x.ai/grok',
    apiKeyUrl: '',
    keywords: ['xai', 'grok'],
    regions: [
      {
        regionId: 'global',
        name: '默认',
        endpoints: [
          {
            protocol: 'openai_chat',
            baseUrl: 'https://api.x.ai/v1',
            authStyle: 'bearer',
          },
        ],
      },
    ],
    models: [
      {
        modelId: 'grok-4.7',
        upstreamModelId: 'grok-4.7',
        capabilities: capabilities(500000),
        bindings: [{ protocol: 'openai_chat', upstreamModelId: 'grok-4.7' }],
      },
    ],
  };
  const oauthCatalogWithXai = {
    version: 'oauth-v2',
    presets: [...oauthCatalog.presets, xaiOauthPreset],
  };

  async function openProviderPreset(searchText: string, presetId: string): Promise<void> {
    fireEvent.click(await screen.findByTestId('nav-providers'));
    fireEvent.click(await screen.findByTestId('add-provider-empty'));
    const search = await screen.findByTestId('preset-search');
    fireEvent.focus(search);
    fireEvent.change(search, { target: { value: searchText } });
    fireEvent.click(await screen.findByTestId(`preset-${presetId}`));
  }

  type PollResult = {
    status: ProviderOauthStatus;
    credentialRef: string;
    intervalSeconds: number;
  };

  type StartResult = {
    loginId: string;
    userCode: string;
    verificationUri: string;
    expiresAt: bigint;
    intervalSeconds: number;
  };

  it('取消后在途轮询响应不再恢复登录流程', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const daemon = createFakeDaemon();
    daemon.calls.startProviderOAuth.mockResolvedValueOnce({
      loginId: 'login-cancel',
      userCode: 'CANC-EL01',
      verificationUri: 'https://github.com/login/device',
      expiresAt: BigInt(Date.now() + 900_000),
      intervalSeconds: 1,
    });
    let resolvePoll: ((result: PollResult) => void) | null = null;
    daemon.calls.pollProviderOAuth.mockImplementationOnce(
      () =>
        new Promise<PollResult>((resolve) => {
          resolvePoll = resolve;
        }),
    );
    const server = renderProviders(daemon);
    server.calls.getProviderPresets.mockResolvedValue(oauthCatalog);
    await openProviderPreset('github', 'github-copilot');

    fireEvent.click(screen.getByTestId('provider-oauth-start'));
    expect(await screen.findByTestId('provider-oauth-code')).toBeTruthy();
    await waitFor(() => expect(daemon.calls.pollProviderOAuth).toHaveBeenCalledTimes(1), {
      timeout: 2500,
    });

    fireEvent.click(screen.getByTestId('provider-oauth-cancel'));
    expect(screen.queryByTestId('provider-oauth-wait')).toBeNull();

    await act(async () => {
      resolvePoll?.({
        status: ProviderOauthStatus.PENDING,
        credentialRef: '',
        intervalSeconds: 1,
      });
      await Promise.resolve();
    });

    expect(screen.queryByTestId('provider-oauth-wait')).toBeNull();
    expect(screen.queryByTestId('provider-oauth-status')).toBeNull();
    fireEvent.click(screen.getByTestId('save-provider'));
    expect((await screen.findByTestId('provider-error')).textContent).toContain(
      '请先完成 OAuth 登录',
    );
    expect(daemon.calls.upsertCustomProvider).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('切换预设后在途授权响应不会写入新预设', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const daemon = createFakeDaemon();
    daemon.calls.startProviderOAuth.mockResolvedValueOnce({
      loginId: 'login-switch',
      userCode: 'SWIT-CH01',
      verificationUri: 'https://github.com/login/device',
      expiresAt: BigInt(Date.now() + 900_000),
      intervalSeconds: 1,
    });
    let resolvePoll: ((result: PollResult) => void) | null = null;
    daemon.calls.pollProviderOAuth.mockImplementationOnce(
      () =>
        new Promise<PollResult>((resolve) => {
          resolvePoll = resolve;
        }),
    );
    const server = renderProviders(daemon);
    server.calls.getProviderPresets.mockResolvedValue(oauthCatalogWithXai);
    await openProviderPreset('github', 'github-copilot');

    fireEvent.click(screen.getByTestId('provider-oauth-start'));
    expect(await screen.findByTestId('provider-oauth-code')).toBeTruthy();
    await waitFor(() => expect(daemon.calls.pollProviderOAuth).toHaveBeenCalledTimes(1), {
      timeout: 2500,
    });

    const search = screen.getByTestId('preset-search');
    fireEvent.focus(search);
    fireEvent.change(search, { target: { value: 'xai' } });
    fireEvent.click(await screen.findByTestId('preset-xai-oauth'));
    expect(await screen.findByTestId('provider-oauth-start')).toBeTruthy();

    await act(async () => {
      resolvePoll?.({
        status: ProviderOauthStatus.AUTHORIZED,
        credentialRef: 'github-ref',
        intervalSeconds: 0,
      });
      await Promise.resolve();
    });

    expect(screen.queryByTestId('provider-oauth-status')).toBeNull();
    fireEvent.click(screen.getByTestId('save-provider'));
    expect((await screen.findByTestId('provider-error')).textContent).toContain(
      '请先完成 OAuth 登录',
    );
    expect(daemon.calls.upsertCustomProvider).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('发起登录在途时切换预设会忽略延迟返回的设备码流程', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const daemon = createFakeDaemon();
    let resolveStart: ((flow: StartResult) => void) | null = null;
    daemon.calls.startProviderOAuth.mockImplementationOnce(
      () =>
        new Promise<StartResult>((resolve) => {
          resolveStart = resolve;
        }),
    );
    const server = renderProviders(daemon);
    server.calls.getProviderPresets.mockResolvedValue(oauthCatalogWithXai);
    await openProviderPreset('github', 'github-copilot');

    fireEvent.click(screen.getByTestId('provider-oauth-start'));
    await waitFor(() => expect(daemon.calls.startProviderOAuth).toHaveBeenCalledTimes(1));

    const search = screen.getByTestId('preset-search');
    fireEvent.focus(search);
    fireEvent.change(search, { target: { value: 'xai' } });
    fireEvent.click(await screen.findByTestId('preset-xai-oauth'));

    await act(async () => {
      resolveStart?.({
        loginId: 'late-login',
        userCode: 'LATE-CODE',
        verificationUri: 'https://github.com/login/device',
        expiresAt: BigInt(Date.now() + 900_000),
        intervalSeconds: 1,
      });
      await Promise.resolve();
    });

    expect(screen.queryByTestId('provider-oauth-code')).toBeNull();
    expect(screen.queryByTestId('provider-oauth-wait')).toBeNull();
    expect(open).not.toHaveBeenCalled();
    expect(daemon.calls.pollProviderOAuth).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('重新登录发起失败时保留已有凭据引用', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const daemon = createFakeDaemon();
    daemon.calls.startProviderOAuth
      .mockResolvedValueOnce({
        loginId: 'login-1',
        userCode: 'ABCD-EFGH',
        verificationUri: 'https://github.com/login/device',
        expiresAt: BigInt(Date.now() + 900_000),
        intervalSeconds: 1,
      })
      .mockRejectedValueOnce(new Error('oauth unavailable'));
    daemon.calls.pollProviderOAuth.mockResolvedValueOnce({
      status: ProviderOauthStatus.AUTHORIZED,
      credentialRef: 'oauth-ref-1',
      intervalSeconds: 0,
    });
    const server = renderProviders(daemon);
    server.calls.getProviderPresets.mockResolvedValue(oauthCatalog);
    await openProviderPreset('github', 'github-copilot');

    fireEvent.click(screen.getByTestId('provider-oauth-start'));
    await waitFor(
      () =>
        expect(screen.getByTestId('provider-oauth-status').textContent).toContain(
          'OAuth 已登录',
        ),
      { timeout: 2500 },
    );
    expect(daemon.calls.pollProviderOAuth).toHaveBeenCalledWith({ loginId: 'login-1' });

    fireEvent.click(screen.getByTestId('provider-oauth-start'));
    expect(await screen.findByTestId('provider-oauth-error')).toBeTruthy();
    expect(screen.getByTestId('provider-oauth-status').textContent).toContain('OAuth 已登录');

    fireEvent.click(screen.getByTestId('save-provider'));
    await waitFor(() =>
      expect(daemon.calls.upsertCustomProvider).toHaveBeenCalledWith(
        expect.objectContaining({ credentialRef: 'oauth-ref-1' }),
      ),
    );
    open.mockRestore();
  });
});
