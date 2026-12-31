import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { renderWithRelay, wrapWithRelay } from '../../../testing/render.js';
import type { MobileRelayClient, MobileRelayOptions } from '../../../platform/relay';
import type { MobileProviderUsage } from '@agentgo/core/mobile';
import { MemorySessionCacheStore, SessionCache } from '../../../platform/session-cache';
import { catalogCacheKeys } from '../../../platform/catalog-cache';
import { AgentDetailScreen } from '../AgentDetailScreen';
import { AgentListScreen } from '../AgentListScreen';
import { ProviderDetailScreen } from '../ProviderDetailScreen';
import { ProviderListScreen } from '../ProviderListScreen';
import { MessagesProvider } from '../../../ui/i18n.js';

const relayOptions = {
  serverUrl: 'http://127.0.0.1:1',
  computerId: 'c1',
  getAccessToken: async () => 'token',
  deviceId: 'd1',
  pairingKey: 'pairing-key',
};

const installedAgent = {
  id: 'fake-agent',
  name: 'Fake Agent',
  version: '1.0.0',
  inboundProtocol: 'fake',
  switchMode: 'in-session',
  toolCalling: true,
  vision: true,
  reasoning: true,
  modelSwitch: true,
  installed: true,
  latestVersion: '',
  executablePath: '/usr/local/bin/fake-agent',
  loginStatus: 'authenticated',
  updateAvailable: false,
  isDefault: true,
  sessionCount: 2,
};

const availableAgent = {
  ...installedAgent,
  id: 'claude',
  name: 'Claude Code',
  version: '',
  inboundProtocol: 'anthropic_messages',
  switchMode: 'perTurn',
  installed: false,
  latestVersion: '9.9.9',
  executablePath: '',
  loginStatus: 'unknown',
  updateAvailable: false,
  isDefault: false,
  sessionCount: 0,
};

const provider = {
  providerId: 'custom',
  name: 'Custom',
  presetId: 'deepseek',
  endpoints: [{ protocol: 'anthropic_messages', baseUrl: 'https://api.example.com' }],
  models: ['m1'],
};

const otherProvider = {
  providerId: 'other',
  name: 'Other',
  presetId: '',
  endpoints: [{ protocol: 'openai_responses', baseUrl: 'https://other.example.com' }],
  models: ['o1'],
};

const availability = {
  model: { providerId: 'custom', modelId: 'm1' },
  state: 'available',
  reasons: [],
  route: 'gateway',
  effectiveEffortLevels: ['low'],
};

const officialSubscription = {
  agentId: 'claude',
  agentName: 'Claude Code',
  providerName: 'Anthropic',
  installed: true,
  authenticated: false,
  subscriptionLogin: false,
  loginStatus: 'unauthenticated' as const,
  planName: '',
};

const otherAvailability = {
  ...availability,
  model: { providerId: 'other', modelId: 'o1' },
};

function providerUsage(
  overrides: Partial<MobileProviderUsage> = {},
): MobileProviderUsage {
  return {
    ref: { kind: 'added_provider', id: 'custom' },
    state: 'available',
    reason: '',
    planName: '',
    amounts: [
      {
        id: 'cny',
        label: '人民币',
        unit: 'CNY',
        total: '110.00',
        granted: '10.00',
        toppedUp: '100.00',
        used: '',
      },
    ],
    windows: [
      {
        id: 'five_hour',
        label: '5 小时',
        usedPercent: 30,
        resetsAt: Date.now() + 3_600_000,
        status: 'ok',
      },
    ],
    fetchedAt: Date.now() - 60_000,
    stale: false,
    staleReason: '',
    ...overrides,
  };
}

type Handler = (method: string, params?: Record<string, unknown>) => unknown;

function createRelay(handler: Handler) {
  return (_options: MobileRelayOptions): MobileRelayClient =>
    ({
      connect: jest.fn(async () => undefined),
      request: jest.fn(async (method: string, params?: Record<string, unknown>) =>
        handler(method, params),
      ),
      close: jest.fn(),
    }) as unknown as MobileRelayClient;
}

