import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { EffortLevel, SessionStatus, SwitchEffectiveAt, SwitchStrategy, type AgentInfo, type ModelAvailability } from '@agentgo/proto/daemon';
import { Code, ConnectError } from '@connectrpc/connect';
import type { Event, Session } from '@agentgo/client/daemon';
import { workspaceUnavailableMessage } from '@agentgo/core/projects';
import type { FileContextMenuActionPayload } from '../../shared/file-context-menu.js';
import { App } from './App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  createFakeServer,
  loggedInCloudSession,
  createSessionViaNewChat,
  desktopSettings,
  daemonEvent,
  daemonLiveEvent,
  fakeAgent,
  fakeSession,
  type FakeDaemon,
} from './test-utils.js';

beforeAll(() => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:test-image'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: vi.fn(),
  });
});

function modelAvailability(
  providerId: string,
  modelId: string,
  providerName: string,
  providerOfficial: boolean,
  state = 1,
): ModelAvailability {
  return {
    model: { providerId, modelId },
    providerName,
    providerOfficial,
    state,
    effectiveEffortLevels: [1, 2, 3],
    reasons: [],
  } as unknown as ModelAvailability;
}

async function openSession(
  daemon: FakeDaemon,
  settings: ReturnType<typeof desktopSettings> = desktopSettings(),
): Promise<void> {
  render(
    <App
      daemonClient={daemon.client}
      initialSettings={settings}
      storage={new MemoryStorage()}
    />,
  );
  await createSessionViaNewChat();
  await waitFor(() => expect(daemon.client.getSession).toHaveBeenCalled());
  await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('completed'));
  await act(async () => {
    await Promise.resolve();
  });
}

function chatPngFile(name = 'shot.png'): File {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const file = new File([bytes], name, { type: 'image/png' });
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => bytes.buffer as ArrayBuffer,
  });
  return file;
}

function sendMessage(text: string): void {
  fireEvent.change(screen.getByTestId('chat-input'), { target: { value: text } });
  fireEvent.click(screen.getByTestId('send'));
}

function expectRunningMarkerBeforeTitle(group: HTMLElement): void {
  const leading = group.querySelector('.transcript-group-leading');
  const marker = group.querySelector('.transcript-group-running');
  expect(leading).toBeTruthy();
  expect(marker).toBeTruthy();
  expect(leading?.contains(marker)).toBe(true);
  expect(leading?.nextElementSibling?.classList.contains('transcript-tool-name')).toBe(true);
  expect(group.querySelector('.transcript-tool-stats .transcript-group-running')).toBeNull();
  expect(group.querySelector('.transcript-tool-stats .transcript-caret')).toBeTruthy();
}

const LIVE_TYPES = new Set([
  'turn.delta',
  'turn.snapshot',
  'turn.item.started',
  'turn.item.completed',
  'turn.usage',
  'session.prompt_suggestion',
]);

async function push(type: string, payload: Record<string, unknown> = {}): Promise<void> {
  await act(async () => {
    queueMicrotask(() => undefined);
  });
  const daemon = activeDaemon;
  await act(async () => {
    if (LIVE_TYPES.has(type)) {
      daemon.liveQueue.push(daemonLiveEvent(type, payload));
    } else {
      daemon.queue.push(daemonEvent(type, payload));
    }
    await Promise.resolve();
  });
}

async function pushTool(item: Record<string, unknown>): Promise<void> {
  await push('turn.item.completed', {
    turnId: 't1',
    item: { type: 'toolCall', provider: 'fake', status: 'completed', ...item },
  });
}

async function pushEvent(event: Event): Promise<void> {
  await act(async () => {
    queueMicrotask(() => undefined);
  });
  await act(async () => {
    activeDaemon.queue.push(event);
    await Promise.resolve();
  });
}

let activeDaemon: FakeDaemon;

describe('[desktop-chat/streaming] 会话流式与工具栏', () => {
  it('增量更新、完成回到空闲，运行中禁用 Agent 且模型切换不显示提示', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('hi');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());
    await waitFor(() =>
      expect(document.querySelector('.group-label')?.textContent).toContain('运行中'),
    );
    expect(screen.getByTestId('session-session-1').textContent).not.toContain('运行中');
    expect(screen.getByText('hi')).toBeTruthy();

    await push('turn.started', { turnId: 't1' });
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('running'));
    expect((screen.getByTestId('agent-select') as HTMLSelectElement).disabled).toBe(true);
    expect(screen.queryByTestId('env-select')).toBeNull();
    const modelTrigger = screen.getByTestId('model-tree-trigger') as HTMLButtonElement;
    expect(modelTrigger.disabled).toBe(false);

    await push('turn.delta', { text: 'Hel' });
    await push('turn.delta', { text: 'lo' });
    await waitFor(() => expect(screen.getByText('Hello')).toBeTruthy());

    fireEvent.click(modelTrigger);
    await waitFor(() =>
      expect(screen.getByTestId('model-tree-model-fake/two')).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId('model-tree-model-fake/two'));
    await waitFor(() => expect(daemon.calls.setSessionModel).toHaveBeenCalled());
    await waitFor(() => expect(modelTrigger.textContent).toContain('two'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText('已应用到当前轮')).toBeNull();
    expect(screen.queryByTestId('chat-notice')).toBeNull();

    await push('turn.completed');
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('completed'));
  });
});

describe('[desktop-chat/running-after-user] 工作指示位于用户消息之后', () => {
  it('远端状态先到时不显示工作行，durable 用户行后显示在其后', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);

    await push('turn.started', { turnId: 't1', clientTurnId: 'remote-1' });
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('running'));
    expect(screen.queryByTestId('running-line')).toBeNull();

    await push('turn.delta', { turnId: 't1', itemId: 'm1', text: 'working' });
    expect(screen.queryByTestId('running-line')).toBeNull();

    const line = {
      ...daemonEvent('user', {}),
      turnId: 't1',
      rowKind: 'line',
      type: 'user',
      payloadJson: JSON.stringify({
        type: 'user',
        uuid: 'u1',
        message: { role: 'user', content: 'hello' },
      }),
    } as Event;
    await pushEvent(line);

    await waitFor(() => expect(screen.getByTestId('running-line')).toBeTruthy());
    expect(screen.getByText('hello')).toBeTruthy();
    const runningLine = screen.getByTestId('running-line');
    expect(runningLine.closest('.chat-scroll')).toBeNull();
    expect(runningLine.closest('.composer-stack')).toBeTruthy();
    const input = screen.getByTestId('chat-input');
    expect(
      runningLine.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe('[desktop-chat/running-status-line] 运行状态行', () => {
  it('固定文案与元信息顺序，工具活动单独展示在对话中', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('inspect the script');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());

    await pushEvent({
      ...daemonEvent('turn.started', { turnId: 't1' }),
      createdAt: BigInt(Date.now() - 2_000),
    } as Event);
    await waitFor(() => expect(screen.getByTestId('running-line')).toBeTruthy());

    const line = screen.getByTestId('running-line');
    expect(line.querySelector('.transcript-running-text')?.textContent).toBe('思考中');
    expect(line.textContent).toMatch(/\(\d+s\)/);
    expect(line.textContent).not.toContain('esc');

    await push('turn.usage', {
      turnId: 't1',
      usage: { inputTokens: 9_876, outputTokens: 322 },
    });
    await waitFor(() =>
      expect(screen.getByTestId('running-line').textContent).toContain('↓ 322 tokens'),
    );
    expect(screen.getByTestId('running-line').textContent).toMatch(
      /\(\d+s · ↓ 322 tokens\)/,
    );
    expect(screen.getByTestId('running-line').textContent).not.toContain('9.9k tokens');

    await push('turn.usage', {
      turnId: 't1',
      contextUsage: { usedTokens: 42, windowTokens: 200 },
    });
    expect(screen.getByTestId('running-line').textContent).toContain('↓ 322 tokens');

    await push('turn.item.started', {
      turnId: 't1',
      item: {
        type: 'toolCall',
        id: 'tool-read',
        name: 'Read',
        kind: 'other',
        provider: 'fake',
        status: 'inProgress',
        input: { file_path: 'src/app.ts' },
      },
    });
    const readGroup = await screen.findByTestId('tool-group-group-tool-read');
    expect(readGroup.textContent).toContain('正在读取 src/app.ts');
    expect(screen.queryByTestId('tool-group-items-group-tool-read')).toBeNull();
    expect(screen.getByTestId('running-line').textContent).toContain('思考中');
    expect(screen.getByTestId('running-line').textContent).not.toContain('正在读取');

    await push('turn.item.started', {
      turnId: 't1',
      item: {
        type: 'toolCall',
        id: 'tool-bash',
        name: 'Bash',
        kind: 'command',
        provider: 'fake',
        status: 'inProgress',
        input: {
          command: "sed -n '1,200p' dev-ios.sh",
          description: 'Inspect the script',
        },
      },
    });
    await waitFor(() => expect(screen.getByTestId('tool-tool-bash')).toBeTruthy());
    const activity = screen.getByTestId('tool-tool-bash');
    expect(activity.textContent).toContain('Inspect the script');
    expect(activity.textContent).not.toContain('Bash');
    expect(screen.getByTestId('tool-command-tool-bash').textContent).toContain(
      "sed -n '1,200p' dev-ios.sh",
    );
    expect(line.textContent).not.toContain('Inspect the script');
    expect(line.textContent).not.toContain("sed -n '1,200p' dev-ios.sh");
    expect(line.textContent).toContain('思考中');

    await push('turn.completed', { turnId: 't1' });
    await waitFor(() => expect(screen.queryByTestId('running-line')).toBeNull());
  });
});

describe('[desktop-chat/running-status-pinned] 状态行固定与隐藏', () => {
  it('固定在输入区上方且 turn 终态隐藏', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('finish');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());
    await push('turn.started', { turnId: 't1' });
    await waitFor(() => expect(screen.getByTestId('running-line')).toBeTruthy());

    const line = screen.getByTestId('running-line');
    expect(line.closest('.chat-scroll')).toBeNull();
    expect(line.closest('.composer-stack')).toBeTruthy();
    fireEvent.scroll(screen.getByTestId('chat-scroll'), { target: { scrollTop: 0 } });
    expect(screen.getByTestId('running-line')).toBeTruthy();

    await push('turn.completed', { turnId: 't1' });
    await waitFor(() => expect(screen.queryByTestId('running-line')).toBeNull());
  });
});

describe('[desktop-chat/session-list-live-metadata] 列表元数据随事件更新', () => {
  it('首个 turn 生成标题后侧边栏与顶部标题立即更新，且不额外拉取会话', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    const getCalls = vi.mocked(daemon.client.getSession).mock.calls.length;
    const listCalls = vi.mocked(daemon.client.listSessions).mock.calls.length;
    expect(screen.getByTestId('session-session-1').textContent).toContain('会话 session-');

    const createdAt = Date.now();
    const metadata = {
      id: 'session-1',
      agentId: 'fake-agent',
      title: 'hello metadata',
      createdAt,
    };
    await push('session.updated', {
      session: {
        ...metadata,
        status: SessionStatus.RUNNING,
        updatedAt: createdAt,
        lastUserMessageAt: createdAt,
      },
    });

    await waitFor(() =>
      expect(screen.getByTestId('session-session-1').textContent).toContain('hello metadata'),
    );
    expect(document.querySelector('.session-title-row h2')?.textContent).toBe('hello metadata');
    expect(screen.getByTestId('session-session-1').textContent).not.toContain('运行中');
    expect(document.querySelector('.group-label')?.textContent).toContain('运行中');

    await push('session.updated', {
      session: {
        ...metadata,
        status: SessionStatus.COMPLETED,
        updatedAt: createdAt + 1,
        lastUserMessageAt: createdAt,
      },
    });
    await waitFor(() =>
      expect(document.querySelector('.group-label')?.textContent).toContain('已完成'),
    );
    expect(screen.getByTestId('session-session-1').textContent).not.toContain('已完成');
    expect(vi.mocked(daemon.client.getSession).mock.calls.length).toBe(getCalls);
    expect(vi.mocked(daemon.client.listSessions).mock.calls.length).toBe(listCalls);
  });

  it('状态事件使会话移动到对应状态分组', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    expect(document.querySelector('.group-label')?.textContent).toContain('已完成');
    expect(screen.getByTestId('session-session-1').textContent).not.toContain('已完成');

    await push('session.updated', {
      session: {
        id: 'session-1',
        agentId: 'fake-agent',
        title: '',
        status: SessionStatus.PENDING,
        createdAt: 0,
        updatedAt: 1,
        lastUserMessageAt: 0,
      },
    });

    await waitFor(() =>
      expect(document.querySelector('.group-label')?.textContent).toContain('待处理'),
    );
    expect(screen.getByTestId('session-session-1').textContent).not.toContain('待处理');
    const labels = Array.from(document.querySelectorAll('.group-label')).map(
      (element) => element.textContent ?? '',
    );
    expect(labels).toHaveLength(1);
    expect(labels[0]).toContain('待处理');
  });
});

describe('[desktop-chat/session-list-order] 侧边栏排序与状态分组', () => {
  function sessionAt(
    id: string,
    lastUserMessageAt: number,
    updatedAt: number,
    status: SessionStatus = SessionStatus.COMPLETED,
    createdAt = lastUserMessageAt,
  ): Session {
    return {
      ...fakeSession,
      id,
      title: id,
      status,
      createdAt: BigInt(createdAt),
      updatedAt: BigInt(updatedAt),
      lastUserMessageAt: BigInt(lastUserMessageAt),
    } as Session;
  }

  it('[desktop-chat/session-list-grouping] 按状态分组，ended 归入已完成，组内按最后用户消息倒序', async () => {
    const now = Date.now();
    const sessions = [
      sessionAt('completed-old', now - 5_000, now),
      sessionAt('pending', now - 3_000, now, SessionStatus.PENDING),
      sessionAt('running-newer', now - 1_000, now, SessionStatus.RUNNING),
      sessionAt('running-older', now - 2_000, now, SessionStatus.RUNNING),
      sessionAt('ended', now - 4_000, now, SessionStatus.ENDED),
    ];
    const daemon = createFakeDaemon({ sessions, session: sessions[1]! });

    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('session-pending')).toBeTruthy());
    const order = Array.from(
      document.querySelectorAll('.session-select[data-testid^="session-"]'),
    ).map((element) => element.getAttribute('data-testid'));
    expect(order).toEqual([
      'session-pending',
      'session-running-newer',
      'session-running-older',
      'session-ended',
      'session-completed-old',
    ]);

    const labels = Array.from(document.querySelectorAll('.group-label')).map(
      (element) => element.textContent ?? '',
    );
    expect(labels).toHaveLength(3);
    expect(labels[0]).toContain('待处理');
    expect(labels[1]).toContain('运行中');
    expect(labels[2]).toContain('已完成');

    expect(screen.getByTestId('session-ended').querySelector('.li-status')).toBeNull();
    expect(screen.getByTestId('session-pending').querySelector('.li-status')).toBeNull();
    expect(screen.getByTestId('session-running-newer').querySelector('.li-status')).toBeNull();
    expect(screen.getByTestId('session-completed-old').querySelector('.li-status')).toBeNull();
    expect(screen.queryByText('已结束')).toBeNull();
    expect(document.querySelector('.filter-chip')).toBeNull();
    expect(screen.getByTestId('session-completed-old').querySelector('.li-time')?.textContent).toContain(
      '刚刚',
    );
  });

  it('空状态分组不展示', async () => {
    const now = Date.now();
    const sessions = [sessionAt('only-completed', now, now)];
    const daemon = createFakeDaemon({ sessions, session: sessions[0]! });

    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('session-only-completed')).toBeTruthy());
    const labels = Array.from(document.querySelectorAll('.group-label')).map(
      (element) => element.textContent ?? '',
    );
    expect(labels).toHaveLength(1);
    expect(labels[0]).toContain('已完成');
  });

  it('[desktop-chat/session-list-live-metadata] 更晚的最后用户消息使会话实时置顶', async () => {
    const daemon = createFakeDaemon({
      sessions: [
        {
          ...fakeSession,
          id: 'other',
          title: 'other',
          status: SessionStatus.COMPLETED,
          createdAt: 1n,
          updatedAt: 1n,
          lastUserMessageAt: BigInt(Date.now() + 100_000),
        } as Session,
      ],
    });
    activeDaemon = daemon;
    await openSession(daemon);
    expect(
      Array.from(document.querySelectorAll('.session-select[data-testid^="session-"]')).map(
        (element) => element.getAttribute('data-testid'),
      ),
    ).toEqual(['session-other', 'session-session-1']);

    const lastUserMessageAt = Date.now() + 200_000;
    await push('session.updated', {
      session: {
        id: 'session-1',
        agentId: 'fake-agent',
        title: 'session-1',
        status: SessionStatus.COMPLETED,
        createdAt: 0,
        updatedAt: lastUserMessageAt,
        lastUserMessageAt,
        },
    });

    await waitFor(() =>
      expect(
        Array.from(document.querySelectorAll('.session-select[data-testid^="session-"]')).map(
          (element) => element.getAttribute('data-testid'),
        ),
      ).toEqual(['session-session-1', 'session-other']),
    );
  });
});

