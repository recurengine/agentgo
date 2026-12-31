import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  createSessionViaNewChat,
  desktopSettings,
  fakeAgent,
} from './test-utils.js';

describe('[desktop-management/agents] Agent 页', () => {
  it('展示协议/路径、设置默认 Agent', async () => {
    const daemon = createFakeDaemon();
    const storage = new MemoryStorage();
    render(
      <App daemonClient={daemon.client} initialSettings={desktopSettings()} storage={storage} />,
    );
    fireEvent.click(await screen.findByTestId('nav-agents'));
    const card = await screen.findByTestId('agent-fake-agent');
    expect(card.textContent).toContain('Fake Agent');
    expect(card.textContent).toContain('fake');
    expect(card.textContent).toContain('/usr/local/bin/fake-agent');
    expect(card.textContent).toContain('登录状态');
    expect(card.textContent).toContain('未知');
    expect(screen.queryByText('能力')).toBeNull();

    fireEvent.click(screen.getByTestId('make-default-fake-agent'));
    await waitFor(() =>
      expect(daemon.calls.setDefaultAgent).toHaveBeenCalledWith({
        agentId: 'fake-agent',
      }),
    );
    await waitFor(() => expect(screen.getByText('已启用')).toBeTruthy());
    expect(JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}')).not.toHaveProperty(
      'defaultAgentId',
    );
  });

  it.each([
    ['authenticated', '已登录'],
    ['unauthenticated', '未登录'],
    ['unknown', '未知'],
  ])('展示登录态 %s', async (loginStatus, label) => {
    const agent = {
      ...fakeAgent,
      id: 'claude',
      name: 'Claude Code',
      loginStatus,
    };
    const daemon = createFakeDaemon({ agents: [agent] });
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-agents'));
    const card = await screen.findByTestId('agent-claude');
    expect(card.textContent).toContain('登录状态');
    expect(card.textContent).toContain(label);
  });

  it('未安装分组与安装失败错误可见', async () => {
    const unavailable = {
      ...fakeAgent,
      id: 'claude',
      name: 'Claude Code',
      installed: false,
      version: '',
      executablePath: '',
    };
    const daemon = createFakeDaemon({ agents: [fakeAgent, unavailable] });
    (daemon.client.installAgent as unknown as { mockRejectedValue(error: unknown): void }).mockRejectedValue(
      new Error('npm failed'),
    );
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-agents'));
    expect((await screen.findAllByText('未安装')).length).toBeGreaterThan(0);
    fireEvent.click(await screen.findByTestId('agent-item-claude'));
    fireEvent.click(await screen.findByTestId('install-claude'));
    await waitFor(() =>
      expect(screen.getByTestId('toast-error').textContent).toBe('操作失败，请重试'),
    );
    fireEvent.click(screen.getByTestId('toast-error-details'));
    expect(screen.getByTestId('toast-error-detail').textContent).toContain('npm failed');
    expect(screen.getAllByTestId('toast')).toHaveLength(1);
    expect(screen.getByTestId('toast-error').closest('.toast--error')).not.toBeNull();
  });

  it('[desktop-shell/toast-feedback] 安装成功后显示 toast', async () => {
    const unavailable = {
      ...fakeAgent,
      id: 'claude',
      name: 'Claude Code',
      installed: false,
      version: '',
      executablePath: '',
    };
    const daemon = createFakeDaemon({ agents: [unavailable] });
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-agents'));
    fireEvent.click(await screen.findByTestId('install-claude'));

    const toast = await screen.findByTestId('toast');
    expect(toast.textContent).toContain('已安装 claude');
    expect(screen.queryByTestId('toast-error')).toBeNull();
  });

  it('[desktop-shell/toast-feedback] 升级成功后显示 toast', async () => {
    const upgradeable = {
      ...fakeAgent,
      id: 'claude',
      name: 'Claude Code',
      updateAvailable: true,
      latestVersion: '2.0.0',
    };
    const daemon = createFakeDaemon({ agents: [upgradeable] });
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-agents'));
    fireEvent.click(await screen.findByTestId('upgrade-claude'));

    const toast = await screen.findByTestId('toast');
    expect(toast.textContent).toContain('已升级 claude');
  });
});

