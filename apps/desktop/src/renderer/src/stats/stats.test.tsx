import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { UsageGranularity } from '@agentgo/proto/daemon';
import { createFakeDaemon } from '../test-utils.js';
import { StatsPage } from './StatsPage.js';

vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children?: ReactNode }) => (
    <div data-testid="chart-container">{children}</div>
  ),
  BarChart: ({ children }: { children?: ReactNode }) => (
    <svg data-testid="chart-svg">{children}</svg>
  ),
  Bar: () => null,
  CartesianGrid: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
}));

function yesterdayStart(): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
}

function statsReply(overrides: Record<string, unknown> = {}) {
  return {
    buckets: [
      {
        start: BigInt(yesterdayStart()),
        inputCachedTokens: 60n,
        inputUncachedTokens: 40n,
        outputTokens: 10n,
        turnCount: 1n,
        modelRequestCount: 1n,
      },
    ],
    totals: {
      inputCachedTokens: 60n,
      inputUncachedTokens: 40n,
      outputTokens: 10n,
      turnCount: 1n,
      modelRequestCount: 1n,
      turnsWithUsage: 1n,
    },
    agents: [{ id: 'claude', name: 'Claude Code' }],
    providers: [{ id: 'anthropic', name: 'Anthropic' }],
    models: [{ id: 'claude-sonnet-5', name: 'claude-sonnet-5' }],
    ...overrides,
  };
}

describe('[usage-statistics/totals] 统计页展示', () => {
  it('展示 KPI、图例、表格与合计', async () => {
    const daemon = createFakeDaemon({ usageStats: statsReply() });
    render(<StatsPage client={daemon.client} />);

    await screen.findByTestId('usage-chart');
    expect(screen.getByTestId('stats-kpi-cached').textContent).toContain('60');
    expect(screen.getByTestId('stats-kpi-uncached').textContent).toContain('40');
    expect(screen.getByTestId('stats-kpi-output').textContent).toContain('10');
    expect(screen.getByTestId('stats-kpi-turns').textContent).toContain('1');
    expect(screen.getByTestId('stats-kpi-requests').textContent).toContain('请求');
    expect(screen.getByTestId('stats-kpi-requests').textContent).toContain('1');
    expect(screen.queryByTestId('stats-kpi-requests-info')).toBeNull();
    expect(screen.getByText(/覆盖 1\/1 回合/)).toBeTruthy();

    const legend = screen.getByLabelText('图例');
    expect(within(legend).getByText('输入（缓存命中）')).toBeTruthy();
    expect(within(legend).getByText('输入（缓存未命中）')).toBeTruthy();
    expect(within(legend).getByText('输出')).toBeTruthy();

    const table = screen.getByRole('table');
    expect(within(table).getByText('合计')).toBeTruthy();
    expect(within(table).getAllByText('60').length).toBeGreaterThan(0);
    expect(within(table).getAllByText('40').length).toBeGreaterThan(0);
    expect(within(table).getAllByText('10').length).toBeGreaterThan(0);
    expect(
      screen.getByText('回合数按 turn 开始时间统计；Token 与模型请求数按模型响应时间统计。'),
    ).toBeTruthy();
  });

  it('请求模式图例包含回合数与模型请求数', async () => {
    const daemon = createFakeDaemon({ usageStats: statsReply() });
    render(<StatsPage client={daemon.client} />);
    await screen.findByTestId('usage-chart');

    fireEvent.click(screen.getByRole('button', { name: '请求' }));
    const legend = screen.getByLabelText('图例');
    expect(within(legend).getByText('回合数')).toBeTruthy();
    expect(within(legend).getByText('模型请求数')).toBeTruthy();
  });
});

function choosePreset(label: RegExp): void {
  fireEvent.click(screen.getByTestId('stats-range-trigger'));
  const dialog = screen.getByRole('dialog', { name: '时间范围' });
  fireEvent.click(within(dialog).getByRole('button', { name: label }));
}

function applyCustomRange(from: string, to: string): void {
  fireEvent.click(screen.getByTestId('stats-range-trigger'));
  const dialog = screen.getByRole('dialog', { name: '时间范围' });
  fireEvent.change(within(dialog).getByLabelText('开始'), { target: { value: from } });
  fireEvent.change(within(dialog).getByLabelText('结束'), { target: { value: to } });
  fireEvent.click(within(dialog).getByRole('button', { name: '应用' }));
}

