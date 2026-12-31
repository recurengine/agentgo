import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { renderWithRelay } from '../../../testing/render.js';
import type { MobileRelayClient, MobileRelayOptions } from '../../../platform/relay';
import { SessionCache } from '../../../platform/session-cache';
import { MemorySessionCacheStore } from '../../../platform/session-cache';
import { catalogCacheKeys } from '../../../platform/catalog-cache';
import { ProjectListScreen } from '../ProjectListScreen';

const relayOptions = {
  serverUrl: 'http://127.0.0.1:1',
  computerId: 'c1',
  getAccessToken: async () => 'token',
  deviceId: 'd1',
  pairingKey: 'pairing-key',
};

const project = {
  id: 'project-1',
  name: 'Demo',
  path: '/demo',
  currentBranch: 'main',
  isGit: true,
  sessionCount: 3,
  branchCount: 2,
  worktreeCount: 1,
};

function fakeRelay(listProjects: () => Promise<unknown>): MobileRelayClient {
  return {
    connect: jest.fn(async () => undefined),
    request: jest.fn(async (method: string) => {
      if (method === 'list_projects') return listProjects();
      return {};
    }),
    close: jest.fn(),
  } as unknown as MobileRelayClient;
}

const createRelay = (listProjects: () => Promise<unknown>) =>
  (_options: MobileRelayOptions) => fakeRelay(listProjects);

describe('[mobile-workspace/projects-list-detail] 项目一级列表', () => {
  it('展示真实项目并回调所点项目', async () => {
    const onSelect = jest.fn();
    const view = await renderWithRelay(
      <ProjectListScreen
        relayOptions={relayOptions}
        createRelay={createRelay(async () => ({ projects: [project] }))}
        onSelect={onSelect}
        onChooseComputer={() => undefined}
      />,
    );

    await view.findByTestId('project-row-project-1');
    expect(view.queryByTestId('refresh-projects')).toBeNull();
    expect(view.getByText('Demo')).toBeTruthy();
    expect(view.getByText(/main · 3 个会话/)).toBeTruthy();
    await fireEvent.press(view.getByTestId('project-row-project-1'));
    expect(onSelect).toHaveBeenCalledWith(project);
  });

  it('下拉刷新重新请求项目列表', async () => {
    const listProjects = jest.fn(async () => ({ projects: [project] }));
    const view = await renderWithRelay(
      <ProjectListScreen
        relayOptions={relayOptions}
        createRelay={createRelay(listProjects)}
        onSelect={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );

    await view.findByTestId('project-row-project-1');
    await act(async () => {
      fireEvent(view.getByTestId('projects-refresh'), 'accessibilityTap');
    });
    await waitFor(() => expect(listProjects).toHaveBeenCalledTimes(2));
    expect(view.getByTestId('project-row-project-1')).toBeTruthy();
  });

  it('列表失败显示可诊断错误', async () => {
    const view = await renderWithRelay(
      <ProjectListScreen
        relayOptions={relayOptions}
        createRelay={createRelay(async () => {
          throw new Error('projects unavailable');
        })}
        onSelect={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );
    await waitFor(() =>
      expect(view.getByTestId('projects-error')).toHaveTextContent('操作失败，请重试'),
    );
    await fireEvent.press(view.getByTestId('projects-error-details'));
    expect(view.getByTestId('projects-error-detail')).toHaveTextContent(
      /projects unavailable/,
    );
  });

  it('[mobile-workspace/projects-cache-first] 缓存先行并在网络刷新期间上报 syncing', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profileKey = `${relayOptions.serverUrl}::${relayOptions.computerId}`;
    await cache.saveDocument(profileKey, catalogCacheKeys.projects, {
      projects: [{ ...project, id: 'cached-project', name: 'Cached' }],
    });
    let resolveList!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      resolveList = resolve;
    });
    const onSyncingChange = jest.fn();
    const view = await renderWithRelay(
      <ProjectListScreen
        relayOptions={relayOptions}
        cache={cache}
        createRelay={createRelay(() => pending)}
        onSelect={() => undefined}
        onChooseComputer={() => undefined}
        onSyncingChange={onSyncingChange}
      />,
    );

    await view.findByTestId('project-row-cached-project');
    expect(view.queryByTestId('projects-loading')).toBeNull();
    await waitFor(() => expect(onSyncingChange).toHaveBeenLastCalledWith(true));

    await act(async () => {
      resolveList({ projects: [project] });
    });
    await view.findByTestId('project-row-project-1');
    await waitFor(() => expect(onSyncingChange).toHaveBeenLastCalledWith(false));
    expect(
      await cache.loadDocument<{ projects: Array<{ id: string }> }>(
        profileKey,
        catalogCacheKeys.projects,
      ),
    ).toEqual({ projects: [project] });
  });

  it('[mobile-workspace/catalog-cache-success-only] 网络失败保留缓存', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profileKey = `${relayOptions.serverUrl}::${relayOptions.computerId}`;
    await cache.saveDocument(profileKey, catalogCacheKeys.projects, {
      projects: [{ ...project, id: 'cached-project', name: 'Cached' }],
    });
    const view = await renderWithRelay(
      <ProjectListScreen
        relayOptions={relayOptions}
        cache={cache}
        createRelay={createRelay(async () => {
          throw new Error('projects unavailable');
        })}
        onSelect={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );

    await view.findByTestId('project-row-cached-project');
    await waitFor(() =>
      expect(view.getByTestId('projects-error')).toHaveTextContent('操作失败，请重试'),
    );
    expect(view.getByTestId('project-row-cached-project')).toBeTruthy();
    expect(
      await cache.loadDocument<{ projects: Array<{ id: string }> }>(
        profileKey,
        catalogCacheKeys.projects,
      ),
    ).toEqual({ projects: [{ ...project, id: 'cached-project', name: 'Cached' }] });
  });

  it('无电脑时显示选择引导', async () => {
    const view = await renderWithRelay(
      <ProjectListScreen
        relayOptions={null}
        onSelect={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );
    expect(view.getByText(/请先选择一台已配对电脑/)).toBeTruthy();
  });
});