describe('[desktop-chat/session-list-project-subtitle] 会话列表副行', () => {
  it('依次展示项目名、分支名与相对时间，不回退 Agent 名', async () => {
    const session = {
      ...fakeSession,
      id: 'session-project',
      projectId: 'project-1',
      gitBranch: 'feature/x',
      title: 'Project session',
      lastUserMessageAt: BigInt(Date.now()),
    } as unknown as Session;
    const daemon = createFakeDaemon({ sessions: [session], session });
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );

    const row = await screen.findByTestId('session-session-project');
    expect(row.textContent).toContain('Demo');
    expect(row.textContent).toContain('feature/x');
    expect(row.textContent).toContain('刚刚');
    expect(row.textContent).not.toContain('Fake Agent');
    expect(
      screen.getByTestId('session-branch-session-project').getAttribute('title'),
    ).toBe('feature/x');
  });
});

describe('[desktop-chat/session-list-branch-absent] 无分支不占位', () => {
  it('缺少 gitBranch 时只展示项目名与时间', async () => {
    const session = {
      ...fakeSession,
      id: 'session-no-branch',
      projectId: 'project-1',
      title: 'Project session',
      lastUserMessageAt: BigInt(Date.now()),
    } as unknown as Session;
    const daemon = createFakeDaemon({ sessions: [session], session });
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );

    const row = await screen.findByTestId('session-session-no-branch');
    expect(row.textContent).toContain('Demo');
    expect(row.textContent).toContain('刚刚');
    expect(screen.queryByTestId('session-branch-session-no-branch')).toBeNull();
    expect(row.querySelectorAll('.li-sub .sep')).toHaveLength(0);
  });
});

describe('[desktop-chat/permission] 权限与中断', () => {
  it('权限请求显示阻塞卡片并回传允许/拒绝', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('run tool');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());
    await push('turn.started', { turnId: 't2' });
    await push('permission.requested', { permissionId: 'p1', detail: 'Write file' });
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('pending'));
    expect(screen.getByTestId('permission-card').textContent).toContain('Write file');
    expect((screen.getByTestId('agent-select') as HTMLSelectElement).disabled).toBe(true);
    expect(
      within(screen.getByTestId('composer')).getByTestId('interrupt'),
    ).toBeTruthy();
    expect(screen.queryByTestId('send')).toBeNull();

    fireEvent.click(screen.getByTestId('perm-allow'));
    await waitFor(() =>
      expect(daemon.calls.respondPermission).toHaveBeenCalledWith({
        sessionId: 'session-1',
        permissionId: 'p1',
        allow: true,
      }),
    );
    await push('permission.resolved', { permissionId: 'p1' });
    await waitFor(() => expect(screen.queryByTestId('permission-card')).toBeNull());
    await push('turn.completed');
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('completed'));
  });

  it('连续权限请求时只清除本次响应的权限卡', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('run tools');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());
    await push('turn.started', { turnId: 't2' });
    await push('permission.requested', { permissionId: 'p1', detail: 'WebFetch' });
    await waitFor(() =>
      expect(screen.getByTestId('permission-card').textContent).toContain('WebFetch'),
    );

    let resolveRpc: (() => void) | undefined;
    daemon.calls.respondPermission.mockImplementationOnce(
      () =>
        new Promise<Record<string, never>>((resolve) => {
          resolveRpc = () => resolve({});
        }),
    );
    fireEvent.click(screen.getByTestId('perm-allow'));
    await waitFor(() => expect(daemon.calls.respondPermission).toHaveBeenCalledTimes(1));

    // 解禁 p1 后 agent 立即请求 p2，事件可能先于 RPC 回包到达渲染端。
    await push('permission.resolved', { permissionId: 'p1', allow: true });
    await push('permission.requested', { permissionId: 'p2', detail: 'WebSearch' });
    await act(async () => {
      resolveRpc?.();
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('pending'));
    expect(screen.getByTestId('permission-card').textContent).toContain('WebSearch');
    expect(screen.getByTestId('perm-allow')).toBeTruthy();
  });

  it('中断后显示已取消并回到空闲', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('long job');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());
    await push('turn.started', { turnId: 't3' });
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('running'));

    fireEvent.change(screen.getByTestId('chat-input'), {
      target: { value: 'draft while running' },
    });
    expect(screen.queryByTestId('send')).toBeNull();
    expect(
      within(screen.getByTestId('composer')).getByTestId('interrupt'),
    ).toBeTruthy();

    fireEvent.click(screen.getByTestId('interrupt'));
    await waitFor(() =>
      expect(daemon.calls.interruptTurn).toHaveBeenCalledWith({ sessionId: 'session-1' }),
    );
    await push('turn.canceled', { message: '已取消' });
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('completed'));
    expect(screen.queryByTestId('chat-notice')).toBeNull();
    expect(screen.getByTestId('turn-status-turn-1').textContent).toContain('已取消');
    expect((screen.getByTestId('chat-input') as HTMLTextAreaElement).value).toBe(
      'draft while running',
    );
    expect(screen.getByTestId('send')).toBeTruthy();
    expect(screen.queryByTestId('interrupt')).toBeNull();
  });

  it('[desktop-chat/composer-busy-send-guard] 运行中 Enter 不发送并保留输入', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    await push('turn.started', { turnId: 't4' });
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('running'));

    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'queued message' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(daemon.calls.startTurn).not.toHaveBeenCalled();
    expect(daemon.calls.steerTurn).not.toHaveBeenCalled();
    expect(input.value).toBe('queued message');
    expect(await screen.findByText('当前 Agent 不支持运行中发送消息')).toBeTruthy();
    expect(screen.queryByTestId('send')).toBeNull();
    expect(
      within(screen.getByTestId('composer')).getByTestId('interrupt'),
    ).toBeTruthy();

    await push('turn.canceled');
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('completed'));
    expect(screen.getByTestId('send')).toBeTruthy();
    expect(screen.queryByTestId('interrupt')).toBeNull();
  });
});

describe('[desktop-chat/model-provider-selector] 供应商优先的模型选择', () => {

  it('没有显式选择时切换供应商采用预设默认模型与强度', async () => {
    const daemon = createFakeDaemon({
      models: [
        modelAvailability('anthropic', 'default', 'Anthropic', true),
        modelAvailability('custom-1', 'kimi-k2', 'Kimi CN', false),
        modelAvailability('custom-1', 'kimi-k3', 'Kimi CN', false),
      ],
      providerDefaults: [
        {
          providerId: 'custom-1',
          modelId: 'kimi-k3',
          defaultEffort: EffortLevel.HIGH,
        },
      ],
    });
    await openSession(daemon);

    fireEvent.click(screen.getByTestId('model-tree-trigger'));
    fireEvent.click(screen.getByTestId('model-tree-provider-custom-1'));
    await waitFor(() =>
      expect(daemon.calls.setSessionModel).toHaveBeenCalledWith(
        expect.objectContaining({
          model: { providerId: 'custom-1', modelId: 'kimi-k3' },
          effort: EffortLevel.HIGH,
          rememberModel: true,
          rememberEffort: true,
        }),
      ),
    );
  });

  it('用户显式选过模型后切回供应商恢复用户选择', async () => {
    const daemon = createFakeDaemon({
      models: [
        modelAvailability('anthropic', 'default', 'Anthropic', true),
        modelAvailability('custom-1', 'kimi-k2', 'Kimi CN', false),
        modelAvailability('custom-1', 'kimi-k3', 'Kimi CN', false),
      ],
      providerDefaults: [
        {
          providerId: 'custom-1',
          modelId: 'kimi-k3',
          defaultEffort: EffortLevel.HIGH,
        },
      ],
    });
    await openSession(daemon);

    fireEvent.click(screen.getByTestId('model-tree-trigger'));
    fireEvent.click(screen.getByTestId('model-tree-provider-custom-1'));
    fireEvent.click(screen.getByTestId('model-tree-model-custom-1/kimi-k2'));
    await waitFor(() =>
      expect(daemon.calls.setSessionModel).toHaveBeenCalledWith(
        expect.objectContaining({ model: { providerId: 'custom-1', modelId: 'kimi-k2' } }),
      ),
    );

    fireEvent.click(screen.getByTestId('model-tree-provider-anthropic'));
    fireEvent.click(screen.getByTestId('model-tree-provider-custom-1'));
    await waitFor(() =>
      expect(daemon.calls.setSessionModel).toHaveBeenLastCalledWith(
        expect.objectContaining({ model: { providerId: 'custom-1', modelId: 'kimi-k2' } }),
      ),
    );
  });
  it('先选供应商，模型只显示该供应商的模型', async () => {
    const daemon = createFakeDaemon({
      models: [
        modelAvailability('anthropic', 'default', 'Anthropic', true),
        modelAvailability('anthropic', 'claude-sonnet-5', 'Anthropic', true),
        modelAvailability('custom-1', 'kimi-k2', 'Kimi CN', false),
      ],
    });
    await openSession(daemon);

    const trigger = screen.getByTestId('model-tree-trigger') as HTMLButtonElement;
    await waitFor(() => expect(trigger.textContent).toContain('Anthropic'));
    expect(trigger.textContent).toContain('default');
    fireEvent.click(trigger);

    expect(screen.getByTestId('model-tree-provider-anthropic').textContent).toContain(
      'Anthropic（官方）',
    );
    expect(screen.getByTestId('model-tree-provider-custom-1').textContent).toContain(
      'Kimi CN（已添加）',
    );
    expect(screen.getByTestId('model-tree-model-anthropic/default').getAttribute(
      'aria-selected',
    )).toBe('true');
    expect(screen.queryByTestId('model-tree-model-custom-1/kimi-k2')).toBeNull();

    fireEvent.click(screen.getByTestId('model-tree-provider-custom-1'));
    await waitFor(() =>
      expect(screen.getByTestId('model-tree-model-custom-1/kimi-k2')).toBeTruthy(),
    );
    expect(screen.queryByTestId('model-tree-model-anthropic/default')).toBeNull();
    expect(screen.getByTestId('model-tree-popover')).toBeTruthy();
    await waitFor(() =>
      expect(daemon.calls.setSessionModel).toHaveBeenCalledWith(
        expect.objectContaining({
          model: { providerId: 'custom-1', modelId: 'kimi-k2' },
        }),
      ),
    );
  });
});

describe('[desktop-chat/model-picker-cli-catalog] 官方模型目录', () => {
  it('展示 Daemon 返回的具体模型且不合成 default', async () => {
    const daemon = createFakeDaemon({
      models: [
        modelAvailability('openai', 'gpt-6.2-sol', 'OpenAI', true),
        modelAvailability('openai', 'gpt-6.2-astra', 'OpenAI', true),
      ],
    });
    await openSession(daemon);

    const trigger = screen.getByTestId('model-tree-trigger') as HTMLButtonElement;
    await waitFor(() => expect(trigger.textContent).toContain('OpenAI'));
    fireEvent.click(trigger);

    expect(screen.getByTestId('model-tree-provider-openai').textContent).toContain(
      'OpenAI（官方）',
    );
    expect(screen.getByTestId('model-tree-model-openai/gpt-6.2-sol')).toBeTruthy();
    expect(screen.getByTestId('model-tree-model-openai/gpt-6.2-astra')).toBeTruthy();
    expect(screen.queryByTestId('model-tree-model-openai/default')).toBeNull();
  });
});

describe('[desktop-chat/model-provider-agent-change] Agent 切换后的模型回退', () => {
  it('当前模型不在新 Agent 范围时回退并同步会话模型', async () => {
    const codexAgent = {
      ...fakeAgent,
      id: 'codex-agent',
      name: 'Codex',
    } as unknown as AgentInfo;
    const daemon = createFakeDaemon({
      agents: [fakeAgent, codexAgent],
      modelsByAgent: {
        'fake-agent': [modelAvailability('fake', 'one', 'Fake', true)],
        'codex-agent': [modelAvailability('openai', 'default', 'OpenAI', true)],
      },
    });
    await openSession(daemon);

    const trigger = screen.getByTestId('model-tree-trigger') as HTMLButtonElement;
    await waitFor(() => expect(trigger.textContent).toContain('Fake'));
    fireEvent.change(screen.getByTestId('agent-select'), { target: { value: 'codex-agent' } });

    await waitFor(() => expect(trigger.textContent).toContain('OpenAI'));
    await waitFor(() => expect(trigger.textContent).toContain('default'));
    await waitFor(() =>
      expect(daemon.calls.setSessionAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'codex-agent',
          model: { providerId: 'openai', modelId: 'default' },
        }),
      ),
    );
    expect(daemon.calls.setSessionModel).not.toHaveBeenCalled();
    expect(await screen.findByTestId('model-switch')).toBeTruthy();
    expect(screen.getByTestId('model-switch').textContent ?? '').toContain(
      '模型已调整为 default',
    );
    expect(screen.queryByTestId('chat-notice')).toBeNull();
    fireEvent.click(trigger);
    expect(screen.getByTestId('model-tree-provider-openai').textContent).toContain(
      'OpenAI（官方）',
    );
    expect(screen.queryByTestId('model-tree-provider-fake')).toBeNull();
  });
});

