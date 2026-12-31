import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SessionGitState } from '@agentgo/proto/daemon';
import type { Session } from '@agentgo/client/daemon';
import { App } from './App.js';
import { ProjectsPage } from './projects/ProjectsPage.js';
import {
  MemoryStorage,
  createFakeDaemon,
  desktopSettings,
  fakeProject,
  fakeSession,
} from './test-utils.js';

function sessionWith(
  id: string,
  state: SessionGitState,
  counts: { changeCount?: number; commitCount?: number } = {},
): Session {
  return {
    ...fakeSession,
    id,
    title: id,
    gitBranch: 'dev',
    gitStatus: {
      state,
      branch: 'dev',
      changeCount: counts.changeCount ?? 0,
      commitCount: counts.commitCount ?? 0,
    },
  } as unknown as Session;
}

function renderSessions(sessions: Session[]): void {
  const daemon = createFakeDaemon({ sessions });
  render(
    <App
      daemonClient={daemon.client}
      initialSettings={desktopSettings()}
      storage={new MemoryStorage()}
    />,
  );
}

describe('[desktop-chat/session-git-dot] 会话列表 Git 分支状态', () => {
  it('未提交与未合并分别给分支名渲染对应背景，且没有常驻可见状态文字', async () => {
    renderSessions([
      sessionWith('session-uncommitted', SessionGitState.UNCOMMITTED, {
        changeCount: 3,
      }),
      sessionWith('session-unmerged', SessionGitState.UNMERGED, {
        commitCount: 2,
      }),
    ]);
    const uncommitted = await screen.findByTestId('session-branch-session-uncommitted');
    expect(uncommitted.className).toContain('has-git-status');
    expect(uncommitted.className).toContain('is-uncommitted');
    expect(uncommitted.getAttribute('title')).toBe('未提交 · 3 项变更');
    expect(uncommitted.textContent).toContain('dev');
    expect(uncommitted.querySelector('.sr-only')?.textContent).toContain('未提交 · 3 项变更');
    expect(screen.queryByTestId('git-status-session-uncommitted')).toBeNull();

    const unmerged = screen.getByTestId('session-branch-session-unmerged');
    expect(unmerged.className).toContain('has-git-status');
    expect(unmerged.className).toContain('is-unmerged');
    expect(unmerged.className).not.toContain('is-uncommitted');
    expect(unmerged.getAttribute('title')).toBe(
      '未合并 · 分支 dev 有 2 个提交未合入其他分支',
    );
  });
});

describe('[desktop-chat/session-git-dot-absent] 无状态不加分支背景', () => {
  it('缺少 gitStatus 时分支名保持普通文本', async () => {
    renderSessions([
      { ...fakeSession, id: 'session-clean', title: 'session-clean', gitBranch: 'dev' } as Session,
    ]);
    const branch = await screen.findByTestId('session-branch-session-clean');
    expect(branch.className).not.toContain('has-git-status');
    expect(branch.getAttribute('title')).toBe('dev');
    expect(screen.queryByTestId('git-status-session-clean')).toBeNull();
  });
});

describe('[desktop-chat/session-git-dot-project-page] 项目页会话行', () => {
  it('分支名按 Git 状态显示背景，执行状态由分组标题表达', () => {
    render(
      <ProjectsPage
        project={fakeProject}
        projectTab="sessions"
        projectSessions={[
          sessionWith('session-project', SessionGitState.UNCOMMITTED, { changeCount: 1 }),
        ]}
        projectBranches={[]}
        projectWorktrees={[]}
        sessionDialogDisabled={false}
        importDisabled={false}
        onSelectTab={() => undefined}
        sessionMenu={null}
        onOpenSession={() => undefined}
        onOpenSessionMenu={() => undefined}
        onOpenSessionDialog={() => undefined}
        onImportSessions={() => undefined}
        agentName={() => 'Fake Agent'}
      />,
    );
    const row = screen.getByTestId('project-session-session-project');
    const branch = row.querySelector('.session-branch');
    expect(branch?.className).toContain('has-git-status');
    expect(branch?.className).toContain('is-uncommitted');
    expect(row.querySelector('[data-testid="git-status-session-project"]')).toBeNull();
    expect(row.textContent).not.toContain('已完成');
    expect(document.querySelector('.group-label')?.textContent).toContain('已完成');
  });
});