describe('[mobile-workspace/settings-agent-list] Agent 列表', () => {
  it('按已安装/未安装分组并只检测一次', async () => {
    const requests: string[] = [];
    const onSelect = jest.fn();
    const view = await renderWithRelay(
      <AgentListScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          requests.push(method);
          if (method === 'list_agents') return { agents: [installedAgent, availableAgent] };
          if (method === 'detect_agents') {
            return {
              agents: [
                { ...installedAgent, latestVersion: '1.2.0' },
                availableAgent,
              ],
            };
          }
          return {};
        })}
        onSelect={onSelect}
        onChooseComputer={() => undefined}
      />,
    );

    await view.findByTestId('agent-row-fake-agent');
    expect(view.queryByTestId('refresh-agents')).toBeNull();
    expect(view.getByTestId('agent-group-installed')).toBeTruthy();
    expect(view.getByTestId('agent-group-available')).toBeTruthy();
    expect(view.getByText('1.0.0')).toBeTruthy();
    expect(view.getByText('最新 9.9.9')).toBeTruthy();
    expect(requests.filter((method) => method === 'detect_agents')).toHaveLength(1);
    await fireEvent.press(view.getByTestId('agent-row-claude'));
    expect(onSelect).toHaveBeenCalledWith(availableAgent);
  });

  it('检测失败仍展示已有列表', async () => {
    const view = await renderWithRelay(
      <AgentListScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'list_agents') return { agents: [installedAgent] };
          if (method === 'detect_agents') throw new Error('detect failed');
          return {};
        })}
        onSelect={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );
    await view.findByTestId('agent-row-fake-agent');
    expect(view.queryByTestId('agents-error')).toBeNull();
  });

  it('列表失败显示可诊断错误', async () => {
    const view = await renderWithRelay(
      <AgentListScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'list_agents') throw new Error('agents unavailable');
          return {};
        })}
        onSelect={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );
    await waitFor(() =>
      expect(view.getByTestId('agents-error')).toHaveTextContent('操作失败，请重试'),
    );
    await fireEvent.press(view.getByTestId('agents-error-details'));
    expect(view.getByTestId('agents-error-detail')).toHaveTextContent(
      /agents unavailable/,
    );
  });
});

describe('[mobile-workspace/agent-detail] Agent 只读详情', () => {
  it('展示完整信息行且不重复检测', async () => {
    const requests: string[] = [];
    const view = await renderWithRelay(
      <AgentDetailScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          requests.push(method);
          if (method === 'list_agents') return { agents: [installedAgent] };
          return {};
        })}
        agentId="fake-agent"
        onChooseComputer={() => undefined}
      />,
    );
    await view.findByTestId('agent-fake-agent');
    expect(view.getByText(/fake · in-session/)).toBeTruthy();
    expect(view.getByText('/usr/local/bin/fake-agent')).toBeTruthy();
    expect(view.getByText('已连接')).toBeTruthy();
    expect(view.getByText('已启用')).toBeTruthy();
    expect(view.queryByText('设为默认 Agent')).toBeNull();
    expect(view.queryByText('安装')).toBeNull();
    expect(requests).not.toContain('detect_agents');
  });

  it('未安装 Agent 展示空版本与最新版本', async () => {
    const view = await renderWithRelay(
      <AgentDetailScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) =>
          method === 'list_agents' ? { agents: [availableAgent] } : {},
        )}
        agentId="claude"
        onChooseComputer={() => undefined}
      />,
    );
    await view.findByTestId('agent-claude');
    expect(view.getByText('9.9.9')).toBeTruthy();
    expect(view.getByText('未安装')).toBeTruthy();
  });
});