describe('[desktop-chat/agent-switch-model-atomic] 切换 Agent 与回退模型原子提交', () => {
  it('只提交一次携带回退模型的切换请求且不并发切换模型', async () => {
    const codexAgent = {
      ...fakeAgent,
      id: 'codex-agent',
      name: 'Codex',
    } as unknown as AgentInfo;
    const daemon = createFakeDaemon({
      agents: [fakeAgent, codexAgent],
      session: {
        ...fakeSession,
        desiredModel: { providerId: 'fake', modelId: 'one' },
      } as unknown as Session,
      modelsByAgent: {
        'fake-agent': [modelAvailability('fake', 'one', 'Fake', true)],
        'codex-agent': [modelAvailability('openai', 'default', 'OpenAI', true)],
      },
    });
    await openSession(daemon);

    fireEvent.change(screen.getByTestId('agent-select'), { target: { value: 'codex-agent' } });

    await waitFor(() =>
      expect(daemon.calls.setSessionAgent).toHaveBeenCalledWith({
        sessionId: 'session-1',
        agentId: 'codex-agent',
        model: { providerId: 'openai', modelId: 'default' },
        effort: 2,
      }),
    );
    expect(daemon.calls.setSessionAgent).toHaveBeenCalledTimes(1);
    expect(daemon.calls.setSessionModel).not.toHaveBeenCalled();
    expect(await screen.findByTestId('model-switch')).toBeTruthy();
    expect(screen.getByTestId('model-switch').textContent ?? '').toContain(
      '模型已调整为 default',
    );
    expect(screen.queryByTestId('chat-notice')).toBeNull();
  });

  it('回复完成后模型调整分割线仍保留', async () => {
    const codexAgent = {
      ...fakeAgent,
      id: 'codex-agent',
      name: 'Codex',
    } as unknown as AgentInfo;
    const daemon = createFakeDaemon({
      agents: [fakeAgent, codexAgent],
      session: {
        ...fakeSession,
        desiredModel: { providerId: 'fake', modelId: 'one' },
      } as unknown as Session,
      modelsByAgent: {
        'fake-agent': [modelAvailability('fake', 'one', 'Fake', true)],
        'codex-agent': [modelAvailability('openai', 'default', 'OpenAI', true)],
      },
    });
    activeDaemon = daemon;
    await openSession(daemon);

    fireEvent.change(screen.getByTestId('agent-select'), { target: { value: 'codex-agent' } });
    expect(await screen.findByTestId('model-switch')).toBeTruthy();

    await push('turn.completed', { turnId: 'turn-1' });
    expect(screen.getByTestId('model-switch').textContent ?? '').toContain(
      '模型已调整为 default',
    );
    expect(screen.queryByTestId('chat-notice')).toBeNull();
  });
});

describe('[desktop-chat/agent-switch-model-atomic-none] 目标 Agent 无可用模型', () => {
  it('不提交切换并提示原因', async () => {
    const codexAgent = {
      ...fakeAgent,
      id: 'codex-agent',
      name: 'Codex',
    } as unknown as AgentInfo;
    const daemon = createFakeDaemon({
      agents: [fakeAgent, codexAgent],
      session: {
        ...fakeSession,
        desiredModel: { providerId: 'fake', modelId: 'one' },
      } as unknown as Session,
      modelsByAgent: {
        'fake-agent': [modelAvailability('fake', 'one', 'Fake', true)],
        'codex-agent': [],
      },
    });
    await openSession(daemon);

    fireEvent.change(screen.getByTestId('agent-select'), { target: { value: 'codex-agent' } });

    await waitFor(() =>
      expect(screen.getByTestId('toast-error').textContent).toContain(
        '目标 Agent 没有可用模型',
      ),
    );
    expect(daemon.calls.setSessionAgent).not.toHaveBeenCalled();
    expect((screen.getByTestId('agent-select') as HTMLSelectElement).value).toBe(
      'fake-agent',
    );
  });
});

describe('[desktop-chat/agent-switch-model-atomic-error] 切换失败保持原选择', () => {
  it('切换被拒绝时不改变会话并提示原因', async () => {
    const codexAgent = {
      ...fakeAgent,
      id: 'codex-agent',
      name: 'Codex',
    } as unknown as AgentInfo;
    const daemon = createFakeDaemon({
      agents: [fakeAgent, codexAgent],
      session: {
        ...fakeSession,
        desiredModel: { providerId: 'fake', modelId: 'one' },
      } as unknown as Session,
      modelsByAgent: {
        'fake-agent': [modelAvailability('fake', 'one', 'Fake', true)],
        'codex-agent': [modelAvailability('openai', 'default', 'OpenAI', true)],
      },
    });
    daemon.calls.setSessionAgent.mockRejectedValueOnce(new Error('switch failed'));
    await openSession(daemon);

    fireEvent.change(screen.getByTestId('agent-select'), { target: { value: 'codex-agent' } });

    await waitFor(() =>
      expect(screen.getByTestId('toast-error').textContent).toBe('操作失败，请重试'),
    );
    fireEvent.click(screen.getByTestId('toast-error-details'));
    expect(screen.getByTestId('toast-error-detail').textContent).toContain('switch failed');
    expect((screen.getByTestId('agent-select') as HTMLSelectElement).value).toBe(
      'fake-agent',
    );
    const trigger = screen.getByTestId('model-tree-trigger') as HTMLButtonElement;
    expect(trigger.textContent).toContain('Fake');
  });
});

describe('[desktop-chat/model-provider-empty] 无模型空态', () => {
  it('没有可选模型时选择器仍可打开，思考强度仍可用', async () => {
    const daemon = createFakeDaemon({ models: [] });
    await openSession(daemon);

    const trigger = screen.getByTestId('model-tree-trigger') as HTMLButtonElement;
    await waitFor(() => expect(trigger.disabled).toBe(false));
    expect(trigger.textContent).toContain('无可选供应商');
    expect(trigger.textContent).toContain('无可选模型');

    fireEvent.click(trigger);
    expect(screen.getByTestId('model-tree-providers-empty').textContent).toContain(
      '无可选供应商',
    );
    expect(screen.getByTestId('model-tree-models-empty').textContent).toContain('无可选模型');
    expect((screen.getByTestId('model-tree-effort-medium') as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('供应商只有不可用模型时不自动选中', async () => {
    const daemon = createFakeDaemon({
      models: [modelAvailability('fake', 'one', 'Fake', true, 3)],
    });
    await openSession(daemon);

    const trigger = screen.getByTestId('model-tree-trigger') as HTMLButtonElement;
    await waitFor(() => expect(trigger.textContent).toContain('Fake'));
    fireEvent.click(trigger);

    const option = screen.getByTestId('model-tree-model-fake/one');
    expect(option.textContent).toContain('one（不可用）');
    expect((option as HTMLButtonElement).disabled).toBe(true);
    expect(daemon.calls.setSessionModel).not.toHaveBeenCalled();
  });
});

describe('[desktop-chat/session-toolbar-sync] 打开会话同步工具栏', () => {
  it('从会话恢复 agent/供应商/模型/思考强度，改 effort 不覆盖模型', async () => {
    const codexAgent = {
      ...fakeAgent,
      id: 'codex-agent',
      name: 'Codex',
    } as unknown as AgentInfo;
    const session = {
      ...fakeSession,
      agentId: 'codex-agent',
      desiredModel: { providerId: 'openai', modelId: 'default' },
      desiredEffort: 3,
    } as unknown as Session;
    const daemon = createFakeDaemon({
      agents: [fakeAgent, codexAgent],
      modelsByAgent: {
        'fake-agent': [modelAvailability('fake', 'one', 'Fake', true)],
        'codex-agent': [modelAvailability('openai', 'default', 'OpenAI', true)],
      },
      session,
    });
    await openSession(daemon);

    const agentSelect = screen.getByTestId('agent-select') as HTMLSelectElement;
    const trigger = screen.getByTestId('model-tree-trigger') as HTMLButtonElement;

    await waitFor(() => expect(agentSelect.value).toBe('codex-agent'));
    await waitFor(() => expect(trigger.textContent).toContain('OpenAI'));
    await waitFor(() => expect(trigger.textContent).toContain('default'));
    expect(trigger.textContent).toContain('high');
    expect(daemon.calls.setSessionModel).not.toHaveBeenCalled();

    fireEvent.click(trigger);
    expect(screen.getByTestId('model-tree-effort-high').getAttribute('aria-selected')).toBe(
      'true',
    );
    fireEvent.click(screen.getByTestId('model-tree-effort-low'));
    await waitFor(() =>
      expect(daemon.calls.setSessionModel).toHaveBeenCalledWith({
        sessionId: 'session-1',
        model: { providerId: 'openai', modelId: 'default' },
        effort: 1,
        clientRequestId: expect.any(String),
        rememberEffort: true,
      }),
    );
    expect(screen.queryByTestId('model-tree-popover')).toBeNull();
  });

  it('运行中切换思考强度不显示切换提示', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    await push('session.status.changed', { status: 'running' });
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('running'));

    fireEvent.click(screen.getByTestId('model-tree-trigger'));
    fireEvent.click(screen.getByTestId('model-tree-effort-high'));

    await waitFor(() =>
      expect(daemon.calls.setSessionModel).toHaveBeenCalledWith(
        expect.objectContaining({ effort: 3 }),
      ),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText('已应用到当前轮')).toBeNull();
    expect(screen.queryByTestId('chat-notice')).toBeNull();
  });

  it('切换模型时按能力就近钳制思考强度', async () => {
    const limited = {
      ...modelAvailability('fake', 'two', 'Fake', true),
      effectiveEffortLevels: [2, 3],
    } as ModelAvailability;
    const daemon = createFakeDaemon({
      models: [modelAvailability('fake', 'one', 'Fake', true), limited],
      session: {
        ...fakeSession,
        desiredModel: { providerId: 'fake', modelId: 'one' },
        desiredEffort: 1,
      } as unknown as Session,
    });
    await openSession(daemon);

    const trigger = screen.getByTestId('model-tree-trigger') as HTMLButtonElement;
    await waitFor(() => expect(trigger.textContent).toContain('low'));
    fireEvent.click(trigger);
    fireEvent.click(screen.getByTestId('model-tree-model-fake/two'));

    await waitFor(() =>
      expect(daemon.calls.setSessionModel).toHaveBeenCalledWith(
        expect.objectContaining({
          model: { providerId: 'fake', modelId: 'two' },
          effort: 2,
        }),
      ),
    );
  });

  it('[desktop-chat/session-list-agent-mark-switch] 切换 Agent 后会话列表标记同步为新 Agent', async () => {
    const codexAgent = {
      ...fakeAgent,
      id: 'codex',
      name: 'Codex',
    } as unknown as AgentInfo;
    const daemon = createFakeDaemon({
      agents: [fakeAgent, codexAgent],
      modelsByAgent: {
        'fake-agent': [modelAvailability('fake', 'one', 'Fake', true)],
        codex: [modelAvailability('openai', 'default', 'OpenAI', true)],
      },
    });
    await openSession(daemon);
    const agentSelect = screen.getByTestId('agent-select') as HTMLSelectElement;
    expect(agentSelect.value).toBe('fake-agent');
    expect(
      document
        .querySelector('[data-testid="session-session-1"] .agent-mark')
        ?.getAttribute('data-brand'),
    ).toBeNull();

    fireEvent.change(agentSelect, {
      target: { value: 'codex' },
    });
    await waitFor(() =>
      expect(daemon.calls.setSessionAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'session-1',
          agentId: 'codex',
        }),
      ),
    );
    await waitFor(() => expect(agentSelect.value).toBe('codex'));
    await waitFor(() => {
      const mark = document.querySelector(
        '[data-testid="session-session-1"] .agent-mark',
      ) as HTMLElement | null;
      expect(mark?.getAttribute('data-brand')).toBe('codex');
      expect(mark?.style.getPropertyValue('--agent')).toBe('#7C5CFF');
      expect(mark?.classList.contains('is-fallback')).toBe(false);
    });
  });
});

describe('[desktop-chat/session-title] 会话标题', () => {
  it('列表与头部显示 Session.title', async () => {
    const session = { ...fakeSession, title: 'Fix the bug' } as unknown as Session;
    const daemon = createFakeDaemon({ session });
    await openSession(daemon);

    expect(screen.getAllByText('Fix the bug').length).toBeGreaterThan(0);
    expect(document.querySelector('h2')?.textContent).toContain('Fix the bug');
  });
});

describe('[desktop-chat/transcript-render] 工具与 thinking', () => {
  it('渲染工具结果、thinking 签名/密文与切换分隔', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('hi');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());

    await push('turn.item.completed', {
      turnId: 't1',
      item: {
        type: 'toolCall',
        id: 'tool-1',
        name: 'Read',
        kind: 'other',
        provider: 'fake',
        status: 'completed',
        input: { path: 'a' },
        result: 'file body',
        raw: { type: 'toolCall' },
      },
    });
    await push('turn.item.completed', {
      turnId: 't1',
      item: {
        type: 'reasoning',
        id: 'think-1',
        provider: 'fake',
        status: 'completed',
        summary: ['summary'],
        content: ['content'],
        signature: 'sig-1',
        encrypted: 'enc-1',
      },
    });

    await waitFor(() =>
      expect(screen.getByTestId('tool-group-group-tool-1')).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId('tool-group-group-tool-1'));
    await waitFor(() => expect(screen.getByTestId('tool-tool-1')).toBeTruthy());
    expect(screen.getByTestId('tool-preview-tool-1').textContent).toContain('已读取 1 行');
    expect(document.querySelector('.msg.is-user')?.textContent).toContain('hi');
    fireEvent.click(screen.getByTestId('tool-tool-1'));
    expect(screen.getByTestId('tool-input').textContent).toContain('path');
    expect(screen.getByTestId('tool-output').textContent).toContain('file body');

    expect(screen.queryByTestId('thinking-signature')).toBeNull();
    fireEvent.click(screen.getByTestId('thinking-think-1'));
    expect(screen.getByTestId('thinking-signature').textContent).toContain('sig-1');
    expect(screen.getByTestId('thinking-encrypted').textContent).toContain('enc-1');

    await push('session.agent.changed', { agentId: 'codex', previousAgentId: 'fake-agent' });
    await waitFor(() => expect(screen.getByTestId('agent-switch')).toBeTruthy());
  });
});

describe('[desktop-chat/tool-result-preview] 工具结果预览', () => {
  it('默认显示 3 行并提示剩余行数，展开后完整显示', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('run');

    await push('turn.item.completed', {
      turnId: 't1',
      item: {
        type: 'toolCall',
        id: 'preview-1',
        name: 'Bash',
        kind: 'command',
        provider: 'fake',
        status: 'completed',
        input: { command: 'printf lines' },
        result: 'line 1\nline 2\nline 3\nline 4\nline 5',
      },
    });

    await waitFor(() => expect(screen.getByTestId('tool-preview-preview-1')).toBeTruthy());
    const preview = screen.getByTestId('tool-preview-preview-1');
    expect(preview.textContent).toContain('line 1');
    expect(preview.textContent).toContain('line 2');
    expect(preview.textContent).toContain('line 3');
    expect(preview.textContent).not.toContain('line 4');
    expect(preview.textContent).not.toContain('line 5');
    const more = screen.getByTestId('tool-more-preview-1');
    expect(more.textContent).toContain('+2');
    fireEvent.click(more);
    expect(screen.getByTestId('tool-output').textContent).toContain('line 5');
    expect(screen.getByTestId('tool-input').textContent).toContain('printf lines');
  });
});

