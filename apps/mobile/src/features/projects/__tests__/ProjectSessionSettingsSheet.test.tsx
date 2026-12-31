import { fireEvent, render, waitFor } from '@testing-library/react-native';
import type { MobileAgent } from '@agentgo/core/mobile';
import { ProjectSessionSettingsPanel } from '../ProjectSessionSettingsSheet';

const project = {
  id: 'project-1',
  name: 'Demo',
  path: '/demo',
  currentBranch: 'main',
  isGit: true,
  sessionCount: 0,
  branchCount: 0,
  worktreeCount: 0,
};

const agent: MobileAgent = {
  id: 'claude',
  name: 'Claude Code',
  version: '1',
  inboundProtocol: 'anthropic',
  switchMode: 'restart',
  toolCalling: true,
  vision: true,
  reasoning: true,
  modelSwitch: true,
  installed: true,
  latestVersion: '',
  executablePath: '',
  loginStatus: 'authenticated',
  updateAvailable: false,
  isDefault: true,
  sessionCount: 0,
  modes: ['plan', 'default'],
};

describe('[session-preferences/mobile-settings] 项目会话配置', () => {
  it('展示项目默认并可单项清除为跟随上次选择', async () => {
    const saveDefault = jest.fn(async () => undefined);
    const view = await render(
      <ProjectSessionSettingsPanel
        project={project}
        agents={[agent]}
        loadPreferences={async () => ({
          defaults: {
            providerId: 'fake',
            model: { providerId: 'fake', modelId: 'm1' },
            syncWorktree: false,
          },
          lastUsed: {},
          resolved: { agentId: 'claude', model: { providerId: 'fake', modelId: 'm1' } },
        })}
        loadModels={async () => [
          {
            model: { providerId: 'fake', modelId: 'm1' },
            state: 'available',
            reasons: [],
            route: 'native',
            effectiveEffortLevels: ['low', 'medium'],
          },
        ]}
        saveDefault={saveDefault}
      />,
    );
    await waitFor(() => expect(view.getByTestId('project-settings-model')).toBeTruthy());
    expect(view.getByTestId('project-settings-syncWorktree')).toBeTruthy();
    expect(view.getByText('关闭')).toBeTruthy();
    fireEvent.press(view.getByTestId('project-settings-provider'));
    await waitFor(() => expect(view.getByTestId('project-settings-option-provider-0')).toBeTruthy());
    fireEvent.press(view.getByTestId('project-settings-option-provider-0'));
    await waitFor(() =>
      expect(saveDefault).toHaveBeenCalledWith('project-1', 'provider', null),
    );
  });
});