describe('[mobile-workspace/models-provider-list] 供应商列表', () => {
  it('展示供应商并回调所点供应商', async () => {
    const onSelect = jest.fn();
    const view = await renderWithRelay(
      <ProviderListScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) =>
          method === 'list_providers' ? { providers: [provider, otherProvider] } : {},
        )}
        onSelect={onSelect}
        onChooseComputer={() => undefined}
      />,
    );
    await view.findByTestId('provider-row-custom');
    expect(view.queryByTestId('refresh-providers')).toBeNull();
    expect(view.getByText('Custom')).toBeTruthy();
    expect(
      within(view.getByTestId('provider-row-custom')).getByTestId('brand-glyph-deepseek'),
    ).toBeTruthy();
    expect(within(view.getByTestId('provider-row-other')).getByText('OT')).toBeTruthy();
    expect(
      within(view.getByTestId('provider-row-custom')).queryByText('1 个模型 · 1 个端点'),
    ).toBeNull();
    await fireEvent.press(view.getByTestId('provider-row-other'));
    expect(onSelect).toHaveBeenCalledWith(otherProvider);
  });

  it('[mobile-workspace/models-provider-groups] 官方订阅在前、已添加供应商在后', async () => {
    const view = await renderWithRelay(
      <ProviderListScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) =>
          method === 'list_providers'
            ? { providers: [provider], officialSubscriptions: [officialSubscription] }
            : {},
        )}
        onSelect={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );

    const officialRow = await view.findByTestId('official-subscription-claude');
    expect(within(officialRow).getByText('Claude Code')).toBeTruthy();
    expect(within(officialRow).getAllByText('未登录').length).toBeGreaterThanOrEqual(1);
    expect(within(officialRow).queryByRole('button')).toBeNull();
    expect(view.getByTestId('provider-row-custom')).toBeTruthy();
    expect(
      view.getAllByTestId(/^provider-group-/).map((node) => node.props.testID),
    ).toEqual(['provider-group-official', 'provider-group-added']);
  });

  it('[mobile-workspace/models-provider-official-only] 仅官方订阅时不显示整体空态', async () => {
    const view = await renderWithRelay(
      <ProviderListScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) =>
          method === 'list_providers'
            ? { providers: [], officialSubscriptions: [officialSubscription] }
            : {},
        )}
        onSelect={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );

    await view.findByTestId('official-subscription-claude');
    expect(view.queryByText('暂无供应商')).toBeNull();
    expect(view.getByTestId('provider-group-added')).toBeTruthy();
  });

  it('[mobile-workspace/providers-cache-first] 供应商列表缓存先行', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profileKey = `${relayOptions.serverUrl}::${relayOptions.computerId}`;
    await cache.saveDocument(profileKey, catalogCacheKeys.providers, {
      providers: [{ ...provider, name: 'Cached' }],
      officialSubscriptions: [officialSubscription],
    });
    const onSyncingChange = jest.fn();
    const pending = async (): Promise<unknown> => new Promise(() => undefined);
    const view = await renderWithRelay(
      <ProviderListScreen
        relayOptions={relayOptions}
        cache={cache}
        createRelay={createRelay(() => pending())}
        onSelect={() => undefined}
        onChooseComputer={() => undefined}
        onSyncingChange={onSyncingChange}
      />,
    );

    await view.findByTestId('provider-row-custom');
    expect(view.getByText('Cached')).toBeTruthy();
    expect(view.getByTestId('official-subscription-claude')).toBeTruthy();
    expect(view.queryByTestId('providers-loading')).toBeNull();
    await waitFor(() => expect(onSyncingChange).toHaveBeenLastCalledWith(true));
  });

  it('下拉刷新只显示下拉指示，不上报 AppBar 同步', async () => {
    const onSyncingChange = jest.fn();
    let providerCalls = 0;
    const view = await renderWithRelay(
      <ProviderListScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'list_providers') {
            providerCalls += 1;
            return providerCalls === 1
              ? { providers: [provider] }
              : new Promise(() => undefined);
          }
          return {};
        })}
        onSelect={() => undefined}
        onChooseComputer={() => undefined}
        onSyncingChange={onSyncingChange}
      />,
    );

    await view.findByTestId('provider-row-custom');
    onSyncingChange.mockClear();
    await act(async () => {
      fireEvent(view.getByTestId('providers-refresh'), 'accessibilityTap');
    });
    await waitFor(() => expect(providerCalls).toBe(2));
    expect(onSyncingChange).not.toHaveBeenCalledWith(true);
  });

  it('[provider-usage/mobile-list-summary] 名称下展示余量摘要', async () => {
    const view = await renderWithRelay(
      <ProviderListScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'list_providers') {
            return { providers: [provider, otherProvider] };
          }
          if (method === 'list_usages') {
            return {
              entries: [
                providerUsage(),
                providerUsage({
                  ref: { kind: 'added_provider', id: 'other' },
                  state: 'unavailable',
                  reason: 'unauthorized',
                  amounts: [],
                  windows: [],
                }),
              ],
            };
          }
          return {};
        })}
        onSelect={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );

    await view.findByTestId('provider-usage-summary-custom');
    expect(view.getByText('余额 ¥110.00')).toBeTruthy();
    expect(view.getByText('Key 无效')).toBeTruthy();
    expect(
      within(view.getByTestId('provider-row-custom')).queryByText('1 个模型 · 1 个端点'),
    ).toBeNull();
  });

  it('[provider-usage/mobile-official-list-summary] 官方订阅展示余量摘要与 stale 标记', async () => {
    const codexSubscription = {
      ...officialSubscription,
      agentId: 'codex',
      agentName: 'Codex',
      providerName: 'ChatGPT',
      authenticated: true,
      subscriptionLogin: true,
      loginStatus: 'authenticated' as const,
      planName: 'Plus',
    };
    const view = await renderWithRelay(
      <ProviderListScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'list_providers') {
            return {
              providers: [],
              officialSubscriptions: [codexSubscription, officialSubscription],
            };
          }
          if (method === 'list_usages') {
            return {
              entries: [
                providerUsage({
                  ref: { kind: 'official_subscription', id: 'codex' },
                  amounts: [],
                  windows: [
                    {
                      id: 'five_hour',
                      label: '5 小时',
                      usedPercent: 30,
                      resetsAt: 0,
                      status: 'ok',
                    },
                    {
                      id: 'seven_day',
                      label: '每周',
                      usedPercent: 60,
                      resetsAt: 0,
                      status: 'ok',
                    },
                  ],
                  stale: true,
                  staleReason: 'upstream_error',
                }),
                providerUsage({
                  ref: { kind: 'official_subscription', id: 'claude' },
                  state: 'unavailable',
                  reason: 'agent_not_authenticated',
                  amounts: [],
                  windows: [],
                }),
              ],
            };
          }
          return {};
        })}
        onSelect={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );

    const codexRow = await view.findByTestId('official-subscription-codex');
    expect(within(codexRow).getByText('5h 70% · week 40% · 上次')).toBeTruthy();
    expect(within(codexRow).queryByText('Plus')).toBeNull();
    expect(within(codexRow).queryByRole('button')).toBeNull();
    expect(
      view.getByTestId('official-usage-summary-claude'),
    ).toHaveTextContent('未登录');
    expect(view.queryByTestId('providers-error')).toBeNull();
  });

  it('[provider-usage/mobile-refresh] 下拉刷新余量并更新官方订阅摘要', async () => {
    const usageCalls: Array<Record<string, unknown> | undefined> = [];
    const view = await renderWithRelay(
      <ProviderListScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method, params) => {
          if (method === 'list_providers') {
            return { providers: [], officialSubscriptions: [officialSubscription] };
          }
          if (method === 'list_usages') {
            usageCalls.push(params);
            return {
              entries: [
                providerUsage({
                  ref: { kind: 'official_subscription', id: 'claude' },
                  amounts: [],
                  windows: [
                    {
                      id: 'five_hour',
                      label: '5 小时',
                      usedPercent: usageCalls.length > 1 ? 20 : 30,
                      resetsAt: 0,
                      status: 'ok',
                    },
                  ],
                }),
              ],
            };
          }
          return {};
        })}
        onSelect={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );

    await view.findByTestId('official-usage-summary-claude');
    expect(view.getByText('5h 70%')).toBeTruthy();
    fireEvent(view.getByTestId('providers-refresh'), 'accessibilityTap');
    await waitFor(() => expect(view.getByText('5h 80%')).toBeTruthy());
    expect(usageCalls).toHaveLength(2);
    expect(usageCalls[0]).toEqual({});
    expect(usageCalls[1]).toEqual({ refresh: true });
  });

  it('[provider-usage/mobile-list-summary] unsupported 不显示摘要', async () => {
    const view = await renderWithRelay(
      <ProviderListScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'list_providers') return { providers: [provider] };
          if (method === 'list_usages') {
            return {
              entries: [
                providerUsage({
                  state: 'unsupported',
                  reason: 'unsupported_provider',
                  amounts: [],
                  windows: [],
                }),
              ],
            };
          }
          return {};
        })}
        onSelect={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );

    await view.findByTestId('provider-row-custom');
    expect(view.queryByTestId('provider-usage-summary-custom')).toBeNull();
    expect(
      within(view.getByTestId('provider-row-custom')).queryByText('1 个模型 · 1 个端点'),
    ).toBeNull();
  });

  it('[provider-usage/mobile-list-summary] 余量请求失败不影响供应商列表', async () => {
    const view = await renderWithRelay(
      <ProviderListScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'list_providers') return { providers: [provider] };
          if (method === 'list_usages') throw new Error('usage unavailable');
          return {};
        })}
        onSelect={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );

    await view.findByTestId('provider-row-custom');
    expect(view.queryByTestId('providers-error')).toBeNull();
    expect(view.queryByTestId('provider-usage-summary-custom')).toBeNull();
  });

  it('[provider-usage/mobile-refresh] 下拉刷新余量并带 refresh', async () => {
    const usageCalls: Array<Record<string, unknown> | undefined> = [];
    const view = await renderWithRelay(
      <ProviderListScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method, params) => {
          if (method === 'list_providers') return { providers: [provider] };
          if (method === 'list_usages') {
            usageCalls.push(params);
            const total = usageCalls.length > 1 ? '120.00' : '110.00';
            return {
              entries: [
                providerUsage({
                  amounts: [
                    {
                      id: 'cny',
                      label: '人民币',
                      unit: 'CNY',
                      total,
                      granted: '',
                      toppedUp: '',
                      used: '',
                    },
                  ],
                }),
              ],
            };
          }
          return {};
        })}
        onSelect={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );

    await view.findByTestId('provider-usage-summary-custom');
    expect(view.getByText('余额 ¥110.00')).toBeTruthy();
    fireEvent(view.getByTestId('providers-refresh'), 'accessibilityTap');
    await waitFor(() => expect(view.getByText('余额 ¥120.00')).toBeTruthy());
    expect(usageCalls).toHaveLength(2);
    expect(usageCalls[1]).toEqual({ refresh: true });
  });
});