describe('会话页全局展开入口已移除', () => {
  it('不再渲染 transcript-expand-all', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    expect(screen.queryByTestId('transcript-expand-all')).toBeNull();
  });
});

describe('[desktop-chat/todo-progress] TodoWrite 内联清单', () => {
  it('默认显示进度，展开显示清单并渐进展示全部', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('plan');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());

    const todos = Array.from({ length: 7 }, (_, index) => ({
      content: `任务 ${index + 1}`,
      status: index < 3 ? 'completed' : index === 3 ? 'in_progress' : 'pending',
    }));
    await pushTool({ id: 'todo-1', name: 'TodoWrite', kind: 'other', input: { todos } });

    await waitFor(() => expect(screen.getByTestId('todo-todo-1')).toBeTruthy());
    expect(screen.getByTestId('todo-todo-1').textContent).toContain('3/7 完成');
    expect(screen.queryByTestId('todo-item-todo-1-0')).toBeNull();

    fireEvent.click(screen.getByTestId('todo-todo-1'));
    expect(screen.getByTestId('todo-item-todo-1-0').textContent).toContain('任务 1');
    expect(screen.getByTestId('todo-item-todo-1-4').textContent).toContain('任务 5');
    expect(screen.queryByTestId('todo-item-todo-1-5')).toBeNull();

    fireEvent.click(screen.getByTestId('todo-show-all-todo-1'));
    expect(screen.getByTestId('todo-item-todo-1-6').textContent).toContain('任务 7');

    await pushTool({
      id: 'todo-2',
      name: 'TodoWrite',
      kind: 'other',
      input: { todos: [{ content: '后续任务', status: 'pending' }] },
    });
    await waitFor(() => expect(screen.getByTestId('todo-todo-2')).toBeTruthy());
    expect(screen.getByTestId('todo-todo-1')).toBeTruthy();
  });
});

describe('[desktop-chat/subagent-detail] Task 子代理摘要', () => {
  it('展开显示 prompt、过程与结果，不重复通用输出', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('delegate');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());

    await pushTool({
      id: 'task-1',
      name: 'Task',
      kind: 'other',
      input: { description: 'Explore', prompt: 'Find the code' },
      result: { content: 'report', structured: { totalToolUseCount: 2, totalTokens: 100 } },
      subagentItems: [{ type: 'agentMessage', id: 'sub-1', text: 'working' }],
    });

    await waitFor(() => expect(screen.getByTestId('tool-task-1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('tool-task-1'));
    expect(screen.getByTestId('tool-subagent-prompt-task-1').textContent).toContain('Find the code');
    expect(screen.getByTestId('tool-subagent-activity-task-1').textContent).toContain('working');
    expect(screen.getByTestId('tool-subagent-result-task-1').textContent).toContain('report');
    expect(screen.queryByTestId('tool-output')).toBeNull();
  });
});

describe('[desktop-chat/tool-group-read-search] 读/搜索摘要', () => {
  it('单个与连续 Read 都折叠为摘要，展开后显示成员', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('read');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());

    await pushTool({ id: 'read-1', name: 'Read', input: { file_path: 'a.ts' }, result: 'a' });
    const group = await screen.findByTestId('tool-group-group-read-1');
    expect(group.getAttribute('aria-expanded')).toBe('false');
    expect(group.textContent).toContain('已读取 1 个文件');
    expect(group.querySelector('.transcript-caret')?.textContent).toBe('▸');
    expect(group.textContent).not.toContain('ctrl+o');
    expect(screen.queryByTestId('tool-read-1')).toBeNull();

    await pushTool({ id: 'read-2', name: 'Read', input: { file_path: 'b.ts' }, result: 'b' });
    await waitFor(() =>
      expect(screen.getByTestId('tool-group-group-read-1').textContent).toContain(
        '已读取 2 个文件',
      ),
    );
    expect(screen.queryByTestId('tool-read-1')).toBeNull();

    fireEvent.click(screen.getByTestId('tool-group-group-read-1'));
    expect(screen.getByTestId('tool-read-1')).toBeTruthy();
    expect(screen.getByTestId('tool-read-2')).toBeTruthy();
    expect(
      screen
        .getByTestId('tool-group-group-read-1')
        .querySelector('.transcript-caret')?.textContent,
    ).toBe('▾');
  });
});

describe('[desktop-chat/process-group-merge] 过程组合并', () => {
  it('合并工具、thinking 与 raw，摘要显示分类计数，展开可见成员', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon, desktopSettings({ showToolCallBlocks: false }));
    sendMessage('run');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());

    await pushTool({
      id: 'cmd-1',
      name: 'exec_command',
      kind: 'command',
      input: { command: 'ls' },
      result: 'a',
    });
    await push('turn.item.completed', {
      turnId: 't1',
      item: {
        type: 'reasoning',
        id: 'think-1',
        provider: 'fake',
        status: 'completed',
        summary: ['summary'],
        content: ['content'],
      },
    });
    await pushTool({
      id: 'search-1',
      name: 'web_search',
      kind: 'webSearch',
      input: { query: 'agentgo' },
      result: 'r',
    });
    await push('turn.item.completed', {
      turnId: 't1',
      item: {
        type: 'raw',
        id: 'raw-1',
        provider: 'fake',
        status: 'completed',
        item: { type: 'agentgo_raw' },
      },
    });

    const group = await screen.findByTestId('process-group-process-cmd-1');
    expect(screen.queryByTestId('tool-cmd-1')).toBeNull();
    expect(group.textContent).toContain('过程 · 4 项');
    expect(group.textContent).toContain('命令 1');
    expect(group.textContent).toContain('搜索 1');
    expect(group.textContent).toContain('思考 1');
    expect(group.textContent).toContain('其他 1');

    fireEvent.click(group);
    expect(screen.getByTestId('tool-cmd-1')).toBeTruthy();
    expect(screen.getByTestId('thinking-think-1')).toBeTruthy();
    expect(screen.getByTestId('tool-search-1')).toBeTruthy();
    expect(screen.getByTestId('raw-raw-1')).toBeTruthy();
  });
});

describe('[desktop-chat/process-group-summary] 过程组摘要', () => {
  it('运行中原地显示活动标题与命令预览，完成后原地显示计数与失败且不显示预览行', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon, desktopSettings({ showToolCallBlocks: false }));
    sendMessage('run');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());

    await pushTool({
      id: 'cmd-fail',
      name: 'exec_command',
      kind: 'command',
      status: 'failed',
      isError: true,
      input: { command: 'false', description: 'Run failing script' },
      result: { content: 'err' },
    });
    await push('turn.item.started', {
      turnId: 't1',
      item: {
        type: 'toolCall',
        id: 'cmd-run',
        name: 'exec_command',
        kind: 'command',
        provider: 'fake',
        status: 'inProgress',
        input: { command: 'npm test', description: 'Run tests' },
      },
    });
    await push('turn.item.completed', {
      turnId: 't1',
      item: {
        type: 'reasoning',
        id: 'think-1',
        provider: 'fake',
        status: 'completed',
        summary: [],
        content: ['working'],
      },
    });

    const group = await screen.findByTestId('process-group-process-cmd-fail');
    expect(group.textContent).toContain('Run tests');
    expect(group.textContent).toContain('1 失败');
    expect(group.getAttribute('aria-expanded')).toBe('false');
    expectRunningMarkerBeforeTitle(group);
    expect(screen.queryByTestId('process-group-items-process-cmd-fail')).toBeNull();
    expect(screen.queryByTestId('tool-cmd-run')).toBeNull();
    const runningPreview = screen.getByTestId('process-group-preview-process-cmd-fail');
    expect(runningPreview.textContent).toContain('└ $');
    expect(runningPreview.textContent).toContain('npm test');

    await pushTool({
      id: 'cmd-run',
      name: 'exec_command',
      kind: 'command',
      input: { command: 'npm test', description: 'Run tests' },
      result: { content: 'all green' },
    });
    await waitFor(() =>
      expect(screen.getByTestId('process-group-process-cmd-fail').textContent).toContain(
        '过程 · 3 项',
      ),
    );
    const settled = screen.getByTestId('process-group-process-cmd-fail');
    expect(settled).toBe(group);
    expect(settled.textContent).toContain('1 失败');
    expect(settled.textContent).not.toContain('Run tests');
    expect(
      settled.closest('.transcript-group')?.querySelector('.transcript-group-running'),
    ).toBeNull();
    expect(settled.querySelector('.transcript-group-leading')).toBeTruthy();
    expect(settled.querySelector('.transcript-tool-stats .transcript-caret')).toBeTruthy();
    expect(screen.queryByTestId('process-group-preview-process-cmd-fail')).toBeNull();
    expect(screen.queryByTestId('process-group-items-process-cmd-fail')).toBeNull();
    expect(screen.queryByTestId('tool-cmd-run')).toBeNull();
  });

  it('取消结束的过程组折叠态不显示预览行，展开后显示成员', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon, desktopSettings({ showToolCallBlocks: false }));
    sendMessage('run');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());

    await pushTool({
      id: 'cmd-canceled',
      name: 'exec_command',
      kind: 'command',
      status: 'canceled',
      input: { command: 'sleep 99', description: 'Sleep' },
    });

    const group = await screen.findByTestId('process-group-process-cmd-canceled');
    expect(group.textContent).toContain('过程 · 1 项');
    expect(screen.queryByTestId('process-group-preview-process-cmd-canceled')).toBeNull();

    fireEvent.click(group);
    await waitFor(() =>
      expect(screen.getByTestId('process-group-items-process-cmd-canceled')).toBeTruthy(),
    );
    expect(screen.getByTestId('tool-cmd-canceled')).toBeTruthy();
  });
});

describe('[desktop-chat/process-group-expand] 过程组展开', () => {
  it('点击过程组展开与折叠成员，展开成员保留运行中活动块', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon, desktopSettings({ showToolCallBlocks: false }));
    sendMessage('run');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());

    await pushTool({
      id: 'cmd-1',
      name: 'exec_command',
      kind: 'command',
      input: { command: 'echo a' },
      result: 'a',
    });
    await push('turn.item.started', {
      turnId: 't1',
      item: {
        type: 'toolCall',
        id: 'cmd-2',
        name: 'exec_command',
        kind: 'command',
        provider: 'fake',
        status: 'inProgress',
        input: { command: 'npm test', description: 'Run tests' },
      },
    });
    await push('turn.item.completed', {
      turnId: 't1',
      item: {
        type: 'reasoning',
        id: 'think-1',
        provider: 'fake',
        status: 'completed',
        summary: [],
        content: ['working'],
      },
    });

    const group = await screen.findByTestId('process-group-process-cmd-1');
    expect(screen.queryByTestId('tool-cmd-1')).toBeNull();
    expect(screen.getByTestId('process-group-preview-process-cmd-1').textContent).toContain(
      'npm test',
    );

    fireEvent.click(group);
    await waitFor(() => expect(screen.getByTestId('tool-cmd-1')).toBeTruthy());
    expect(screen.getByTestId('thinking-think-1')).toBeTruthy();
    const activity = screen.getByTestId('tool-cmd-2');
    expect(activity.textContent).toContain('Run tests');
    expect(screen.getByTestId('tool-command-cmd-2').textContent).toContain('npm test');
    expect(screen.queryByTestId('process-group-preview-process-cmd-1')).toBeNull();

    fireEvent.click(group);
    await waitFor(() => expect(screen.queryByTestId('tool-cmd-1')).toBeNull());
    expect(screen.getByTestId('process-group-preview-process-cmd-1')).toBeTruthy();
    expect(group.textContent).toContain('Run tests');

    fireEvent.keyDown(window, { key: 'o', ctrlKey: true });
    expect(screen.queryByTestId('tool-cmd-1')).toBeNull();
  });
});

describe('[desktop-chat/tool-summary-in-place] 摘要行原地更新', () => {
  it('读/搜索摘要运行中显示活动标题，完成后同一摘要行显示计数且不显示预览行', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('read then run');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());

    await pushTool({
      id: 'read-1',
      name: 'Read',
      input: { file_path: 'a.ts' },
      result: { content: 'l1\nl2', structured: { filePath: 'a.ts' } },
    });
    const group = await screen.findByTestId('tool-group-group-read-1');
    expect(group.textContent).toContain('已读取 1 个文件');
    expect(group.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('tool-read-1')).toBeNull();
    expect(screen.queryByTestId('tool-group-items-group-read-1')).toBeNull();
    expect(screen.queryByTestId('tool-group-preview-group-read-1')).toBeNull();

    await push('turn.item.started', {
      turnId: 't1',
      item: {
        type: 'toolCall',
        id: 'read-2',
        name: 'Read',
        kind: 'other',
        provider: 'fake',
        status: 'inProgress',
        input: { file_path: 'b.ts' },
      },
    });
    await waitFor(() =>
      expect(screen.getByTestId('tool-group-group-read-1').textContent).toContain(
        '正在读取 b.ts',
      ),
    );
    const running = screen.getByTestId('tool-group-group-read-1');
    expect(running).toBe(group);
    expectRunningMarkerBeforeTitle(running);
    const runningPreview = screen.getByTestId('tool-group-preview-group-read-1');
    expect(runningPreview.textContent).toContain('⎿');
    expect(runningPreview.textContent).toContain('已读取 2 行');
    expect(screen.queryByTestId('tool-group-items-group-read-1')).toBeNull();
    expect(screen.queryByTestId('tool-read-2')).toBeNull();

    await pushTool({
      id: 'read-2',
      name: 'Read',
      input: { file_path: 'b.ts' },
      result: { content: 'b1\nb2\nb3', structured: { filePath: 'b.ts' } },
    });
    await waitFor(() =>
      expect(screen.getByTestId('tool-group-group-read-1').textContent).toContain(
        '已读取 2 个文件',
      ),
    );
    const settled = screen.getByTestId('tool-group-group-read-1');
    expect(settled).toBe(group);
    expect(
      settled.closest('.transcript-group')?.querySelector('.transcript-group-running'),
    ).toBeNull();
    expect(settled.querySelector('.transcript-group-leading')).toBeTruthy();
    expect(settled.querySelector('.transcript-tool-stats .transcript-caret')).toBeTruthy();
    expect(screen.queryByTestId('tool-group-preview-group-read-1')).toBeNull();
    expect(screen.queryByTestId('tool-group-items-group-read-1')).toBeNull();
    expect(screen.queryByTestId('tool-read-2')).toBeNull();

    fireEvent.click(settled);
    await waitFor(() => expect(screen.getByTestId('tool-read-1')).toBeTruthy());
    expect(screen.getByTestId('tool-read-2')).toBeTruthy();
    expect(screen.queryByTestId('tool-group-preview-group-read-1')).toBeNull();
  });

  it('[desktop-chat/tool-activity-block] 摘要在场时后续运行中命令作为独立活动块展示', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('read then run');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());

    await pushTool({
      id: 'read-1',
      name: 'Read',
      input: { file_path: 'a.ts' },
      result: { content: 'l1', structured: { filePath: 'a.ts' } },
    });
    await push('turn.item.started', {
      turnId: 't1',
      item: {
        type: 'toolCall',
        id: 'tool-bash',
        name: 'Bash',
        kind: 'command',
        provider: 'fake',
        status: 'inProgress',
        input: { command: 'npm test', description: 'Run tests' },
      },
    });

    const group = await screen.findByTestId('tool-group-group-read-1');
    expect(group.textContent).not.toContain('Run tests');
    expect(screen.queryByTestId('tool-group-items-group-read-1')).toBeNull();
    const activity = await screen.findByTestId('tool-tool-bash');
    expect(activity.textContent).toContain('Run tests');
    expect(activity.textContent).not.toContain('Bash');
    expect(activity.closest('.transcript-group')).toBeNull();
    expect(screen.getByTestId('tool-command-tool-bash').textContent).toContain('npm test');
  });
});