describe('[agents-management/desktop-page-view-only] Agent 页列表只查看', () => {
  it('点击列表项不切换已选会话', async () => {
    const otherAgent = { ...fakeAgent, id: 'other-agent', name: 'Other Agent' };
    const daemon = createFakeDaemon({ agents: [fakeAgent, otherAgent] });
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await createSessionViaNewChat();
    await waitFor(() => expect(daemon.client.getSession).toHaveBeenCalled());
    await screen.findByTestId('agent-select');

    fireEvent.click(screen.getByTestId('nav-agents'));
    fireEvent.click(await screen.findByTestId('agent-item-other-agent'));
    expect(await screen.findByTestId('agent-other-agent')).toBeTruthy();
    expect(daemon.calls.setSessionAgent).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('nav-sessions'));
    expect((screen.getByTestId('agent-select') as HTMLSelectElement).value).toBe('fake-agent');
  });
});

describe('[agents-management/desktop-page-explicit-switch] Agent 页不提供切换会话', () => {
  it('已安装与未安装详情均无切换当前会话操作', async () => {
    const unavailable = {
      ...fakeAgent,
      id: 'claude',
      name: 'Claude Code',
      installed: false,
      version: '',
      executablePath: '',
    };
    const daemon = createFakeDaemon({ agents: [fakeAgent, unavailable] });
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await createSessionViaNewChat();
    await waitFor(() => expect(daemon.client.getSession).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId('nav-agents'));
    await screen.findByTestId('agent-item-claude');
    expect(screen.queryByTestId('switch-session-fake-agent')).toBeNull();
    expect(screen.queryByText('切换当前会话')).toBeNull();

    fireEvent.click(screen.getByTestId('agent-item-claude'));
    await screen.findByTestId('install-claude');
    expect(screen.queryByTestId('switch-session-claude')).toBeNull();
    expect(screen.queryByText('切换当前会话')).toBeNull();
    expect(daemon.calls.setSessionAgent).not.toHaveBeenCalled();
  });
});

describe('[agents-management/desktop-page-install-entry] 未安装 Agent 安装入口', () => {
  it('在最新版本行显示安装按钮，不在详情底部汇总未安装列表', async () => {
    const unavailable = {
      ...fakeAgent,
      id: 'claude',
      name: 'Claude Code',
      installed: false,
      version: '',
      executablePath: '',
    };
    const daemon = createFakeDaemon({ agents: [fakeAgent, unavailable] });
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-agents'));
    await screen.findByTestId('agent-item-claude');
    expect(screen.queryByTestId('install-claude')).toBeNull();

    fireEvent.click(screen.getByTestId('agent-item-claude'));
    const button = await screen.findByTestId('install-claude');
    expect(button.textContent).toContain('安装');
    expect(button.closest('.setting-row')?.textContent).toContain('最新版本');
  });
});

describe('[agents-management/desktop-page-default-only-installed] 默认 Agent 操作', () => {
  it('未安装 Agent 不显示设为默认按钮', async () => {
    const unavailable = {
      ...fakeAgent,
      id: 'claude',
      name: 'Claude Code',
      installed: false,
      version: '',
      executablePath: '',
    };
    const daemon = createFakeDaemon({ agents: [fakeAgent, unavailable] });
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-agents'));
    await screen.findByTestId('agent-item-claude');
    fireEvent.click(screen.getByTestId('agent-item-claude'));
    await screen.findByTestId('install-claude');
    expect(screen.queryByTestId('make-default-claude')).toBeNull();

    fireEvent.click(screen.getByTestId('agent-item-fake-agent'));
    expect(await screen.findByTestId('make-default-fake-agent')).toBeTruthy();
  });
});

