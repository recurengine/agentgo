import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { renderWithRelay } from '../../../testing/render.js';
import type { MobileRelayClient, MobileRelayOptions } from '../../../platform/relay';
import { StatsScreen } from '../StatsScreen';

const relayOptions = {
  serverUrl: 'http://127.0.0.1:1',
  computerId: 'c1',
  getAccessToken: async () => 'token',
  deviceId: 'd1',
  pairingKey: 'pairing-key',
};

function reply(overrides: Record<string, unknown> = {}) {
  return {
    buckets: [
      {
        start: 1_700_000_000_000,
        inputCachedTokens: 60,
        inputUncachedTokens: 40,
        outputTokens: 10,
        turnCount: 1,
        modelRequestCount: 1,
      },
    ],
    totals: {
      inputCachedTokens: 60,
      inputUncachedTokens: 40,
      outputTokens: 10,
      turnCount: 1,
      modelRequestCount: 1,
      turnsWithUsage: 1,
    },
    agents: [{ id: 'claude', name: 'Claude Code' }],
    providers: [{ id: 'anthropic', name: 'Anthropic' }],
    models: [{ id: 'claude-sonnet-5', name: 'claude-sonnet-5' }],
    ...overrides,
  };
}

function createRelay(handler: (params: Record<string, unknown>) => unknown) {
  const request = jest.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'get_usage_stats') return handler(params ?? {});
    return {};
  });
  const client = {
    connect: jest.fn(async () => undefined),
    request,
    close: jest.fn(),
  } as unknown as MobileRelayClient;
  return { client, request };
}

const createRelayFor = (client: MobileRelayClient) => (_options: MobileRelayOptions) => client;

async function renderStats(
  handler: (params: Record<string, unknown>) => unknown,
): Promise<{
  view: Awaited<ReturnType<typeof renderWithRelay>>;
  request: jest.Mock;
}> {
  const { client, request } = createRelay(handler);
  const view = await renderWithRelay(
    <StatsScreen
      relayOptions={relayOptions}
      createRelay={createRelayFor(client)}
      onChooseComputer={() => undefined}
    />,
  );
  await view.findByTestId('stats-kpi-cached');
  return { view, request };
}

function usageCalls(request: jest.Mock): Array<Record<string, unknown>> {
  return request.mock.calls
    .filter((call) => call[0] === 'get_usage_stats')
    .map((call) => call[1] as Record<string, unknown>);
}

type StatsView = Awaited<ReturnType<typeof renderWithRelay>>;

async function choosePreset(view: StatsView, key: string): Promise<void> {
  await fireEvent.press(view.getByTestId('stats-range-trigger'));
  await fireEvent.press(await view.findByTestId(`stats-range-preset-${key}`));
}

async function applyCustomDates(
  view: StatsView,
  from: string,
  to: string,
): Promise<void> {
  await fireEvent.press(view.getByTestId('stats-range-trigger'));
  await fireEvent.changeText(await view.findByTestId('stats-range-from'), from);
  await fireEvent.changeText(view.getByTestId('stats-range-to'), to);
  await fireEvent.press(view.getByTestId('stats-range-apply'));
}

describe('[usage-statistics/mobile-page] 移动统计页', () => {
  it('默认今天与小时，展示 KPI、图表与合计', async () => {
    const { view, request } = await renderStats(async () => reply());

    const calls = usageCalls(request);
    expect(calls[0]).toMatchObject({
      granularity: 'hour',
      agentIds: [],
      providerIds: [],
      modelIds: [],
    });
    expect(view.getByTestId('stats-kpi-cached')).toHaveTextContent(/60/);
    expect(view.getByTestId('stats-kpi-uncached')).toHaveTextContent(/40/);
    expect(view.getByTestId('stats-kpi-output')).toHaveTextContent(/10/);
    expect(view.getByTestId('stats-kpi-turns')).toHaveTextContent(/1/);
    expect(view.getByTestId('stats-kpi-requests')).toHaveTextContent(/1/);
    expect(view.getByTestId('stats-chart')).toBeTruthy();
    expect(view.getByTestId('stats-table')).toBeTruthy();
    expect(view.getByTestId('stats-total')).toBeTruthy();
    expect(view.getByText(/覆盖 1\/1 回合/)).toBeTruthy();
  });

  it('粒度与三维筛选写入请求参数', async () => {
    const { view, request } = await renderStats(async () => reply());

    await fireEvent.press(view.getByTestId('stats-granularity-day'));
    await waitFor(() =>
      expect(usageCalls(request).at(-1)).toMatchObject({ granularity: 'day' }),
    );

    await fireEvent.press(view.getByTestId('stats-filter-agent'));
    await view.findByTestId('stats-option-agent-claude');
    await fireEvent.press(view.getByTestId('stats-option-agent-claude'));
    await waitFor(() =>
      expect(usageCalls(request).at(-1)).toMatchObject({ agentIds: ['claude'] }),
    );

    await fireEvent.press(view.getByTestId('stats-filter-provider'));
    await view.findByTestId('stats-option-provider-anthropic');
    await fireEvent.press(view.getByTestId('stats-option-provider-anthropic'));
    await waitFor(() =>
      expect(usageCalls(request).at(-1)).toMatchObject({ providerIds: ['anthropic'] }),
    );
  });
});