describe('[desktop-management/settings-tool-blocks-live] 显示工具调用块设置即时生效', () => {
  it('切换开关后当前会话立即重新分组', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon, desktopSettings({ showToolCallBlocks: false }));
    sendMessage('run');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());

    await pushTool({ id: 'cmd-1', name: 'exec_command', kind: 'command', result: 'a' });
    await push('turn.item.completed', {
      turnId: 't1',
      item: {
        type: 'reasoning',
        id: 'think-1',
        provider: 'fake',
        status: 'completed',
        summary: [],
        content: ['working'],
      },
    });
    expect(await screen.findByTestId('process-group-process-cmd-1')).toBeTruthy();
    expect(screen.queryByTestId('tool-cmd-1')).toBeNull();

    fireEvent.click(screen.getByTestId('nav-settings'));
    const toggle = (await screen.findByTestId(
      'show-tool-call-blocks-toggle',
    )) as HTMLInputElement;
    fireEvent.click(toggle);
    fireEvent.click(screen.getByTestId('nav-sessions'));

    await waitFor(() => expect(screen.getByTestId('tool-cmd-1')).toBeTruthy());
    expect(screen.queryByTestId('process-group-process-cmd-1')).toBeNull();
  });
});

describe('[desktop-chat/context-usage-ring] 上下文窗口进度', () => {
  it('显示环、悬停详情与阈值', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    expect(screen.queryByTestId('context-usage-ring')).toBeNull();

    await push('turn.usage', {
      turnId: 't1',
      contextUsage: { usedTokens: 50, windowTokens: 200 },
    });
    const ring = await screen.findByTestId('context-usage-ring');
    expect(ring).toBeTruthy();
    expect(screen.getByTestId('context-usage').className).toContain('is-normal');

    fireEvent.mouseEnter(screen.getByTestId('context-usage'));
    const details = screen.getByTestId('context-usage-details');
    expect(details.textContent).toContain('已用 50 / 200 tokens');
    expect(details.textContent).toContain('25%');
    expect(details.textContent).toContain('默认模型');

    await push('turn.usage', {
      turnId: 't1',
      contextUsage: { usedTokens: 120, windowTokens: 200 },
    });
    await waitFor(() =>
      expect(screen.getByTestId('context-usage').className).toContain('is-warning'),
    );

    await push('turn.usage', {
      turnId: 't1',
      contextUsage: { usedTokens: 170, windowTokens: 200 },
    });
    await waitFor(() =>
      expect(screen.getByTestId('context-usage').className).toContain('is-danger'),
    );
    expect(screen.getByTestId('context-usage-details').textContent).toContain('/compact');

    await push('turn.usage', {
      turnId: 't1',
      contextUsage: { usedTokens: 250, windowTokens: 200 },
    });
    await waitFor(() =>
      expect(screen.getByTestId('context-usage-details').textContent).toContain('已超窗口'),
    );
  });
});

describe('[desktop-chat/context-usage-unavailable] 无数据隐藏', () => {
  it('没有 contextUsage 时不显示环', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    expect(screen.queryByTestId('context-usage')).toBeNull();
  });
});

describe('[desktop-chat/user-prompt-truncation] 用户长消息截断', () => {
  it('超过 10000 字符显示首尾与隐藏标记', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);

    const text = `${'a'.repeat(2_600)}${'b'.repeat(6_000)}${'c'.repeat(2_600)}`;
    sendMessage(text);

    await waitFor(() => expect(screen.getByTestId('user-prompt-hidden')).toBeTruthy());
    expect(screen.getByTestId('user-prompt-hidden').textContent).toContain('1 行');
    expect(screen.getByTestId('user-prompt-hidden').textContent).toContain('6.1 KB');
    expect(screen.queryByTestId('transcript-expand-all')).toBeNull();
  });
});

describe('[desktop-chat/permission-detail-crop] 权限详情裁剪', () => {
  it('默认 8 行并可展开完整详情', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);

    const detail = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join('\n');
    await push('permission.requested', { permissionId: 'p1', detail });

    await waitFor(() => expect(screen.getByTestId('permission-card')).toBeTruthy());
    expect(screen.queryByText('line 12')).toBeNull();
    const toggle = screen.getByTestId('permission-detail-toggle');
    expect(toggle.textContent).toContain('+4');
    fireEvent.click(toggle);
    expect(screen.getByText('line 12')).toBeTruthy();
    expect(screen.getByTestId('perm-allow')).toBeTruthy();
    expect(screen.getByTestId('perm-deny')).toBeTruthy();
  });
});

describe('[desktop-chat/tool-diff] 真实 diff', () => {
  it('显示增删计数与 diff 行，无 diff 数据时不伪造', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('edit');

    await push('turn.item.completed', {
      turnId: 't1',
      item: {
        type: 'toolCall',
        id: 'edit-1',
        name: 'Edit',
        kind: 'fileChange',
        provider: 'fake',
        status: 'completed',
        input: { file_path: 'src/a.ts' },
        result: {
          content: 'updated',
          structured: {
            filePath: 'src/a.ts',
            structuredPatch: [
              { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-old', '+new'] },
            ],
          },
        },
      },
    });
    await push('turn.item.completed', {
      turnId: 't1',
      item: {
        type: 'toolCall',
        id: 'plain-1',
        name: 'Bash',
        kind: 'command',
        provider: 'fake',
        status: 'completed',
        result: '+not\n-a diff',
      },
    });

    await waitFor(() => expect(screen.getByTestId('tool-edit-1').textContent).toContain('+1'));
    expect(screen.getByTestId('tool-edit-1').textContent).toContain('−1');
    fireEvent.click(screen.getByTestId('tool-edit-1'));
    expect(screen.getByTestId('tool-diff-edit-1').textContent).toContain('new');
    expect(screen.getByTestId('tool-diff-edit-1').textContent).toContain('src/a.ts');

    fireEvent.click(screen.getByTestId('tool-plain-1'));
    expect(screen.queryByTestId('tool-diff-plain-1')).toBeNull();
  });
});

describe('[desktop-chat/assistant-markdown] 助手 Markdown', () => {
  it('渲染 Markdown，原始 HTML 作为文本，危险链接不可点击', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('markdown');

    await push('turn.delta', {
      text: '**bold** [ok](https://example.com) [bad](javascript:alert(1)) <script>x</script>',
    });

    await waitFor(() => expect(screen.getByText('bold')).toBeTruthy());
    expect(screen.getByText('bold').tagName).toBe('STRONG');
    const anchors = document.querySelectorAll('[data-testid="assistant-markdown"] a');
    expect([...anchors].map((anchor) => anchor.getAttribute('href'))).toEqual([
      'https://example.com',
    ]);
    expect(
      document.querySelector('[data-testid="assistant-markdown"]')?.textContent ?? '',
    ).toContain('<script>x</script>');
  });

  it('[chat-local-file-links/local-file-link-preview] 点击本地链接切换到文件页并加载预览', async () => {
    const daemon = createFakeDaemon({
      session: { ...fakeSession, projectPath: '/Users/a/proj' } as Session,
    });
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('video');
    await push('turn.delta', {
      text: '[打开成片](/Users/a/proj/videos/out.mp4)',
    });
    await waitFor(() => expect(screen.getByText('打开成片')).toBeTruthy());
    fireEvent.click(screen.getByText('打开成片'));
    await waitFor(() =>
      expect(daemon.client.readSessionFile).toHaveBeenCalledWith({
        sessionId: 'session-1',
        path: 'videos/out.mp4',
      }),
    );
    expect(await screen.findByText('videos/out.mp4')).toBeTruthy();
  });

  it('[desktop-chat/local-file-relative-link-preview] 相对 Markdown 链接按工作区根打开预览', async () => {
    const daemon = createFakeDaemon({
      session: { ...fakeSession, projectPath: '/Users/a/proj' } as Session,
    });
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('video relative');
    await push('turn.delta', {
      text: '[▶ 查看成片](videos/阿切尔比/阿切尔比-退役特辑.mp4)',
    });
    await waitFor(() => expect(screen.getByText('▶ 查看成片')).toBeTruthy());
    fireEvent.click(screen.getByText('▶ 查看成片'));
    await waitFor(() =>
      expect(daemon.client.readSessionFile).toHaveBeenCalledWith({
        sessionId: 'session-1',
        path: 'videos/阿切尔比/阿切尔比-退役特辑.mp4',
      }),
    );
  });

  it('[chat-local-file-links/local-file-path-preview] 纯文本路径同样可预览', async () => {
    const daemon = createFakeDaemon({
      session: { ...fakeSession, projectPath: '/Users/a/proj' } as Session,
    });
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('video path');
    await push('turn.delta', {
      text: '成片路径：/Users/a/proj/videos/out.mp4',
    });
    const entry = await screen.findByRole('button', { name: /videos\/out\.mp4/ });
    fireEvent.click(entry);
    await waitFor(() =>
      expect(daemon.client.readSessionFile).toHaveBeenCalledWith({
        sessionId: 'session-1',
        path: 'videos/out.mp4',
      }),
    );
  });

  it('[chat-local-file-links/local-file-outside-workspace] 工作区外路径只提示', async () => {
    const daemon = createFakeDaemon({
      session: { ...fakeSession, projectPath: '/Users/a/proj' } as Session,
    });
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('secret');
    await push('turn.delta', { text: '[打开](/tmp/secret.mp4)' });
    await waitFor(() => expect(screen.getByText('打开')).toBeTruthy());
    fireEvent.click(screen.getByText('打开'));
    expect((await screen.findByTestId('local-path-notice')).textContent).toContain(
      '不在当前会话工作区',
    );
    expect(daemon.client.readSessionFile).not.toHaveBeenCalled();
  });
});

describe('[desktop-chat/chat-markdown-image] 聊天工作区图片', () => {
  it('绝对路径图片内嵌展示，点击切到文件页预览', async () => {
    const daemon = createFakeDaemon({
      session: { ...fakeSession, projectPath: '/Users/a/proj' } as Session,
    });
    activeDaemon = daemon;
    await openSession(daemon);
    (
      daemon.client.readSessionFileImage as unknown as {
        mockResolvedValue(value: unknown): void;
      }
    ).mockResolvedValue({
      path: 'stadium-x/stride.jpg',
      data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      mimeType: 'image/jpeg',
      size: BigInt(4),
      error: '',
    });
    sendMessage('image');
    await push('turn.delta', {
      text: '![冲刺盘带](/Users/a/proj/stadium-x/stride.jpg)',
    });

    const image = await screen.findByTestId(
      'chat-markdown-image-stadium-x/stride.jpg',
    );
    expect(image.getAttribute('src')).toBe('blob:test-image');
    expect(image.getAttribute('alt')).toBe('冲刺盘带');
    expect(daemon.client.readSessionFileImage).toHaveBeenCalledWith({
      sessionId: 'session-1',
      path: 'stadium-x/stride.jpg',
    });

    fireEvent.click(image.closest('button') as HTMLElement);
    await waitFor(() =>
      expect(daemon.client.readSessionFile).toHaveBeenCalledWith({
        sessionId: 'session-1',
        path: 'stadium-x/stride.jpg',
      }),
    );
  });

  it('远程、file:// 越界与读取失败回退替代文本', async () => {
    const daemon = createFakeDaemon({
      session: { ...fakeSession, projectPath: '/Users/a/proj' } as Session,
    });
    activeDaemon = daemon;
    await openSession(daemon);
    const imageMock = daemon.client.readSessionFileImage as unknown as {
      mockResolvedValue(value: unknown): void;
      mock: { calls: Array<[{ sessionId: string; path: string }]> };
    };
    imageMock.mockResolvedValue({
      path: 'assets/big.png',
      data: new Uint8Array(),
      mimeType: '',
      size: BigInt(0),
      error: 'image exceeds size limit',
    });
    sendMessage('images');
    await push('turn.delta', {
      text: [
        '![remote](https://example.com/a.png)',
        '![outside](file:///tmp/a.png)',
        '![svg](assets/a.svg)',
        '![big](assets/big.png)',
      ].join('\n\n'),
    });

    expect(await screen.findByText('[remote]')).toBeTruthy();
    expect(screen.getByText('[outside]')).toBeTruthy();
    expect(screen.getByText('[svg]')).toBeTruthy();
    const failed = await screen.findByRole('button', { name: '[big]' });
    expect(imageMock.mock.calls.map(([request]) => request.path)).toEqual([
      'assets/big.png',
    ]);

    fireEvent.click(failed);
    await waitFor(() =>
      expect(daemon.client.readSessionFile).toHaveBeenCalledWith({
        sessionId: 'session-1',
        path: 'assets/big.png',
      }),
    );
  });
});

describe('[desktop-chat/local-directory-link-reveal] 目录链接定位', () => {
  it('点击目录链接切到文件页并展开聚焦目录', async () => {
    const daemon = createFakeDaemon({
      session: { ...fakeSession, projectPath: '/Users/a/proj' } as Session,
    });
    (
      daemon.client.listSessionFiles as unknown as {
        mockResolvedValue(value: unknown): void;
      }
    ).mockResolvedValue({
      files: [{ path: 'docs/a.md', size: BigInt(10), updatedAt: BigInt(1) }],
      error: '',
    });
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('docs');
    await push('turn.delta', { text: '[文档目录](/Users/a/proj/docs)' });
    await waitFor(() => expect(screen.getByText('文档目录')).toBeTruthy());

    fireEvent.click(screen.getByText('文档目录'));

    const folder = await screen.findByTestId('folder-docs');
    expect(folder.className).toContain('is-focused');
    expect(await screen.findByTestId('file-docs/a.md')).toBeTruthy();
    expect(daemon.client.readSessionFile).not.toHaveBeenCalledWith({
      sessionId: 'session-1',
      path: 'docs',
    });
  });

  it('目录读取错误进入空态而非原始错误', async () => {
    const daemon = createFakeDaemon({
      session: { ...fakeSession, projectPath: '/Users/a/proj' } as Session,
    });
    (
      daemon.client.readSessionFile as unknown as {
        mockResolvedValue(value: unknown): void;
      }
    ).mockResolvedValue({
      path: 'empty',
      content: '',
      size: BigInt(0),
      binary: false,
      truncated: false,
      error: 'path is a directory',
    });
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('empty');
    await push('turn.delta', { text: '[空目录](/Users/a/proj/empty)' });
    await waitFor(() => expect(screen.getByText('空目录')).toBeTruthy());

    fireEvent.click(screen.getByText('空目录'));

    expect(await screen.findByTestId('file-preview-empty')).toBeTruthy();
    expect(document.body.textContent ?? '').not.toContain(
      'path is not a regular file',
    );
  });
});