describe('[mobile-workspace/models-provider-detail] 供应商详情', () => {
  it('只展示该供应商的端点、模型与可用性', async () => {
    const view = await renderWithRelay(
      <ProviderDetailScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'list_providers') return { providers: [provider, otherProvider] };
          if (method === 'list_agents') return { agents: [installedAgent] };
          if (method === 'list_models') return { models: [availability, otherAvailability] };
          return {};
        })}
        providerId="custom"
        onChooseComputer={() => undefined}
      />,
    );
    await view.findByTestId('provider-detail-custom');
    expect(view.getByText('https://api.example.com')).toBeTruthy();
    expect(view.getAllByText('m1').length).toBeGreaterThan(0);
    expect(view.queryByText('https://other.example.com')).toBeNull();
    expect(view.queryByText('o1')).toBeNull();
  });

  it('Agent 读取失败仍展示供应商数据并显示错误', async () => {
    const view = await renderWithRelay(
      <ProviderDetailScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'list_providers') return { providers: [provider] };
          if (method === 'list_agents') throw new Error('agents unavailable');
          return {};
        })}
        providerId="custom"
        onChooseComputer={() => undefined}
      />,
    );
    await view.findByTestId('provider-detail-custom');
    expect(view.getByText('https://api.example.com')).toBeTruthy();
    await waitFor(() =>
      expect(view.getByTestId('provider-detail-error')).toHaveTextContent(
        '操作失败，请重试',
      ),
    );
    await fireEvent.press(view.getByTestId('provider-detail-error-details'));
    expect(view.getByTestId('provider-detail-error-detail')).toHaveTextContent(
      /agents unavailable/,
    );
  });

  it('[mobile-workspace/provider-detail-cache-first] 供应商详情缓存先行', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profileKey = `${relayOptions.serverUrl}::${relayOptions.computerId}`;
    await cache.saveDocument(
      profileKey,
      catalogCacheKeys.providerSummary('custom'),
      { provider: { ...provider, name: 'Cached Provider' } },
    );
    await cache.saveDocument(
      profileKey,
      catalogCacheKeys.providerModels('custom'),
      { models: [availability] },
    );
    const onSyncingChange = jest.fn();
    const pending = async (): Promise<unknown> => new Promise(() => undefined);
    const view = await renderWithRelay(
      <ProviderDetailScreen
        relayOptions={relayOptions}
        cache={cache}
        createRelay={createRelay(() => pending())}
        providerId="custom"
        onChooseComputer={() => undefined}
        onSyncingChange={onSyncingChange}
      />,
    );

    await view.findByTestId('provider-detail-custom');
    expect(view.getByText('https://api.example.com')).toBeTruthy();
    expect(view.getAllByText('m1').length).toBeGreaterThan(0);
    expect(view.queryByTestId('provider-detail-loading')).toBeNull();
    await waitFor(() => expect(onSyncingChange).toHaveBeenLastCalledWith(true));
  });
  it('[provider-usage/mobile-detail-display] 展示金额、窗口与更新时间', async () => {
    const view = await renderWithRelay(
      <ProviderDetailScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'list_providers') return { providers: [provider] };
          if (method === 'list_agents') return { agents: [installedAgent] };
          if (method === 'list_models') return { models: [availability] };
          if (method === 'get_provider_usage') return { usage: providerUsage() };
          return {};
        })}
        providerId="custom"
        onChooseComputer={() => undefined}
      />,
    );

    await view.findByTestId('provider-usage-section');
    expect(view.getByText('余额与额度')).toBeTruthy();
    expect(view.getByText('¥110.00')).toBeTruthy();
    expect(view.getByText('赠金 ¥10.00 · 充值 ¥100.00')).toBeTruthy();
    expect(view.getByText('剩余 70%')).toBeTruthy();
    expect(
      within(view.getByTestId('usage-window-five_hour')).getByText(/分钟后/),
    ).toBeTruthy();
    expect(view.getByText(/更新于/)).toBeTruthy();
  });

  it('[provider-usage/mobile-detail-display] stale 显示上次结果提示', async () => {
    const view = await renderWithRelay(
      <ProviderDetailScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'list_providers') return { providers: [provider] };
          if (method === 'list_agents') return { agents: [installedAgent] };
          if (method === 'list_models') return { models: [availability] };
          if (method === 'get_provider_usage') {
            return {
              usage: providerUsage({ stale: true, staleReason: 'upstream_error' }),
            };
          }
          return {};
        })}
        providerId="custom"
        onChooseComputer={() => undefined}
      />,
    );

    await view.findByTestId('provider-usage-section');
    expect(view.getByText(/刷新失败（查询失败）/)).toBeTruthy();
  });

  it('[provider-usage/mobile-detail-display] unavailable 显示原因', async () => {
    const view = await renderWithRelay(
      <ProviderDetailScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'list_providers') return { providers: [provider] };
          if (method === 'list_agents') return { agents: [installedAgent] };
          if (method === 'list_models') return { models: [availability] };
          if (method === 'get_provider_usage') {
            return {
              usage: providerUsage({
                state: 'unavailable',
                reason: 'unauthorized',
                amounts: [],
                windows: [],
              }),
            };
          }
          return {};
        })}
        providerId="custom"
        onChooseComputer={() => undefined}
      />,
    );
    await view.findByTestId('provider-usage-section');
    expect(view.getByText('无法获取余量：Key 无效')).toBeTruthy();
  });

  it('[provider-usage/mobile-detail-display] unsupported 隐藏整块', async () => {
    const view = await renderWithRelay(
      <ProviderDetailScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'list_providers') return { providers: [provider] };
          if (method === 'list_agents') return { agents: [installedAgent] };
          if (method === 'list_models') return { models: [availability] };
          if (method === 'get_provider_usage') {
            return {
              usage: providerUsage({
                state: 'unsupported',
                reason: 'unsupported_provider',
                amounts: [],
                windows: [],
              }),
            };
          }
          return {};
        })}
        providerId="custom"
        onChooseComputer={() => undefined}
      />,
    );
    await view.findByTestId('provider-detail-custom');
    await waitFor(() => expect(view.queryByTestId('provider-usage-block')).toBeNull());
  });

  it('[provider-usage/mobile-refresh] 详情刷新带 refresh 并更新金额', async () => {
    const usageCalls: Array<Record<string, unknown> | undefined> = [];
    const view = await renderWithRelay(
      <ProviderDetailScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method, params) => {
          if (method === 'list_providers') return { providers: [provider] };
          if (method === 'list_agents') return { agents: [installedAgent] };
          if (method === 'list_models') return { models: [availability] };
          if (method === 'get_provider_usage') {
            usageCalls.push(params);
            const total = usageCalls.length > 1 ? '120.00' : '110.00';
            return {
              usage: providerUsage({
                amounts: [
                  {
                    id: 'cny',
                    label: '人民币',
                    unit: 'CNY',
                    total,
                    granted: '',
                    toppedUp: '',
                    used: '',
                  },
                ],
                windows: [],
              }),
            };
          }
          return {};
        })}
        providerId="custom"
        onChooseComputer={() => undefined}
      />,
    );

    await view.findByTestId('provider-usage-section');
    expect(view.getByText('¥110.00')).toBeTruthy();
    await fireEvent.press(view.getByTestId('provider-usage-refresh'));
    await waitFor(() => expect(view.getByText('¥120.00')).toBeTruthy());
    expect(usageCalls[0]).toEqual({ providerId: 'custom' });
    expect(usageCalls[1]).toEqual({ providerId: 'custom', refresh: true });
  });

});