describe('[usage-statistics/mobile-time-range] 移动时间范围', () => {
  it('选择快捷范围后重新查询', async () => {
    const { view, request } = await renderStats(async () => reply());
    await fireEvent.press(view.getByTestId('stats-range-trigger'));
    await fireEvent.press(await view.findByTestId('stats-range-preset-last7'));
    await waitFor(() => expect(usageCalls(request).length).toBeGreaterThan(1));
    const last = usageCalls(request).at(-1) ?? {};
    expect(last).toMatchObject({ granularity: 'day' });
    const from = Number(last.from);
    const to = Number(last.to);
    expect(to - from).toBeGreaterThan(6 * 24 * 60 * 60_000);
    expect(to - from).toBeLessThan(8 * 24 * 60 * 60_000);
  });

  it('拒绝无效自定义日期且不发起查询', async () => {
    const { view, request } = await renderStats(async () => reply());
    await fireEvent.press(view.getByTestId('stats-range-trigger'));
    await fireEvent.changeText(await view.findByTestId('stats-range-from'), 'bad');
    await fireEvent.changeText(view.getByTestId('stats-range-to'), '2026-03-15');
    await fireEvent.press(view.getByTestId('stats-range-apply'));
    expect(view.getByTestId('stats-range-error')).toHaveTextContent(/有效的起止日期/);
    expect(usageCalls(request)).toHaveLength(1);
  });

  it('自动月粒度可查询，手动切小时超过 5000 桶才拦截', async () => {
    const { view, request } = await renderStats(async () => reply());
    await applyCustomDates(view, '2020-01-01', '2020-12-31');

    await waitFor(() =>
      expect(usageCalls(request).at(-1)).toMatchObject({ granularity: 'month' }),
    );
    expect(view.queryByTestId('stats-error')).toBeNull();
    const callsAfterRange = usageCalls(request).length;

    await fireEvent.press(view.getByTestId('stats-granularity-hour'));
    await waitFor(() =>
      expect(view.getByTestId('stats-error')).toHaveTextContent(/5000/),
    );
    expect(usageCalls(request)).toHaveLength(callsAfterRange);
  });
});

describe('[usage-statistics/mobile-adaptive-granularity] 移动端范围自适应粒度', () => {
  it('预设与自定义跨度按 3 天与 90 天分档', async () => {
    const { view, request } = await renderStats(async () => reply());

    await choosePreset(view, 'last7');
    await waitFor(() =>
      expect(usageCalls(request).at(-1)).toMatchObject({ granularity: 'day' }),
    );

    await applyCustomDates(view, '2026-01-01', '2026-01-03');
    await waitFor(() =>
      expect(usageCalls(request).at(-1)).toMatchObject({ granularity: 'hour' }),
    );

    await applyCustomDates(view, '2026-01-01', '2026-01-04');
    await waitFor(() =>
      expect(usageCalls(request).at(-1)).toMatchObject({ granularity: 'day' }),
    );

    await applyCustomDates(view, '2026-01-01', '2026-06-30');
    await waitFor(() =>
      expect(usageCalls(request).at(-1)).toMatchObject({ granularity: 'month' }),
    );
  });

  it('手动覆盖在筛选变化时保留，换范围后重新自适应', async () => {
    const { view, request } = await renderStats(async () => reply());

    await choosePreset(view, 'last30');
    await waitFor(() =>
      expect(usageCalls(request).at(-1)).toMatchObject({ granularity: 'day' }),
    );

    await fireEvent.press(view.getByTestId('stats-granularity-hour'));
    await waitFor(() =>
      expect(usageCalls(request).at(-1)).toMatchObject({ granularity: 'hour' }),
    );

    await fireEvent.press(view.getByTestId('stats-filter-agent'));
    await view.findByTestId('stats-option-agent-claude');
    await fireEvent.press(view.getByTestId('stats-option-agent-claude'));
    await waitFor(() =>
      expect(usageCalls(request).at(-1)).toMatchObject({
        agentIds: ['claude'],
        granularity: 'hour',
      }),
    );

    await choosePreset(view, 'last7');
    await waitFor(() =>
      expect(usageCalls(request).at(-1)).toMatchObject({ granularity: 'day' }),
    );
  });
});

