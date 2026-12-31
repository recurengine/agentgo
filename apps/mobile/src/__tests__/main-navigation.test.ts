import {
  canGoBack,
  initialMainNav,
  isTabRoot,
  openAgent,
  openAgents,
  openProject,
  openProvider,
  openSession,
  openSettingsSection,
  popMainNav,
  sessionHeaderFromSession,
  switchTab,
} from '../navigation';

describe('[mobile-workspace/bottom-nav-tab-switch] 主路由纯函数', () => {
  it('默认会话列表；有会话时进入会话详情', () => {
    expect(initialMainNav()).toMatchObject({
      tab: 'sessions',
      routes: { sessions: { kind: 'list' } },
    });
    const restored = initialMainNav('session-1');
    expect(restored.routes.sessions).toEqual({
      kind: 'session',
      sessionId: 'session-1',
    });
    expect(isTabRoot(restored)).toBe(false);
    expect(canGoBack(restored)).toBe(true);
  });

  it('切换 tab 回到目标 tab 的一级页面', () => {
    const nav = switchTab(initialMainNav('session-1'), 'projects');
    expect(nav.tab).toBe('projects');
    expect(nav.routes.projects).toEqual({ kind: 'list' });
    expect(switchTab(nav, 'projects')).toBe(nav);
  });

  it('项目、供应商、设置与 Agent 的层级返回', () => {
    let nav = openProject(initialMainNav(), 'p1', 'Demo');
    expect(nav.tab).toBe('projects');
    expect(nav.routes.projects).toEqual({
      kind: 'project',
      projectId: 'p1',
      projectName: 'Demo',
    });
    nav = popMainNav(nav);
    expect(nav.routes.projects).toEqual({ kind: 'list' });

    let models = openProvider(initialMainNav(), 'anthropic', 'Anthropic');
    expect(models.tab).toBe('models');
    expect(models.routes.models).toEqual({
      kind: 'provider',
      providerId: 'anthropic',
      providerName: 'Anthropic',
    });
    models = popMainNav(models);
    expect(models.routes.models).toEqual({ kind: 'list' });

    let settings = openSettingsSection(initialMainNav(), 'storage');
    expect(settings.tab).toBe('settings');
    expect(settings.routes.settings).toEqual({ kind: 'section', section: 'storage' });
    settings = popMainNav(settings);
    expect(settings.routes.settings).toEqual({ kind: 'list' });

    let agents = openAgents(initialMainNav());
    expect(agents.routes.settings).toEqual({ kind: 'agents' });
    agents = openAgent(agents, 'claude', 'Claude Code');
    expect(agents.routes.settings).toEqual({
      kind: 'agent',
      agentId: 'claude',
      agentName: 'Claude Code',
    });
    agents = popMainNav(agents);
    expect(agents.routes.settings).toEqual({ kind: 'agents' });
    agents = popMainNav(agents);
    expect(agents.routes.settings).toEqual({ kind: 'list' });
  });

  it('打开会话切到会话 tab，根页面不可再返回', () => {
    const nav = openSession(initialMainNav(), 'session-1');
    expect(nav.tab).toBe('sessions');
    expect(nav.routes.sessions).toEqual({ kind: 'session', sessionId: 'session-1' });
    const root = popMainNav(nav);
    expect(root.routes.sessions).toEqual({ kind: 'list' });
    expect(canGoBack(root)).toBe(false);
    expect(popMainNav(root)).toBe(root);
  });
});

describe('[mobile-workspace/session-header-seed] 会话头部快照导航透传', () => {
  it('openSession 保留传入的头部快照，未传入时不产生多余字段', () => {
    const header = { title: 'Demo', projectId: 'p1', projectName: 'Project One' };
    const withHeader = openSession(initialMainNav(), 'session-1', header);
    expect(withHeader.routes.sessions).toEqual({
      kind: 'session',
      sessionId: 'session-1',
      header,
    });
    const withoutHeader = openSession(initialMainNav(), 'session-1');
    expect(withoutHeader.routes.sessions).toEqual({ kind: 'session', sessionId: 'session-1' });
  });

  it('sessionHeaderFromSession 携带标题、项目 ID 与非空项目名', () => {
    expect(
      sessionHeaderFromSession({ title: 'Demo', projectId: 'p1' }, 'Project One'),
    ).toEqual({ title: 'Demo', projectId: 'p1', projectName: 'Project One' });
    expect(sessionHeaderFromSession({ title: '' })).toEqual({ title: '' });
  });
});