describe('[localization/error-copy-locale] 详情页错误文案跟随语言', () => {
  it('Agent 详情加载失败的空态使用英文错误标题', async () => {
    const view = await render(
      <MessagesProvider language="en">
        {wrapWithRelay(
          <AgentDetailScreen
            relayOptions={relayOptions}
            createRelay={createRelay((method) => {
              if (method === 'list_agents') throw new Error('agents unavailable');
              return {};
            })}
            agentId="fake-agent"
            onChooseComputer={() => undefined}
          />,
        )}
      </MessagesProvider>,
    );
    await waitFor(() =>
      expect(view.getByTestId('agent-detail-error')).toBeTruthy(),
    );
    expect(view.getAllByText('Something went wrong; try again').length).toBeGreaterThan(0);
    expect(view.queryByText('操作失败，请重试')).toBeNull();
  });

  it('供应商详情加载失败的空态使用英文错误标题', async () => {
    const view = await render(
      <MessagesProvider language="en">
        {wrapWithRelay(
          <ProviderDetailScreen
            relayOptions={relayOptions}
            createRelay={createRelay((method) => {
              if (method === 'list_providers') throw new Error('providers unavailable');
              return {};
            })}
            providerId="custom"
            onChooseComputer={() => undefined}
          />,
        )}
      </MessagesProvider>,
    );
    await waitFor(() =>
      expect(view.getAllByText('Something went wrong; try again').length).toBeGreaterThan(0),
    );
    expect(view.queryByText('操作失败，请重试')).toBeNull();
  });
});