describe('[agents-management/desktop-page-install-busy] 安装进行中', () => {
  it('显示旋转进度与阶段文案，按钮禁用且重复点击不重复调用', async () => {
    const unavailable = {
      ...fakeAgent,
      id: 'claude',
      name: 'Claude Code',
      installed: false,
      version: '',
      executablePath: '',
    };
    const agentList = [fakeAgent, unavailable];
    const daemon = createFakeDaemon({ agents: agentList });
    let resolveInstall: (value: unknown) => void = () => undefined;
    (
      daemon.client.installAgent as unknown as {
        mockImplementation(fn: () => Promise<unknown>): void;
      }
    ).mockImplementation(
      () =>
        new Promise<unknown>((resolve) => {
          resolveInstall = resolve;
        }),
    );
    let resolveDetect: (value: unknown) => void = () => undefined;
    let detectCalls = 0;
    (
      daemon.client.detectAgents as unknown as {
        mockImplementation(fn: () => Promise<unknown>): void;
      }
    ).mockImplementation(() => {
      detectCalls += 1;
      if (detectCalls === 1) return Promise.resolve({ agents: agentList });
      return new Promise<unknown>((resolve) => {
        resolveDetect = resolve;
      });
    });
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-agents'));
    await screen.findByTestId('agent-item-claude');
    expect(screen.queryByTestId('install-claude')).toBeNull();
    fireEvent.click(screen.getByTestId('agent-item-claude'));
    const button = (await screen.findByTestId('install-claude')) as HTMLButtonElement;
    fireEvent.click(button);
    await waitFor(() => expect(button.textContent).toContain('安装中'));
    expect(button.disabled).toBe(true);
    expect(screen.getByTestId('agent-progress-spinner')).toBeTruthy();
    expect(screen.getByTestId('agent-progress').textContent).toContain('正在安装 Claude Code');
    fireEvent.click(button);
    expect(daemon.client.installAgent).toHaveBeenCalledTimes(1);

    resolveInstall({ agent: unavailable });
    await waitFor(() =>
      expect(screen.getByTestId('agent-progress').textContent).toContain('正在校验安装结果'),
    );
    resolveDetect({ agents: agentList });
    await screen.findByTestId('toast');
  });
});

describe('[agents-management/desktop-page-upgrade-busy] 升级进行中', () => {
  it('显示旋转进度与阶段文案，按钮禁用且重复点击不重复调用', async () => {
    const upgradeable = {
      ...fakeAgent,
      id: 'claude',
      name: 'Claude Code',
      latestVersion: '2.0.0',
      updateAvailable: true,
    };
    const daemon = createFakeDaemon({ agents: [upgradeable] });
    let resolveUpgrade: (value: unknown) => void = () => undefined;
    (
      daemon.client.upgradeAgent as unknown as {
        mockImplementation(fn: () => Promise<unknown>): void;
      }
    ).mockImplementation(
      () =>
        new Promise<unknown>((resolve) => {
          resolveUpgrade = resolve;
        }),
    );
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-agents'));
    const button = (await screen.findByTestId('upgrade-claude')) as HTMLButtonElement;
    fireEvent.click(button);
    await waitFor(() => expect(button.textContent).toContain('升级中'));
    expect(button.disabled).toBe(true);
    expect(screen.getByTestId('agent-progress-spinner')).toBeTruthy();
    expect(screen.getByTestId('agent-progress').textContent).toContain('正在升级 Claude Code');
    fireEvent.click(button);
    expect(daemon.client.upgradeAgent).toHaveBeenCalledTimes(1);
    resolveUpgrade({ agent: upgradeable });
    await screen.findByTestId('toast');
  });
});

describe('[agents-management/desktop-page-install-queue] 安装排队', () => {
  it('一个安装进行中时可以排队安装另一个 Agent', async () => {
    const claude = {
      ...fakeAgent,
      id: 'claude',
      name: 'Claude Code',
      installed: false,
      version: '',
      executablePath: '',
    };
    const gemini = {
      ...fakeAgent,
      id: 'gemini',
      name: 'Gemini CLI',
      installed: false,
      version: '',
      executablePath: '',
    };
    const agentList = [fakeAgent, claude, gemini];
    const daemon = createFakeDaemon({ agents: agentList });
    const resolvers: Array<(value: unknown) => void> = [];
    (
      daemon.client.installAgent as unknown as {
        mockImplementation(fn: () => Promise<unknown>): void;
      }
    ).mockImplementation(
      () =>
        new Promise<unknown>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-agents'));
    await screen.findByTestId('agent-item-claude');
    fireEvent.click(screen.getByTestId('agent-item-claude'));
    const claudeButton = (await screen.findByTestId('install-claude')) as HTMLButtonElement;
    fireEvent.click(claudeButton);
    await waitFor(() => expect(claudeButton.textContent).toContain('安装中'));
    expect(daemon.client.installAgent).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('agent-item-gemini'));
    const geminiButton = (await screen.findByTestId('install-gemini')) as HTMLButtonElement;
    expect(geminiButton.disabled).toBe(false);
    fireEvent.click(geminiButton);
    await waitFor(() => expect(geminiButton.textContent).toContain('排队中'));
    expect(geminiButton.disabled).toBe(true);
    expect(screen.getByTestId('agent-progress').textContent).toContain(
      '已排队，等待安装 Gemini CLI',
    );
    expect(daemon.client.installAgent).toHaveBeenCalledTimes(1);

    resolvers[0]?.({ agent: claude });
    await waitFor(() => expect(daemon.client.installAgent).toHaveBeenCalledTimes(2));
    expect(daemon.client.installAgent).toHaveBeenLastCalledWith({ agentId: 'gemini' });
    await waitFor(() => expect(geminiButton.textContent).toContain('安装中'));

    resolvers[1]?.({ agent: gemini });
    await waitFor(() => expect(screen.queryByTestId('agent-progress')).toBeNull());
  });
});