describe('[desktop-chat/files-finder-context-menu] 右键在文件管理器中显示', () => {
  const originalAgentgo = window.agentgo;
  const showFileContextMenu = vi.fn();

  afterAll(() => {
    window.agentgo = originalAgentgo;
  });

  function usePlatform(platform: NodeJS.Platform) {
    let emit: (payload: FileContextMenuActionPayload) => void;
    showFileContextMenu.mockClear();
    window.agentgo = {
      ...(originalAgentgo ?? {}),
      platform,
      showFileContextMenu,
      onFileContextMenuAction(callback: typeof emit) {
        emit = callback;
        return () => {};
      },
    } as unknown as typeof window.agentgo;
    return (action: FileContextMenuActionPayload) => emit(action);
  }

  async function expectContextMenuLabels(expectedLabel: string): Promise<void> {
    const shared = {
      sessionId: 'session-1',
      projectPath: '/Users/a/proj',
      label: expectedLabel,
      copyAddressLabel: '复制地址',
      sendToSessionLabel: '发送到当前会话',
    };
    const daemon = createFakeDaemon({
      session: { ...fakeSession, projectPath: '/Users/a/proj' } as Session,
    });
    (
      daemon.client.listSessionFiles as unknown as {
        mockResolvedValue(value: unknown): void;
      }
    ).mockResolvedValue({
      files: [
        { path: 'README.md', size: BigInt(10), updatedAt: BigInt(1) },
        { path: 'docs/a.md', size: BigInt(10), updatedAt: BigInt(1) },
        { path: 'report.html', size: BigInt(10), updatedAt: BigInt(1) },
      ],
      error: '',
    });
    activeDaemon = daemon;
    await openSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '文件' }));

    const folder = await screen.findByTestId('folder-docs');
    fireEvent.contextMenu(folder);
    expect(showFileContextMenu).toHaveBeenLastCalledWith({
      ...shared,
      relativePath: 'docs',
      kind: 'folder',
    });

    const file = await screen.findByTestId('file-README.md');
    fireEvent.contextMenu(file);
    expect(showFileContextMenu).toHaveBeenLastCalledWith({
      ...shared,
      relativePath: 'README.md',
      kind: 'file',
      shareLabel: '分享到外部应用',
    });

    const html = await screen.findByTestId('file-report.html');
    fireEvent.contextMenu(html);
    expect(showFileContextMenu).toHaveBeenLastCalledWith({
      ...shared,
      relativePath: 'report.html',
      kind: 'file',
      shareLabel: '分享到外部应用',
      openInBrowserLabel: '在浏览器中打开',
    });
  }

  it('macOS 使用访达文案', async () => {
    usePlatform('darwin');
    await expectContextMenuLabels('在访达中显示');
  });

  it('Windows 使用资源管理器文案', async () => {
    usePlatform('win32');
    await expectContextMenuLabels('在资源管理器中显示');
  });

  it('其他平台使用文件管理器文案', async () => {
    usePlatform('linux');
    await expectContextMenuLabels('在文件管理器中显示');
  });

  it('[desktop-chat/files-context-send-to-session] 只接受当前工作区和会话的菜单动作，聚焦并编辑草稿', async () => {
    const projectPath = '/Users/a/proj';
    const relativePath = 'My Notes.md';
    const daemon = createFakeDaemon({
      session: { ...fakeSession, projectPath },
    });
    vi.mocked(daemon.client.listSessionFiles, { partial: true }).mockResolvedValue({
      files: [{ $typeName: 'daemon.SessionFile', path: relativePath, size: 10n, updatedAt: 1n }],
      error: '',
    });
    const emit = usePlatform('darwin');
    await openSession(daemon);
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '查看这里。' } });
    input.setSelectionRange(2, 4);
    fireEvent.click(screen.getByTestId('session-tab-files'));
    fireEvent.click(screen.getByTestId('files-layout-full'));
    fireEvent.contextMenu(await screen.findByTestId('file-My Notes.md'));
    const action: FileContextMenuActionPayload = {
      action: 'send-to-session',
      sessionId: 'session-1',
      projectPath,
      relativePath,
      resolvedPath: projectPath + '/' + relativePath,
      kind: 'file',
    };
    act(() => emit({ ...action, sessionId: 'session-2' }));
    act(() => emit({ ...action, projectPath: '/Users/a/elsewhere' }));
    expect(input.value).toBe('查看这里。');
    expect(screen.getByTestId('files-list')).toBeTruthy();

    act(() => emit(action));
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(screen.queryByTestId('files-list')).toBeNull();
    expect(screen.getByTestId('session-tab-chat').classList.contains('is-active')).toBe(true);
    expect(input.value).toBe('查看 `/Users/a/proj/My Notes.md` 。');
    expect(input.selectionStart).toBe(input.value.length - 2);
    expect(daemon.calls.startTurn).not.toHaveBeenCalled();
    expect(daemon.client.beginAttachment).not.toHaveBeenCalled();
  });

  it('[desktop-chat/files-share-external] 仅分享当前会话右键选中的文件，不切换标签或修改草稿', async () => {
    const target = {
      sessionId: fakeSession.id,
      projectPath: '/Users/a/proj',
      relativePath: 'My Notes.md',
    };
    const daemon = createFakeDaemon({ session: { ...fakeSession, projectPath: target.projectPath } });
    vi.mocked(daemon.client.listSessionFiles, { partial: true }).mockResolvedValue({
      files: [{ $typeName: 'daemon.SessionFile', path: target.relativePath, size: 10n, updatedAt: 1n }],
      error: '',
    });
    const emit = usePlatform('darwin');
    const share = vi.fn().mockResolvedValue('opened');
    window.agentgo.shareWorkspaceFile = share;
    await openSession(daemon);
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '待补充' } });
    fireEvent.click(screen.getByTestId('session-tab-files'));
    fireEvent.contextMenu(await screen.findByTestId('file-My Notes.md'));
    const action: FileContextMenuActionPayload = {
      ...target,
      action: 'share-file',
      kind: 'file',
      resolvedPath: target.projectPath + '/' + target.relativePath,
    };
    act(() => emit({ ...action, sessionId: 'session-2' }));
    act(() => emit({ ...action, projectPath: '/Users/a/other' }));
    expect(share).not.toHaveBeenCalled();
    await act(async () => emit(action));
    expect(share).toHaveBeenCalledTimes(1);
    expect(share).toHaveBeenCalledWith(target, 'share');
    expect(screen.getByTestId('session-tab-files').classList.contains('is-active')).toBe(true);
    expect(screen.queryByTestId('file-share-drag')).toBeNull();
    expect(screen.queryByTestId('file-share-error')).toBeNull();
    expect(input.value).toBe('待补充');
    expect(daemon.calls.startTurn).not.toHaveBeenCalled();
    expect(daemon.client.beginAttachment).not.toHaveBeenCalled();
  });
});

describe('[desktop-chat/turn-summary] 回合统计', () => {
  it('完成回合显示耗时与 token', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('stats');

    const started = daemonEvent('turn.started', { turnId: 't1' });
    started.createdAt = 1000n;
    started.turnId = 't1';
    const completed = daemonEvent('turn.completed', {
      turnId: 't1',
      usage: { inputTokens: 3, outputTokens: 2 },
    });
    completed.createdAt = 13000n;
    completed.turnId = 't1';
    const line = {
      ...daemonEvent('assistant', {}),
      seq: completed.seq + 1n,
      turnId: 't1',
      rowKind: 'line',
      type: 'assistant',
      payloadJson: JSON.stringify({
        type: 'assistant',
        uuid: 'a1',
        message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
      }),
      createdAt: 12000n,
    } as Event;

    await pushEvent(started);
    await pushEvent(completed);
    await pushEvent(line);

    await waitFor(() => expect(screen.getByTestId('turn-summary-t1')).toBeTruthy());
    const summary = screen.getByTestId('turn-summary-t1').textContent ?? '';
    expect(summary).toContain('用时 12s');
    expect(summary).toContain('5 tokens');
  });
});

describe('[desktop-chat/tool-identity] 工具身份保留', () => {
  it('tool_result 更新不覆盖真实工具名与输入', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('read');

    await push('turn.item.started', {
      turnId: 't1',
      item: {
        type: 'toolCall',
        id: 'identity-1',
        name: 'Read',
        kind: 'other',
        provider: 'fake',
        status: 'inProgress',
        input: { file_path: 'a.ts' },
      },
    });
    await push('turn.item.completed', {
      turnId: 't1',
      item: {
        type: 'toolCall',
        id: 'identity-1',
        name: 'tool',
        kind: 'other',
        provider: 'fake',
        status: 'completed',
        result: 'file body',
      },
    });

    await waitFor(() =>
      expect(screen.getByTestId('tool-group-group-identity-1')).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId('tool-group-group-identity-1'));
    await waitFor(() => expect(screen.getByTestId('tool-identity-1')).toBeTruthy());
    const header = screen.getByTestId('tool-identity-1').textContent ?? '';
    expect(header).toContain('Read');
    expect(header).toContain('a.ts');
    expect(screen.getByTestId('tool-preview-identity-1').textContent).toContain('已读取 1 行');
    fireEvent.click(screen.getByTestId('tool-identity-1'));
    expect(screen.getByTestId('tool-output').textContent).toContain('file body');
  });
});

describe('[desktop-chat/mode-selector] 会话模式选择', () => {
  it('模式控件位于 Agent 与供应商之间，选项来自当前 Agent', async () => {
    const daemon = createFakeDaemon({ cloudSession: loggedInCloudSession() });
    const fake = createFakeServer();
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await createSessionViaNewChat();
    await waitFor(() => expect(daemon.client.getSession).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('agent-select')).toBeTruthy());

    const modeSelect = screen.getByTestId('mode-select') as HTMLSelectElement;
    expect(modeSelect.value).toBe('default');
    expect([...modeSelect.options].map((option) => option.value)).toEqual([
      'default',
      'plan',
      'auto',
      'acceptEdits',
    ]);
    expect([...modeSelect.options].map((option) => option.textContent)).toEqual([
      'default',
      'plan',
      'auto',
      'acceptEdits',
    ]);
    const order = [...document.querySelectorAll('.composer-row select')].map((element) =>
      element.getAttribute('data-testid'),
    );
    expect(order).toEqual(['agent-select', 'mode-select']);
    const tree = screen.getByTestId('model-tree-trigger');
    expect(
      modeSelect.compareDocumentPosition(tree) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('[desktop-chat/mode-live-applied] 切换模式调用 SetSessionMode，运行中不显示切换提示', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    await push('session.status.changed', { status: 'running' });

    const modeSelect = screen.getByTestId('mode-select') as HTMLSelectElement;
    fireEvent.change(modeSelect, { target: { value: 'plan' } });

    await waitFor(() =>
      expect(daemon.calls.setSessionMode).toHaveBeenCalledWith({
        sessionId: 'session-1',
        mode: 'plan',
      }),
    );
    expect(modeSelect.value).toBe('plan');
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('chat-notice')).toBeNull();
  });

  it('[desktop-chat/mode-restarted] restart 模式切换不显示切换提示', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    await push('session.status.changed', { status: 'running' });
    daemon.calls.setSessionMode.mockResolvedValueOnce({
      effectiveAt: SwitchEffectiveAt.CURRENT_TURN,
      strategy: SwitchStrategy.RESTART,
      turnId: 'turn-restart',
    });

    const modeSelect = screen.getByTestId('mode-select') as HTMLSelectElement;
    fireEvent.change(modeSelect, { target: { value: 'plan' } });

    await waitFor(() =>
      expect(daemon.calls.setSessionMode).toHaveBeenCalledWith({
        sessionId: 'session-1',
        mode: 'plan',
      }),
    );
    expect(modeSelect.value).toBe('plan');
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('chat-notice')).toBeNull();
  });

  it('[desktop-chat/mode-switch-failure] 模式切换失败回滚并提示错误', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    await push('session.status.changed', { status: 'running' });
    daemon.calls.setSessionMode.mockRejectedValueOnce(new Error('switch failed'));

    const modeSelect = screen.getByTestId('mode-select') as HTMLSelectElement;
    fireEvent.change(modeSelect, { target: { value: 'plan' } });

    await waitFor(() => expect(modeSelect.value).toBe('default'));
    await waitFor(() =>
      expect(screen.getByTestId('toast-error').textContent).toBe('操作失败，请重试'),
    );
    fireEvent.click(screen.getByTestId('toast-error-details'));
    expect(screen.getByTestId('toast-error-detail').textContent).toContain('switch failed');
  });

  it('无模式 Agent 禁用模式控件', async () => {
    const noModes = {
      ...fakeAgent,
      id: 'no-modes',
      name: 'No Modes',
      modes: [],
    } as unknown as AgentInfo;
    const daemon = createFakeDaemon({
      agents: [noModes],
      session: {
        ...fakeSession,
        agentId: 'no-modes',
        desiredMode: '',
      } as unknown as Session,
    });
    await openSession(daemon);

    const modeSelect = screen.getByTestId('mode-select') as HTMLSelectElement;
    expect(modeSelect.disabled).toBe(true);
    expect([...modeSelect.options].map((option) => option.value)).toEqual(['']);
  });

  it('切换 Agent 后回退到新 Agent 的首个模式', async () => {
    const limited = {
      ...fakeAgent,
      id: 'limited-agent',
      name: 'Limited',
      modes: ['default', 'readOnly'],
    } as unknown as AgentInfo;
    const daemon = createFakeDaemon({ agents: [fakeAgent, limited] });
    await openSession(daemon);

    const modeSelect = screen.getByTestId('mode-select') as HTMLSelectElement;
    fireEvent.change(modeSelect, { target: { value: 'auto' } });
    await waitFor(() => expect(modeSelect.value).toBe('auto'));

    const agentSelect = screen.getByTestId('agent-select') as HTMLSelectElement;
    fireEvent.change(agentSelect, { target: { value: 'limited-agent' } });
    await waitFor(() =>
      expect(daemon.calls.setSessionAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'session-1',
          agentId: 'limited-agent',
        }),
      ),
    );
    await waitFor(() => expect(modeSelect.value).toBe('default'));
    expect([...modeSelect.options].map((option) => option.value)).toEqual([
      'default',
      'readOnly',
    ]);
    expect([...modeSelect.options].map((option) => option.textContent)).toEqual([
      'default',
      'readOnly',
    ]);
  });

  it('durable session.mode.changed 更新选择器', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);

    const modeSelect = screen.getByTestId('mode-select') as HTMLSelectElement;
    await push('session.mode.changed', {
      mode: 'plan',
      previousMode: 'default',
      effectiveAt: 'next_turn',
    });
    await waitFor(() => expect(modeSelect.value).toBe('plan'));
  });

  it('[desktop-chat/mode-agent-switch] Agent 切换重置模式时不显示调整提示', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);

    const modeSelect = screen.getByTestId('mode-select') as HTMLSelectElement;
    await push('session.mode.changed', {
      mode: 'default',
      previousMode: 'auto',
      effectiveAt: 'next_turn',
      reason: 'agent_switch',
    });
    await waitFor(() => expect(modeSelect.value).toBe('default'));
    expect(screen.queryByTestId('chat-notice')).toBeNull();
  });
});