describe('[usage-statistics/mobile-states] 移动统计状态', () => {
  it('无数据展示空态', async () => {
    const { client } = createRelay(async () =>
      reply({
        buckets: [],
        totals: {
          inputCachedTokens: 0,
          inputUncachedTokens: 0,
          outputTokens: 0,
          turnCount: 0,
          modelRequestCount: 0,
          turnsWithUsage: 0,
        },
        agents: [],
        providers: [],
        models: [],
      }),
    );
    const view = await renderWithRelay(
      <StatsScreen
        relayOptions={relayOptions}
        createRelay={createRelayFor(client)}
        onChooseComputer={() => undefined}
      />,
    );
    await view.findByTestId('stats-empty');
    expect(view.getByTestId('stats-empty')).toBeTruthy();
  });

  it('查询失败保留上一份数据并显示错误', async () => {
    let calls = 0;
    const { view } = await renderStats(async () => {
      calls += 1;
      if (calls > 1) throw new Error('stats unavailable');
      return reply();
    });
    await fireEvent.press(view.getByTestId('stats-granularity-day'));
    await waitFor(() =>
      expect(view.getByTestId('stats-error')).toHaveTextContent('操作失败，请重试'),
    );
    await fireEvent.press(view.getByTestId('stats-error-details'));
    expect(view.getByTestId('stats-error-detail')).toHaveTextContent(
      /stats unavailable/,
    );
    expect(view.getByTestId('stats-kpi-cached')).toHaveTextContent(/60/);
  });

  it('无电脑时显示不可用并允许选择电脑', async () => {
    const onChooseComputer = jest.fn();
    const view = await renderWithRelay(
      <StatsScreen relayOptions={null} onChooseComputer={onChooseComputer} />,
    );
    expect(view.getByText(/统计不可用/)).toBeTruthy();
    await fireEvent.press(view.getByText('选择电脑'));
    expect(onChooseComputer).toHaveBeenCalledTimes(1);
  });

  it('自动日粒度渲染图表，手动切小时才超过 400 桶提示', async () => {
    const { view, request } = await renderStats(async () => reply());
    await applyCustomDates(view, '2026-01-01', '2026-01-31');

    await waitFor(() =>
      expect(usageCalls(request).at(-1)).toMatchObject({ granularity: 'day' }),
    );
    expect(view.getByTestId('stats-chart')).toBeTruthy();
    expect(view.queryByTestId('stats-chart-hint')).toBeNull();

    await fireEvent.press(view.getByTestId('stats-granularity-hour'));
    await waitFor(() => expect(view.getByTestId('stats-chart-hint')).toBeTruthy());
    expect(usageCalls(request).at(-1)).toMatchObject({ granularity: 'hour' });
    expect(view.getByTestId('stats-table')).toBeTruthy();
  });

  it('无 usage 上报时模型请求数显示 — 并标注覆盖', async () => {
    const { view } = await renderStats(async () =>
      reply({
        totals: {
          inputCachedTokens: 0,
          inputUncachedTokens: 0,
          outputTokens: 0,
          turnCount: 1,
          modelRequestCount: 0,
          turnsWithUsage: 0,
        },
      }),
    );
    expect(view.getByTestId('stats-kpi-requests')).toHaveTextContent(/—/);
    expect(view.getByText(/当前范围没有可用上报/)).toBeTruthy();
  });

  it('丢弃过期响应，不覆盖较新的筛选结果', async () => {
    const pending: Array<{
      params: Record<string, unknown>;
      resolve: (value: unknown) => void;
    }> = [];
    const client = {
      connect: jest.fn(async () => undefined),
      request: jest.fn((method: string, params?: Record<string, unknown>) => {
        if (method === 'get_usage_stats') {
          return new Promise((resolve) => {
            pending.push({ params: params ?? {}, resolve });
          });
        }
        return Promise.resolve({});
      }),
      close: jest.fn(),
    } as unknown as MobileRelayClient;
    const view = await renderWithRelay(
      <StatsScreen
        relayOptions={relayOptions}
        createRelay={createRelayFor(client)}
        onChooseComputer={() => undefined}
      />,
    );
    await waitFor(() => expect(pending).toHaveLength(1));
    await fireEvent.press(view.getByTestId('stats-granularity-day'));
    await waitFor(() => expect(pending).toHaveLength(2));

    const newer = reply({ totals: { ...reply().totals, outputTokens: 222 } });
    const older = reply({ totals: { ...reply().totals, outputTokens: 111 } });
    await act(async () => {
      pending[1]?.resolve(newer);
    });
    await waitFor(() =>
      expect(view.getByTestId('stats-kpi-output')).toHaveTextContent(/222/),
    );
    await act(async () => {
      pending[0]?.resolve(older);
    });
    expect(view.getByTestId('stats-kpi-output')).toHaveTextContent(/222/);
  });
});