describe('[agents-management/desktop-page-reinstall-unknown] 版本未知重新安装', () => {
  it('显示重新安装而非升级，重装中禁用并显示阶段文案', async () => {
    const broken = {
      ...fakeAgent,
      id: 'claude',
      name: 'Claude Code',
      version: '',
      latestVersion: '2.0.0',
      updateAvailable: false,
    };
    const agentList = [broken];
    const daemon = createFakeDaemon({ agents: agentList });
    let resolveInstall: (value: unknown) => void = () => undefined;
    (
      daemon.client.installAgent as unknown as {
        mockImplementation(fn: () => Promise<unknown>): void;
      }
    ).mockImplementation(
      () =>
        new Promise<unknown>((resolve) => {
          resolveInstall = resolve;
        }),
    );
    let resolveDetect: (value: unknown) => void = () => undefined;
    let detectCalls = 0;
    (
      daemon.client.detectAgents as unknown as {
        mockImplementation(fn: () => Promise<unknown>): void;
      }
    ).mockImplementation(() => {
      detectCalls += 1;
      if (detectCalls === 1) return Promise.resolve({ agents: agentList });
      return new Promise<unknown>((resolve) => {
        resolveDetect = resolve;
      });
    });
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-agents'));
    await screen.findByTestId('agent-item-claude');
    fireEvent.click(screen.getByTestId('agent-item-claude'));
    const button = (await screen.findByTestId('reinstall-claude')) as HTMLButtonElement;
    expect(button.textContent).toContain('重新安装');
    expect(screen.queryByTestId('upgrade-claude')).toBeNull();

    fireEvent.click(button);
    await waitFor(() => expect(button.textContent).toContain('重装中'));
    expect(button.disabled).toBe(true);
    expect(screen.getByTestId('agent-progress-spinner')).toBeTruthy();
    expect(screen.getByTestId('agent-progress').textContent).toContain(
      '正在重新安装 Claude Code',
    );
    fireEvent.click(button);
    expect(daemon.client.installAgent).toHaveBeenCalledTimes(1);
    expect(daemon.client.installAgent).toHaveBeenCalledWith({ agentId: 'claude' });
    expect(daemon.client.upgradeAgent).not.toHaveBeenCalled();

    resolveInstall({ agent: broken });
    await waitFor(() =>
      expect(screen.getByTestId('agent-progress').textContent).toContain('正在校验重装结果'),
    );
    resolveDetect({ agents: agentList });
    const toast = await screen.findByTestId('toast');
    expect(toast.textContent).toContain('已重新安装 claude');
  });
});

describe('[desktop-chat/agent-selector-installed-only] 会话页 Agent 下拉', () => {
  it('只列出已安装 Agent', async () => {
    const unavailable = {
      ...fakeAgent,
      id: 'claude',
      name: 'Claude Code',
      installed: false,
      version: '',
      executablePath: '',
    };
    const daemon = createFakeDaemon({ agents: [fakeAgent, unavailable] });
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await createSessionViaNewChat();
    const select = (await screen.findByTestId('agent-select')) as HTMLSelectElement;
    const labels = Array.from(select.options).map((option) => option.textContent ?? '');
    expect(labels).toContain('Fake Agent');
    expect(labels).not.toContain('Claude Code');
  });
});