describe('[desktop-shell/toast-no-cross-page] 会话提示不跨页', () => {
  it('切换到非会话页后不再显示会话通知', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    daemon.calls.setSessionModel.mockRejectedValueOnce(new Error('model switch failed'));
    await openSession(daemon);

    fireEvent.click(screen.getByTestId('model-tree-trigger'));
    await waitFor(() =>
      expect(screen.getByTestId('model-tree-model-fake/two')).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId('model-tree-model-fake/two'));
    await waitFor(() =>
      expect(screen.getByTestId('chat-notice').textContent).toContain('model switch failed'),
    );

    fireEvent.click(screen.getByTestId('nav-providers'));
    await screen.findByTestId('providers-page');
    expect(screen.queryByText('model switch failed')).toBeNull();
    expect(screen.queryByTestId('page-notice')).toBeNull();
  });
});

describe('[desktop-chat/mode-shortcut] 输入框 Shift+Tab 切换模式', () => {
  it('按声明顺序循环并在末项回首项', async () => {
    const daemon = createFakeDaemon();
    await openSession(daemon);
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    const modeSelect = screen.getByTestId('mode-select') as HTMLSelectElement;
    input.focus();

    for (const expected of ['plan', 'auto', 'acceptEdits', 'default']) {
      fireEvent.keyDown(input, { key: 'Tab', shiftKey: true });
      await waitFor(() =>
        expect(daemon.calls.setSessionMode).toHaveBeenLastCalledWith({
          sessionId: 'session-1',
          mode: expected,
        }),
      );
      await waitFor(() => expect(modeSelect.value).toBe(expected));
    }

    expect(daemon.calls.setSessionMode).toHaveBeenCalledTimes(4);
    expect(document.activeElement).toBe(input);
  });

  it('运行中立即更新且不显示切换提示，不中断当前 turn', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    await push('session.status.changed', { status: 'running' });
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    const modeSelect = screen.getByTestId('mode-select') as HTMLSelectElement;

    fireEvent.keyDown(input, { key: 'Tab', shiftKey: true });

    await waitFor(() =>
      expect(daemon.calls.setSessionMode).toHaveBeenCalledWith({
        sessionId: 'session-1',
        mode: 'plan',
      }),
    );
    await waitFor(() => expect(modeSelect.value).toBe('plan'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('chat-notice')).toBeNull();
    expect(daemon.calls.interruptTurn).not.toHaveBeenCalled();
  });

  it('无模式 Agent 不拦截按键', async () => {
    const noModes = {
      ...fakeAgent,
      id: 'no-modes',
      name: 'No Modes',
      modes: [],
    } as unknown as AgentInfo;
    const daemon = createFakeDaemon({
      agents: [noModes],
      session: {
        ...fakeSession,
        agentId: 'no-modes',
        desiredMode: '',
      } as unknown as Session,
    });
    await openSession(daemon);
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    const modeSelect = screen.getByTestId('mode-select') as HTMLSelectElement;

    expect(fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })).toBe(true);
    expect(daemon.calls.setSessionMode).not.toHaveBeenCalled();
    expect(modeSelect.disabled).toBe(true);
  });

  it('单模式 Agent 不拦截按键', async () => {
    const single = {
      ...fakeAgent,
      id: 'single-mode',
      name: 'Single Mode',
      modes: ['default'],
    } as unknown as AgentInfo;
    const daemon = createFakeDaemon({
      agents: [single],
      session: {
        ...fakeSession,
        agentId: 'single-mode',
        desiredMode: 'default',
      } as unknown as Session,
    });
    await openSession(daemon);
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;

    expect(fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })).toBe(true);
    expect(daemon.calls.setSessionMode).not.toHaveBeenCalled();
  });

  it('会话结束后不拦截按键', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    await push('session.status.changed', { status: 'ended' });
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    const modeSelect = screen.getByTestId('mode-select') as HTMLSelectElement;

    expect(modeSelect.disabled).toBe(true);
    expect(fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })).toBe(true);
    expect(daemon.calls.setSessionMode).not.toHaveBeenCalled();
  });

  it('IME composition 中不切换', async () => {
    const daemon = createFakeDaemon();
    await openSession(daemon);
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;

    fireEvent.compositionStart(input);
    expect(fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })).toBe(true);
    expect(daemon.calls.setSessionMode).not.toHaveBeenCalled();

    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: 'Tab', shiftKey: true });
    await waitFor(() =>
      expect(daemon.calls.setSessionMode).toHaveBeenCalledWith({
        sessionId: 'session-1',
        mode: 'plan',
      }),
    );
  });

  it('快速连按时忽略过期请求的失败回滚', async () => {
    const daemon = createFakeDaemon();
    await openSession(daemon);
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    const modeSelect = screen.getByTestId('mode-select') as HTMLSelectElement;
    let rejectFirst: ((reason?: unknown) => void) | null = null;
    daemon.calls.setSessionMode
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockImplementationOnce(() => new Promise(() => undefined));

    fireEvent.keyDown(input, { key: 'Tab', shiftKey: true });
    fireEvent.keyDown(input, { key: 'Tab', shiftKey: true });
    await waitFor(() => expect(daemon.calls.setSessionMode).toHaveBeenCalledTimes(2));

    await act(async () => {
    });
    await act(async () => {
      rejectFirst?.(new Error('stale failure'));
    });

    await waitFor(() => expect(modeSelect.value).toBe('auto'));
  });
});

function setScrollMetrics(element: HTMLElement): void {
  Object.defineProperty(element, 'scrollHeight', { configurable: true, value: 1000 });
  Object.defineProperty(element, 'clientHeight', { configurable: true, value: 400 });
}

/** jsdom 没有布局；在渲染前让所有滚动容器返回固定尺寸，模拟真实打开会话。 */
function stubGlobalScrollMetrics(): () => void {
  const previousScrollHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'scrollHeight',
  );
  const previousClientHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'clientHeight',
  );
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get: () => 1000,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 400,
  });
  return () => {
    if (previousScrollHeight !== undefined) {
      Object.defineProperty(HTMLElement.prototype, 'scrollHeight', previousScrollHeight);
    } else {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollHeight;
    }
    if (previousClientHeight !== undefined) {
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', previousClientHeight);
    } else {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight;
    }
  };
}

describe('[desktop-chat/auto-scroll-follow] 滚动跟随', () => {
  it('位于底部时新消息自动滚到底部', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    const scroller = screen.getByTestId('chat-scroll');
    setScrollMetrics(scroller);
    scroller.scrollTop = 600;
    fireEvent.scroll(scroller);

    await push('turn.delta', { text: 'tail' });
    await waitFor(() => expect(screen.getByText('tail')).toBeTruthy());

    expect(scroller.scrollTop).toBe(1000);
  });

  it('远端 durable 用户消息到达时跟随到底部', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    const scroller = screen.getByTestId('chat-scroll');
    setScrollMetrics(scroller);
    scroller.scrollTop = 600;
    fireEvent.scroll(scroller);

    const line = {
      ...daemonEvent('user', {}),
      turnId: 't1',
      rowKind: 'line',
      type: 'user',
      payloadJson: JSON.stringify({
        type: 'user',
        uuid: 'u1',
        message: { role: 'user', content: 'remote hello' },
      }),
    } as Event;
    await pushEvent(line);
    await waitFor(() => expect(screen.getByText('remote hello')).toBeTruthy());

    expect(scroller.scrollTop).toBe(1000);
  });

  it('离开底部后新消息保持当前滚动位置', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    const restoreMetrics = stubGlobalScrollMetrics();
    try {
      await openSession(daemon);
      const scroller = screen.getByTestId('chat-scroll');
      scroller.scrollTop = 100;
      fireEvent.scroll(scroller);

      await push('turn.delta', { text: 'tail two' });
      await waitFor(() => expect(screen.getByText('tail two')).toBeTruthy());

      expect(scroller.scrollTop).toBe(100);
    } finally {
      restoreMetrics();
    }
  });

  it('打开会话时定位到底部', async () => {
    type HydrationPage = { events: Event[]; lastSeq: bigint };
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    const hydration: { release: ((page: HydrationPage) => void) | null } = { release: null };
    const listSessionEvents = vi.fn(
      () =>
        new Promise<HydrationPage>((resolve) => {
          hydration.release = resolve;
        }),
    );
    (
      daemon.client as unknown as { listSessionEvents: typeof listSessionEvents }
    ).listSessionEvents = listSessionEvents;

    await openSession(daemon);
    const scroller = screen.getByTestId('chat-scroll');
    setScrollMetrics(scroller);

    await act(async () => {
      hydration.release?.({
        events: [
          {
            seq: 1n,
            sessionId: 'session-1',
            turnId: 't1',
            rowKind: 'daemon',
            type: 'turn.started',
            payloadJson: JSON.stringify({ turnId: 't1', clientTurnId: 'c1' }),
            createdAt: 1n,
          } as unknown as Event,
          {
            seq: 2n,
            sessionId: 'session-1',
            turnId: 't1',
            rowKind: 'line',
            type: 'user',
            uuid: 'u1',
            provider: 'fake',
            payloadJson: JSON.stringify({
              type: 'user',
              uuid: 'u1',
              message: { role: 'user', content: 'first' },
            }),
            createdAt: 2n,
          } as unknown as Event,
          {
            seq: 3n,
            sessionId: 'session-1',
            turnId: 't1',
            rowKind: 'daemon',
            type: 'turn.completed',
            payloadJson: JSON.stringify({ turnId: 't1' }),
            createdAt: 3n,
          } as unknown as Event,
        ],
        lastSeq: 3n,
      });
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.getByText('first')).toBeTruthy());
    expect(scroller.scrollTop).toBe(1000);
  });
});

describe('[desktop-chat/auto-scroll-send] 发送消息定位底部', () => {
  it('发送消息时即使已离开底部也滚到底部', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    const scroller = screen.getByTestId('chat-scroll');
    setScrollMetrics(scroller);
    scroller.scrollTop = 100;
    fireEvent.scroll(scroller);

    sendMessage('hello');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());
    await waitFor(() => expect(scroller.scrollTop).toBe(1000));
  });
});

describe('[desktop-chat/return-to-chat-bottom] 从文件页返回聊天定位底部', () => {
  it('点击会话标签返回聊天时定位到最新消息', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    const restoreMetrics = stubGlobalScrollMetrics();
    try {
      await openSession(daemon);
      const scroller = screen.getByTestId('chat-scroll');
      scroller.scrollTop = 100;
      fireEvent.scroll(scroller);

      fireEvent.click(screen.getByTestId('session-tab-files'));
      expect(screen.getByTestId('session-chat-pane')).toBeTruthy();
      fireEvent.click(screen.getByTestId('session-tab-chat'));

      const restored = await screen.findByTestId('chat-scroll');
      expect(restored.scrollTop).toBe(1000);
    } finally {
      restoreMetrics();
    }
  });
});

describe('[desktop-chat/auto-scroll-bottom-button] 回到底部按钮', () => {
  it('上翻显示按钮，点击贴底后隐藏', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    const restoreMetrics = stubGlobalScrollMetrics();
    try {
      await openSession(daemon);
      const scroller = screen.getByTestId('chat-scroll');
      expect(screen.queryByTestId('scroll-to-bottom')).toBeNull();

      scroller.scrollTop = 100;
      fireEvent.scroll(scroller);
      expect(await screen.findByTestId('scroll-to-bottom')).toBeTruthy();

      fireEvent.click(screen.getByTestId('scroll-to-bottom'));
      expect(scroller.scrollTop).toBe(1000);
      await waitFor(() => expect(screen.queryByTestId('scroll-to-bottom')).toBeNull());
    } finally {
      restoreMetrics();
    }
  });
});

describe('[desktop-chat/session-reselect-scroll-bottom] 点击会话回到最新消息', () => {
  it('从文件页点击当前会话时不恢复旧滚动位置', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);

    const restoreMetrics = stubGlobalScrollMetrics();
    try {
      const scroller = screen.getByTestId('chat-scroll');
      scroller.scrollTop = 100;
      fireEvent.scroll(scroller);

      fireEvent.click(screen.getByRole('button', { name: '文件' }));
      expect(screen.getByTestId('session-chat-pane')).toBeTruthy();

      fireEvent.click(screen.getByTestId('session-session-1'));
      const restored = await screen.findByTestId('chat-scroll');
      expect(restored.scrollTop).toBe(1000);
    } finally {
      restoreMetrics();
    }
  });
});

describe('[desktop-chat/composer-steer] 运行中发送消息', () => {
  function steeringAgent(): AgentInfo {
    return { ...fakeAgent, steering: true } as unknown as AgentInfo;
  }

  it('[desktop-chat/composer-steer] 输入后按钮切换为发送并注入当前 turn', async () => {
    const daemon = createFakeDaemon({ agents: [steeringAgent()] });
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('start job');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalledTimes(1));
    await push('turn.started', { turnId: 't-steer' });
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('running'));

    expect(
      within(screen.getByTestId('composer')).getByTestId('interrupt'),
    ).toBeTruthy();
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'more context' } });
    await waitFor(() => expect(screen.getByTestId('send')).toBeTruthy());

    fireEvent.click(screen.getByTestId('send'));
    await waitFor(() => expect(daemon.calls.steerTurn).toHaveBeenCalledTimes(1));
    const request = daemon.calls.steerTurn.mock.calls[0]?.[0] as {
      sessionId: string;
      clientMessageId: string;
      input: string;
    };
    expect(request).toMatchObject({ sessionId: 'session-1', input: 'more context' });
    expect(request.clientMessageId).toMatch(/^desktop-msg-/);
    expect(daemon.calls.startTurn).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(input.value).toBe(''));
    expect(screen.queryByTestId('send')).toBeNull();
    expect(
      within(screen.getByTestId('composer')).getByTestId('interrupt'),
    ).toBeTruthy();
    expect(screen.getByTestId('messages').textContent).toContain('more context');
    const steeredTags = screen.getAllByTestId('steered-tag');
    expect(steeredTags).toHaveLength(1);
    expect(steeredTags[0]?.textContent).toBe('运行中追加');

    await push('turn.completed');
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('completed'));
  });

  it('[desktop-chat/composer-steer-pending] 权限等待中注入且权限保持', async () => {
    const daemon = createFakeDaemon({ agents: [steeringAgent()] });
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('run tool');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());
    await push('turn.started', { turnId: 't-pending-steer' });
    await push('permission.requested', { permissionId: 'p-steer', detail: 'Write file' });
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('pending'));

    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'use the other file' } });
    await waitFor(() => expect(screen.getByTestId('send')).toBeTruthy());
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(daemon.calls.steerTurn).toHaveBeenCalledTimes(1));
    expect(daemon.calls.steerTurn.mock.calls[0]?.[0]).toMatchObject({
      input: 'use the other file',
    });
    expect(screen.getByTestId('session-status').textContent).toBe('pending');
    expect(screen.getByTestId('permission-card').textContent).toContain('Write file');

    await push('turn.canceled');
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('completed'));
  });

  it('[desktop-chat/composer-steer-turn-ended] 本轮结束时不发送并提示', async () => {
    const daemon = createFakeDaemon({ agents: [steeringAgent()] });
    activeDaemon = daemon;
    daemon.calls.steerTurn.mockRejectedValueOnce(
      new Error('failed_precondition: steering_not_delivered'),
    );
    await openSession(daemon);
    sendMessage('start job');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());
    await push('turn.started', { turnId: 't-steer-ended' });
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('running'));

    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'too late' } });
    await waitFor(() => expect(screen.getByTestId('send')).toBeTruthy());
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(daemon.calls.steerTurn).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(input.value).toBe('too late'));
    expect(screen.getByTestId('chat-notice').textContent).toContain('本轮已结束，消息未发送');
    expect(screen.getByTestId('messages').textContent).not.toContain('too late');

    await push('turn.completed');
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('completed'));
  });

  it('[desktop-chat/composer-steer-failure] 注入失败移除乐观消息并恢复草稿', async () => {
    const daemon = createFakeDaemon({ agents: [steeringAgent()] });
    activeDaemon = daemon;
    daemon.calls.steerTurn.mockRejectedValueOnce(new Error('steer failed'));
    await openSession(daemon);
    sendMessage('start job');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());
    await push('turn.started', { turnId: 't-steer-fail' });
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('running'));

    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'rollback me' } });
    await waitFor(() => expect(screen.getByTestId('send')).toBeTruthy());
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(daemon.calls.steerTurn).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(input.value).toBe('rollback me'));
    expect(screen.getByTestId('chat-notice').textContent).toContain('steer failed');
    expect(screen.getByTestId('messages').textContent).not.toContain('rollback me');

    await push('turn.completed');
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('completed'));
  });
});