describe('[usage-statistics/filters] 筛选与粒度', () => {
  it('默认小时粒度，切换 Agent 与时间范围触发正确请求', async () => {
    const daemon = createFakeDaemon({ usageStats: statsReply() });
    render(<StatsPage client={daemon.client} />);
    await screen.findByTestId('usage-chart');

    await waitFor(() => {
      expect(daemon.calls.getUsageStats).toHaveBeenCalledWith(
        expect.objectContaining({ granularity: UsageGranularity.HOUR }),
      );
    });

    fireEvent.change(screen.getByLabelText('Agent CLI'), { target: { value: 'claude' } });
    await waitFor(() => {
      expect(daemon.calls.getUsageStats).toHaveBeenLastCalledWith(
        expect.objectContaining({
          agentIds: ['claude'],
          granularity: UsageGranularity.HOUR,
        }),
      );
    });

    choosePreset(/近 30 天/);
    await waitFor(() => {
      expect(daemon.calls.getUsageStats).toHaveBeenLastCalledWith(
        expect.objectContaining({ granularity: UsageGranularity.DAY }),
      );
    });
    expect(screen.queryByTestId('stats-chart-hint')).toBeNull();

    const granularityGroup = screen.getByRole('group', { name: '统计粒度' });
    fireEvent.click(within(granularityGroup).getByRole('button', { name: '小时' }));
    expect(await screen.findByTestId('stats-chart-hint')).toBeTruthy();
  });
});

describe('[usage-statistics/adaptive-granularity] 范围自适应粒度', () => {
  it('自定义跨度按 3 天与 90 天分档', async () => {
    const daemon = createFakeDaemon({ usageStats: statsReply() });
    render(<StatsPage client={daemon.client} />);
    await screen.findByTestId('usage-chart');

    applyCustomRange('2026-11-01', '2026-11-03');
    await waitFor(() => {
      expect(daemon.calls.getUsageStats).toHaveBeenLastCalledWith(
        expect.objectContaining({ granularity: UsageGranularity.HOUR }),
      );
    });

    applyCustomRange('2026-11-01', '2026-11-10');
    await waitFor(() => {
      expect(daemon.calls.getUsageStats).toHaveBeenLastCalledWith(
        expect.objectContaining({ granularity: UsageGranularity.DAY }),
      );
    });

    applyCustomRange('2026-01-01', '2026-06-30');
    await waitFor(() => {
      expect(daemon.calls.getUsageStats).toHaveBeenLastCalledWith(
        expect.objectContaining({ granularity: UsageGranularity.MONTH }),
      );
    });
  });

  it('手动覆盖不改范围，仅下次范围变化重新自适应', async () => {
    const daemon = createFakeDaemon({ usageStats: statsReply() });
    render(<StatsPage client={daemon.client} />);
    await screen.findByTestId('usage-chart');

    choosePreset(/近 30 天/);
    await waitFor(() => {
      expect(daemon.calls.getUsageStats).toHaveBeenLastCalledWith(
        expect.objectContaining({ granularity: UsageGranularity.DAY }),
      );
    });

    const granularityGroup = screen.getByRole('group', { name: '统计粒度' });
    fireEvent.click(within(granularityGroup).getByRole('button', { name: '小时' }));
    await waitFor(() => {
      expect(daemon.calls.getUsageStats).toHaveBeenLastCalledWith(
        expect.objectContaining({ granularity: UsageGranularity.HOUR }),
      );
    });

    fireEvent.change(screen.getByLabelText('Agent CLI'), { target: { value: 'claude' } });
    await waitFor(() => {
      expect(daemon.calls.getUsageStats).toHaveBeenLastCalledWith(
        expect.objectContaining({
          agentIds: ['claude'],
          granularity: UsageGranularity.HOUR,
        }),
      );
    });

    choosePreset(/近 7 天/);
    await waitFor(() => {
      expect(daemon.calls.getUsageStats).toHaveBeenLastCalledWith(
        expect.objectContaining({ granularity: UsageGranularity.DAY }),
      );
    });
  });
});

