import { describe, expect, it, vi } from 'vitest';
import type { SessionManager } from '../sessions/index.js';
import { DaemonError } from '../errors.js';
import {
  createProjectSession,
  createSession,
  setSessionMode,
  setSessionModel,
  startTurn,
} from './index.js';

function managerStub() {
  return {
    createSession: vi.fn(async (agentId: string) => ({ id: 's1', agentId })),
    startTurn: vi.fn(async () => ({
      turn: { id: 't1' },
      resolution: { snapshot: {} },
    })),
    getSession: vi.fn(() => ({ id: 's1' })),
    listAgentIds: vi.fn(() => ['a', 'default-agent']),
    resolveProjectSessionLaunch: vi.fn(async () => ({})),
    recordProjectSessionChoice: vi.fn(),
    setSessionModel: vi.fn(async () => ({
      effectiveAt: 'next_turn',
      strategy: 'none',
      effortAdjusted: false,
    })),
    setSessionMode: vi.fn(async () => ({ effectiveAt: 'next_turn', strategy: 'none' })),
    attachments: {
      append: vi.fn(async () => 3),
      begin: vi.fn(async () => ({ uploadId: 'u1' })),
      commit: vi.fn(async () => ({ id: 'a1' })),
      abort: vi.fn(async () => undefined),
      sessionIdForUpload: vi.fn(async () => 's1'),
    },
  } as unknown as SessionManager;
}

describe('[daemon-commands/session] 共享会话命令', () => {
  it('未指定 agent 时使用默认 Agent', async () => {
    const manager = managerStub();
    const session = await createSession(
      {
        manager,
        features: {
          agentManager: { defaultAgentId: () => 'default-agent' },
          projects: {
            prepareSessionWorkspace: vi.fn(),
            resolveWorkspaceBaseline: vi.fn(async () => null),
            getProject: vi.fn(async () => ({}) as never),
          },
        },
      },
      {},
    );
    expect(session).toMatchObject({ id: 's1', agentId: 'default-agent' });
  });

  it('没有默认 Agent 时拒绝创建', async () => {
    const manager = managerStub();
    await expect(createSession({ manager }, {})).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'agent is required',
    });
  });

  it('透传 model/effort/mode 与项目归属', async () => {
    const manager = managerStub();
    await createSession(
      { manager, features: { agentManager: { defaultAgentId: () => 'a' }, projects: {} as never } },
      {
        model: { providerId: 'p', modelId: 'm' },
        effort: 'high',
        mode: 'plan',
        project: { projectId: 'proj', projectPath: '/tmp/proj' },
      },
    );
    expect(manager.createSession).toHaveBeenCalledWith(
      'a',
      { providerId: 'p', modelId: 'm' },
      'high',
      { projectId: 'proj', projectPath: '/tmp/proj' },
      'plan',
    );
  });
});

describe('[daemon-commands/project] 共享项目会话命令', () => {
  it('缺少项目服务时返回 internal', async () => {
    await expect(
      createProjectSession({ manager: managerStub() }, { projectId: 'p1' }),
    ).rejects.toBeInstanceOf(DaemonError);
  });

  it('从工作区创建会话并应用默认 Agent', async () => {
    const manager = managerStub();
    const prepareSessionWorkspace = vi.fn(async () => ({
      projectId: 'p1',
      projectPath: '/tmp/p1',
    }));
    await createProjectSession(
      {
        manager,
        features: {
          agentManager: { defaultAgentId: () => 'default-agent' },
          projects: {
            prepareSessionWorkspace,
            resolveWorkspaceBaseline: vi.fn(async () => null),
            getProject: vi.fn(async () => ({}) as never),
          },
        },
      },
      { projectId: 'p1', baseBranch: 'main' },
    );
    expect(prepareSessionWorkspace).toHaveBeenCalledWith('p1', { baseBranch: 'main' });
    expect(manager.createSession).toHaveBeenCalledWith(
      'default-agent',
      undefined,
      undefined,
      { projectId: 'p1', projectPath: '/tmp/p1' },
      undefined,
    );
  });
});

describe('[daemon-commands/turn] 共享 turn 命令', () => {
  it('手机路径要求非空输入或附件', () => {
    expect(() =>
      startTurn(managerStub(), {
        sessionId: 's1',
        clientTurnId: 'c1',
        input: '   ',
        attachmentIds: [],
        requireInput: true,
      }),
    ).toThrow('missing param: input');
  });

  it('有附件时允许空文本', async () => {
    const manager = managerStub();
    await startTurn(manager, {
      sessionId: 's1',
      clientTurnId: 'c1',
      input: '',
      attachmentIds: ['a1'],
      requireInput: true,
    });
    expect(manager.startTurn).toHaveBeenCalledWith(
      's1',
      'c1',
      '',
      undefined,
      undefined,
      ['a1'],
    );
  });
});

describe('[daemon-commands/model-mode] 共享模型与模式校验', () => {
  it('模型与 effort 必须同时提供', () => {
    expect(() => setSessionModel(managerStub(), 's1', undefined, 'high', 'r1')).toThrow(
      'model and effort are required',
    );
  });

  it('模式不能为空', () => {
    expect(() => setSessionMode(managerStub(), 's1', '')).toThrow('mode is required');
  });
});