describe('[desktop-chat/plan-card] 计划审批卡', () => {
  const planPayload = {
    approvalId: 'approval-1',
    placement: 'post_turn',
    plan: '# Plan\n\n1. change code\n2. run tests',
    options: [
      { id: 'implement', kind: 'approve', targetMode: 'default' },
      {
        id: 'implement_fresh',
        kind: 'approve',
        targetMode: 'default',
        freshContext: true,
        showContextUsage: true,
      },
      { id: 'stay', kind: 'reject' },
    ],
    contextUsage: { usedTokens: 1000, windowTokens: 128000 },
    turnId: 'turn-plan',
  };

  it('[desktop-chat/plan-card] 展示正文、选项与上下文用量', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    await push('plan.approval.requested', planPayload);
    await waitFor(() => expect(screen.getByTestId('plan-approval-card')).toBeTruthy());
    expect(screen.getByTestId('plan-approval-markdown').textContent).toContain('change code');
    expect(screen.getByTestId('plan-option-implement').textContent).toBe('是，实施此计划');
    expect(screen.getByTestId('plan-option-implement_fresh').textContent).toBe(
      '是，清空上下文并实施',
    );
    expect(screen.getByTestId('plan-approval-usage').textContent).toContain('1k / 128k');
    expect(
      screen
        .getByTestId('plan-approval-document')
        .contains(screen.getByTestId('plan-approval-markdown')),
    ).toBe(true);
    expect(
      screen
        .getByTestId('plan-approval-actions')
        .contains(screen.getByTestId('plan-option-implement')),
    ).toBe(true);
    expect(screen.getByTestId('plan-approval-actions').textContent).toContain('是否继续？');
  });

  it('[desktop-chat/plan-option-feedback] 提交反馈', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    await push('plan.approval.requested', {
      ...planPayload,
      approvalId: 'approval-feedback',
      options: [
        { id: 'manual', kind: 'approve', targetMode: 'default' },
        { id: 'feedback', kind: 'feedback' },
      ],
    });
    fireEvent.click(await screen.findByTestId('plan-option-feedback'));
    const input = await screen.findByTestId('plan-feedback-input');
    fireEvent.change(input, { target: { value: 'add tests' } });
    fireEvent.click(screen.getByTestId('plan-feedback-submit'));
    await waitFor(() =>
      expect(daemon.calls.respondPlanApproval).toHaveBeenCalledWith({
        sessionId: 'session-1',
        approvalId: 'approval-feedback',
        optionId: 'feedback',
        feedback: 'add tests',
      }),
    );
    await push('plan.approval.resolved', {
      approvalId: 'approval-feedback',
      optionId: 'feedback',
      status: 'feedback',
      feedback: 'add tests',
    });
    await waitFor(() =>
      expect(screen.getByTestId('plan-approval-status').textContent).toBe(
        '已选择：告诉 Claude 要修改什么',
      ),
    );
    expect(screen.getByTestId('plan-feedback-text').textContent).toBe('add tests');
  });

  it('[desktop-chat/plan-accept-edits-label] auto 不可用时展示原生回退文案', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    await push('plan.approval.requested', {
      ...planPayload,
      approvalId: 'approval-accept-edits',
      options: [
        { id: 'accept_edits', kind: 'approve', targetMode: 'acceptEdits' },
        { id: 'manual', kind: 'approve', targetMode: 'default' },
        { id: 'feedback', kind: 'feedback' },
      ],
    });
    await waitFor(() => expect(screen.getByTestId('plan-approval-card')).toBeTruthy());
    expect(screen.getByTestId('plan-option-accept_edits').textContent).toBe(
      '是，自动接受编辑',
    );
    expect(screen.getByTestId('plan-option-feedback').textContent).toBe(
      '告诉 Claude 要修改什么',
    );
    expect(screen.queryByTestId('plan-feedback-input')).toBeNull();
    fireEvent.click(screen.getByTestId('plan-option-feedback'));
    expect(await screen.findByTestId('plan-feedback-input')).toBeTruthy();
  });

  it('[desktop-chat/plan-card-resolved] 已处理后禁用', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    await push('plan.approval.requested', planPayload);
    await waitFor(() => expect(screen.getByTestId('plan-approval-card')).toBeTruthy());
    await push('plan.approval.resolved', {
      approvalId: 'approval-1',
      optionId: 'implement',
      status: 'approved',
      mode: 'default',
      turnId: 'turn-impl',
    });
    await waitFor(() =>
      expect(screen.getByTestId('plan-approval-status').textContent).toBe(
        '已选择：是，实施此计划',
      ),
    );
    expect(screen.queryByTestId('plan-option-implement')).toBeNull();
  });

  it('[desktop-chat/plan-card-order] 计划卡按事件顺序插入并显示所选结果', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    const started = {
      ...daemonEvent('turn.started', { turnId: 'turn-plan' }),
      turnId: 'turn-plan',
      createdAt: 1000n,
    } as Event;
    const before = {
      ...daemonEvent('assistant', {}),
      turnId: 'turn-plan',
      rowKind: 'line',
      type: 'assistant',
      payloadJson: JSON.stringify({
        type: 'assistant',
        uuid: 'a-before-plan',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'before plan' }],
        },
      }),
      createdAt: 2000n,
    } as Event;
    const request = {
      ...daemonEvent('plan.approval.requested', planPayload),
      turnId: 'turn-plan',
    } as Event;
    const after = {
      ...daemonEvent('assistant', {}),
      turnId: 'turn-plan',
      rowKind: 'line',
      type: 'assistant',
      payloadJson: JSON.stringify({
        type: 'assistant',
        uuid: 'a-after-plan',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'after plan' }],
        },
      }),
      createdAt: 3000n,
    } as Event;
    const completed = {
      ...daemonEvent('turn.completed', {
        turnId: 'turn-plan',
        usage: { inputTokens: 10, outputTokens: 5 },
      }),
      turnId: 'turn-plan',
      createdAt: 6000n,
    } as Event;

    await pushEvent(started);
    await pushEvent(before);
    await pushEvent(request);
    await pushEvent(after);
    await pushEvent(completed);
    await waitFor(() => expect(screen.getByTestId('plan-approval-card')).toBeTruthy());
    await waitFor(() => expect(screen.getByText('after plan')).toBeTruthy());

    const messages = screen.getByTestId('messages');
    const beforeIndex = messages.innerHTML.indexOf('before plan');
    const cardIndex = messages.innerHTML.indexOf('plan-approval-card');
    const afterIndex = messages.innerHTML.indexOf('after plan');
    expect(beforeIndex).toBeGreaterThanOrEqual(0);
    expect(beforeIndex).toBeLessThan(cardIndex);
    expect(cardIndex).toBeLessThan(afterIndex);
    expect(cardIndex).toBeLessThan(messages.innerHTML.indexOf('turn-summary-turn-plan'));
    expect(screen.getAllByTestId('plan-approval-card')).toHaveLength(1);

    await push('plan.approval.resolved', {
      approvalId: 'approval-1',
      optionId: 'implement',
      status: 'approved',
      mode: 'default',
      turnId: 'turn-impl',
    });
    await waitFor(() =>
      expect(screen.getByTestId('plan-approval-status').textContent).toBe(
        '已选择：是，实施此计划',
      ),
    );
    expect(screen.getAllByTestId('plan-approval-card')).toHaveLength(1);
    const resolvedMessages = screen.getByTestId('messages');
    expect(resolvedMessages.innerHTML.indexOf('plan-approval-card')).toBeLessThan(
      resolvedMessages.innerHTML.indexOf('after plan'),
    );
  });

  it('[plan-approval/option-label-fallback] 未知选项回退 label 再回退 id', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    await push('plan.approval.requested', {
      ...planPayload,
      approvalId: 'approval-fallback',
      options: [
        { id: 'custom', label: 'Custom option', kind: 'approve', targetMode: 'default' },
        { id: 'bare', kind: 'approve' },
      ],
    });
    await waitFor(() => expect(screen.getByTestId('plan-approval-card')).toBeTruthy());
    expect(screen.getByTestId('plan-option-custom').textContent).toBe('Custom option');
    expect(screen.getByTestId('plan-option-bare').textContent).toBe('bare');
  });

  it('[desktop-chat/plan-card-error] 失败保留重试', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    daemon.calls.respondPlanApproval.mockRejectedValueOnce(new Error('approval failed'));
    await push('plan.approval.requested', planPayload);
    fireEvent.click(await screen.findByTestId('plan-option-implement'));
    await waitFor(() =>
      expect(screen.getByTestId('plan-approval-error').textContent).toBe('操作失败，请重试'),
    );
    fireEvent.click(screen.getByTestId('plan-approval-error-details'));
    expect(screen.getByTestId('plan-approval-error-detail').textContent).toContain(
      'approval failed',
    );
    expect(screen.getByTestId('plan-option-implement')).toBeTruthy();
  });
});


describe('[prompt-suggestions/desktop-accept] 轮次结束后的快捷输入建议', () => {
  it('显示灰色建议，Tab 只填入不发送', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    const before = daemon.calls.startTurn.mock.calls.length;

    await push('session.prompt_suggestion', {
      turnId: 'turn-1',
      suggestion: '运行测试',
    });

    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    expect(input.placeholder).toBe('运行测试');

    fireEvent.keyDown(input, { key: 'Tab' });
    expect(input.value).toBe('运行测试');
    expect(daemon.calls.startTurn.mock.calls.length).toBe(before);
  });

  it('输入时隐藏、清空后恢复建议，Esc 才清除', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);

    await push('session.prompt_suggestion', { turnId: 'turn-1', suggestion: '继续' });
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    expect(input.placeholder).toBe('继续');

    fireEvent.change(input, { target: { value: '自' } });
    expect(input.placeholder).toBe('输入消息');

    fireEvent.change(input, { target: { value: '' } });
    expect(input.placeholder).toBe('继续');

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.placeholder).toBe('输入消息');

    await push('session.prompt_suggestion', { turnId: 'turn-1', suggestion: '查看 diff' });
    expect(input.placeholder).toBe('查看 diff');
  });

  it('有建议时发送按钮可用，点击直接发送建议', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    await push('session.prompt_suggestion', { turnId: 'turn-1', suggestion: '运行测试' });

    const send = screen.getByTestId('send') as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalledTimes(1));
    expect(daemon.calls.startTurn.mock.calls[0]?.[0]).toMatchObject({ input: '运行测试' });
    expect((screen.getByTestId('chat-input') as HTMLTextAreaElement).value).toBe('');
  });
});

describe('[desktop-chat/start-turn-workspace-unavailable] 工作目录不可用的发送提示', () => {
  it('提示工作目录不可用并恢复输入', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    const path = '/Users/me/projects/demo-app';
    (daemon.client as unknown as { startTurn: () => Promise<never> }).startTurn = vi.fn(
      async () => {
        throw new ConnectError(
          workspaceUnavailableMessage('not_found', path),
          Code.FailedPrecondition,
        );
      },
    );
    await openSession(daemon);
    sendMessage('收录一下');
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    await waitFor(() => expect(input.value).toBe('收录一下'));
    const notice = screen.getByTestId('chat-notice').textContent ?? '';
    expect(notice).toContain(`项目工作目录不可用：${path}`);
    expect(notice).toContain('恢复到原位置后重试');
    expect(notice).not.toContain('failed_precondition');
    expect(notice).not.toContain('codex app-server is not running');
    expect(screen.getByTestId('messages').textContent).not.toContain('收录一下');
  });
});

describe('[desktop-chat/queued-attachment] 运行中带附件发送排队', () => {
  it('[desktop-chat/queued-attachment-flush] 本轮结束后自动作为新 turn 发送', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('start job');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalledTimes(1));
    await push('turn.started', { turnId: 't-queue' });
    await waitFor(() =>
      expect(screen.getByTestId('session-status').textContent).toBe('running'),
    );

    fireEvent.change(screen.getByTestId('image-file-input'), {
      target: { files: [chatPngFile()] },
    });
    await waitFor(() =>
      expect(document.querySelector('.pending-image.is-ready')).not.toBeNull(),
    );
    fireEvent.change(screen.getByTestId('chat-input'), {
      target: { value: 'follow up' },
    });
    await waitFor(() => expect(screen.getByTestId('send')).toBeTruthy());
    fireEvent.click(screen.getByTestId('send'));

    await waitFor(() => expect(screen.getByTestId('queued-prompts')).toBeTruthy());
    expect(daemon.calls.steerTurn).not.toHaveBeenCalled();
    expect(daemon.calls.startTurn).toHaveBeenCalledTimes(1);
    expect(screen.getByText('follow up')).toBeTruthy();
    expect((screen.getByTestId('chat-input') as HTMLTextAreaElement).value).toBe('');

    await push('turn.completed');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalledTimes(2));
    expect(daemon.calls.startTurn.mock.calls[1]?.[0]).toMatchObject({
      sessionId: 'session-1',
      input: 'follow up',
      attachmentIds: ['attachment-1'],
    });
    await waitFor(() => expect(screen.queryByTestId('queued-prompts')).toBeNull());
  });

  it('[desktop-chat/queued-attachment-failure] 自动发送失败保留队列并可重试', async () => {
    const daemon = createFakeDaemon();
    activeDaemon = daemon;
    await openSession(daemon);
    sendMessage('start job');
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalledTimes(1));
    await push('turn.started', { turnId: 't-queue-fail' });
    await waitFor(() =>
      expect(screen.getByTestId('session-status').textContent).toBe('running'),
    );
    fireEvent.change(screen.getByTestId('image-file-input'), {
      target: { files: [chatPngFile()] },
    });
    await waitFor(() =>
      expect(document.querySelector('.pending-image.is-ready')).not.toBeNull(),
    );
    fireEvent.click(screen.getByTestId('send'));
    await waitFor(() => expect(screen.getByTestId('queued-prompts')).toBeTruthy());

    daemon.calls.startTurn.mockRejectedValueOnce(new Error('boom'));
    await push('turn.completed');
    await waitFor(() => expect(screen.getByTestId('queued-prompt-error')).toBeTruthy());
    expect(screen.getByTestId('queued-prompts')).toBeTruthy();

    fireEvent.click(screen.getByTestId('queued-prompt-retry'));
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByTestId('queued-prompts')).toBeNull());
  });
});