describe('[usage-statistics/time-range] 时间范围弹层', () => {
  it('[usage-statistics/default-range] 默认今天与小时', async () => {
    const daemon = createFakeDaemon({ usageStats: statsReply() });
    render(<StatsPage client={daemon.client} />);
    await screen.findByTestId('usage-chart');

    expect(screen.getByTestId('stats-range-trigger').textContent).toContain('今天');
    await waitFor(() => {
      expect(daemon.calls.getUsageStats).toHaveBeenCalledWith(
        expect.objectContaining({ granularity: UsageGranularity.HOUR }),
      );
    });
  });

  it('打开弹层并选择预设', async () => {
    const daemon = createFakeDaemon({ usageStats: statsReply() });
    render(<StatsPage client={daemon.client} />);
    await screen.findByTestId('usage-chart');

    const trigger = screen.getByRole('button', { name: /今天/ });
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: '时间范围' });
    expect(within(dialog).getByText('结束日含当日', { exact: false })).toBeTruthy();

    const callsBefore = daemon.calls.getUsageStats.mock.calls.length;
    fireEvent.click(within(dialog).getByRole('button', { name: /近 7 天/ }));
    expect(screen.queryByRole('dialog', { name: '时间范围' })).toBeNull();
    expect(screen.getByRole('button', { name: /近 7 天/ })).toBeTruthy();
    await waitFor(() => {
      expect(daemon.calls.getUsageStats.mock.calls.length).toBeGreaterThan(callsBefore);
    });
  });

  it('应用自定义区间并校验结束日期', async () => {
    const daemon = createFakeDaemon({ usageStats: statsReply() });
    render(<StatsPage client={daemon.client} />);
    await screen.findByTestId('usage-chart');

    fireEvent.click(screen.getByRole('button', { name: /今天/ }));
    const dialog = screen.getByRole('dialog', { name: '时间范围' });
    fireEvent.change(within(dialog).getByLabelText('开始'), {
      target: { value: '2026-11-01' },
    });
    fireEvent.change(within(dialog).getByLabelText('结束'), {
      target: { value: '2026-11-10' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '应用' }));

    expect(screen.queryByRole('dialog', { name: '时间范围' })).toBeNull();
    const trigger = screen.getByRole('button', { name: /自定义/ });
    expect(trigger.textContent).toContain('11-01');
    expect(trigger.textContent).toContain('11-10');

    fireEvent.click(trigger);
    const reopened = screen.getByRole('dialog', { name: '时间范围' });
    fireEvent.change(within(reopened).getByLabelText('开始'), {
      target: { value: '2026-11-10' },
    });
    fireEvent.change(within(reopened).getByLabelText('结束'), {
      target: { value: '2026-11-01' },
    });
    fireEvent.click(within(reopened).getByRole('button', { name: '应用' }));
    expect(within(reopened).getByRole('alert').textContent).toContain(
      '结束日期必须不早于开始日期',
    );
  });

  it('Escape 关闭弹层', async () => {
    const daemon = createFakeDaemon({ usageStats: statsReply() });
    render(<StatsPage client={daemon.client} />);
    await screen.findByTestId('usage-chart');

    fireEvent.click(screen.getByRole('button', { name: /今天/ }));
    expect(screen.getByRole('dialog', { name: '时间范围' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '时间范围' })).toBeNull();
    });
  });
});

describe('[usage-statistics/coverage] 数据覆盖', () => {
  it('无 usage 上报时模型请求数显示 —', async () => {
    const daemon = createFakeDaemon({
      usageStats: statsReply({
        buckets: [
          {
            start: BigInt(yesterdayStart()),
            inputCachedTokens: 0n,
            inputUncachedTokens: 0n,
            outputTokens: 0n,
            turnCount: 2n,
            modelRequestCount: 0n,
          },
        ],
        totals: {
          inputCachedTokens: 0n,
          inputUncachedTokens: 0n,
          outputTokens: 0n,
          turnCount: 2n,
          modelRequestCount: 0n,
          turnsWithUsage: 0n,
        },
      }),
    });
    render(<StatsPage client={daemon.client} />);
    await screen.findByTestId('usage-chart');

    expect(screen.getByTestId('stats-kpi-requests').textContent).toContain('—');
    expect(
      screen.getByTestId('stats-kpi-requests-info').getAttribute('title'),
    ).toContain('没有可用上报');
    expect(screen.getByText(/当前范围没有可用上报/)).toBeTruthy();
    expect(screen.getByText(/所选范围没有 Agent 上报 token usage/)).toBeTruthy();
    const table = screen.getByRole('table');
    expect(within(table).getAllByText('—')).toHaveLength(2);
  });

  it('部分覆盖时信息图标标注覆盖回合数', async () => {
    const daemon = createFakeDaemon({
      usageStats: statsReply({
        totals: {
          inputCachedTokens: 60n,
          inputUncachedTokens: 40n,
          outputTokens: 10n,
          turnCount: 2n,
          modelRequestCount: 1n,
          turnsWithUsage: 1n,
        },
      }),
    });
    render(<StatsPage client={daemon.client} />);
    await screen.findByTestId('usage-chart');

    expect(
      screen.getByTestId('stats-kpi-requests-info').getAttribute('title'),
    ).toContain('覆盖 1/2 回合');
    expect(screen.getByText(/覆盖 1\/2 回合/)).toBeTruthy();
  });

  it('无数据时展示空状态', async () => {
    const daemon = createFakeDaemon({
      usageStats: statsReply({
        buckets: [],
        totals: {
          inputCachedTokens: 0n,
          inputUncachedTokens: 0n,
          outputTokens: 0n,
          turnCount: 0n,
          modelRequestCount: 0n,
          turnsWithUsage: 0n,
        },
      }),
    });
    render(<StatsPage client={daemon.client} />);
    expect(await screen.findByTestId('stats-empty')).toBeTruthy();
  });

  it('加载失败展示可读错误', async () => {
    const daemon = createFakeDaemon();
    daemon.calls.getUsageStats.mockRejectedValueOnce(new Error('boom'));
    render(<StatsPage client={daemon.client} />);
    const error = await screen.findByTestId('stats-error');
    expect(error.textContent).toBe('操作失败，请重试');
    fireEvent.click(screen.getByTestId('stats-error-details'));
    expect(screen.getByTestId('stats-error-detail').textContent).toContain('boom');
  });
});
