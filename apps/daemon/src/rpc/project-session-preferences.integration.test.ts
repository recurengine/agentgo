import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  EffortLevel,
  ProjectSessionPreferenceField,
} from '@agentgo/proto/daemon';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';

const daemons: TestDaemon[] = [];
const paths: string[] = [];
const execFileAsync = promisify(execFile);

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
  await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function daemon(): Promise<TestDaemon> {
  const instance = await startTestDaemon();
  daemons.push(instance);
  return instance;
}

async function project(testDaemon: TestDaemon): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'agentgo-prefs-'));
  paths.push(path);
  const added = await testDaemon.client.addProject({ path });
  const id = added.project?.id;
  if (id === undefined) throw new Error('project missing');
  return id;
}

async function gitProject(testDaemon: TestDaemon): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'agentgo-prefs-git-'));
  paths.push(path);
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: path });
  await execFileAsync('git', ['config', 'user.email', 'e2e@example.com'], { cwd: path });
  await execFileAsync('git', ['config', 'user.name', 'E2E'], { cwd: path });
  await writeFile(join(path, 'README.md'), '# project\n');
  await execFileAsync('git', ['add', '.'], { cwd: path });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: path });
  const added = await testDaemon.client.addProject({ path });
  const id = added.project?.id;
  if (id === undefined) throw new Error('project missing');
  return id;
}

describe('[session-preferences] 项目会话默认与上次选择', () => {
  it('创建时应用项目默认，清空后逐项回退到上次显式选择', async () => {
    const testDaemon = await daemon();
    const projectId = await project(testDaemon);

    await testDaemon.client.setProjectSessionDefault({
      projectId,
      field: ProjectSessionPreferenceField.PROVIDER,
      value: { agentId: '', mode: '', providerId: 'fake', effort: EffortLevel.UNSPECIFIED },
    });
    await testDaemon.client.setProjectSessionDefault({
      projectId,
      field: ProjectSessionPreferenceField.MODEL,
      value: {
        agentId: '',
        mode: '',
        providerId: '',
        model: { providerId: 'fake', modelId: 'fake-model-b' },
        effort: EffortLevel.UNSPECIFIED,
      },
    });
    await testDaemon.client.setProjectSessionDefault({
      projectId,
      field: ProjectSessionPreferenceField.EFFORT,
      value: { agentId: '', mode: '', providerId: '', effort: EffortLevel.HIGH },
    });

    const quick = await testDaemon.client.getProjectSessionPreferences({
      projectId,
      skipResolved: true,
    });
    expect(quick.preferences?.defaults?.model?.modelId).toBe('fake-model-b');
    expect(quick.preferences?.resolved?.agentId).toBe('');

    const loaded = await testDaemon.client.getProjectSessionPreferences({ projectId });
    expect(loaded.preferences?.defaults?.model?.modelId).toBe('fake-model-b');
    expect(loaded.preferences?.defaults?.effort).toBe(EffortLevel.HIGH);

    const first = await testDaemon.client.createProjectSession({
      projectId,
      baseBranch: '',
      newBranch: '',
      worktreeName: '',
      agentId: 'fake-agent',
      effort: EffortLevel.UNSPECIFIED,
      mode: '',
      rememberAgent: false,
    });
    const firstId = first.session?.id;
    expect(firstId).toBeDefined();
    if (firstId === undefined) return;
    expect(first.session?.desiredModel?.modelId).toBe('fake-model-b');
    expect(first.session?.desiredEffort).toBe(EffortLevel.HIGH);

    await testDaemon.client.setSessionModel({
      sessionId: firstId,
      model: { providerId: 'fake', modelId: 'fake-model-a' },
      effort: EffortLevel.MEDIUM,
      clientRequestId: 'prefs-auto-model',
    });
    const afterAuto = await testDaemon.client.getProjectSessionPreferences({ projectId });
    expect(afterAuto.preferences?.lastUsed?.model).toBeUndefined();

    // 切换模型只记录模型，不把裁剪后的 effort 当成显式选择。
    await testDaemon.client.setSessionModel({
      sessionId: firstId,
      model: { providerId: 'fake', modelId: 'fake-model-a' },
      effort: EffortLevel.MEDIUM,
      clientRequestId: 'prefs-model-a',
      rememberModel: true,
      rememberEffort: false,
    });

    await testDaemon.client.setProjectSessionDefault({
      projectId,
      field: ProjectSessionPreferenceField.MODEL,
      value: { agentId: '', mode: '', providerId: '', effort: EffortLevel.UNSPECIFIED },
    });
    await testDaemon.client.setProjectSessionDefault({
      projectId,
      field: ProjectSessionPreferenceField.EFFORT,
      value: { agentId: '', mode: '', providerId: '', effort: EffortLevel.UNSPECIFIED },
    });

    const second = await testDaemon.client.createProjectSession({
      projectId,
      baseBranch: '',
      newBranch: '',
      worktreeName: '',
      agentId: 'fake-agent',
      effort: EffortLevel.UNSPECIFIED,
      mode: '',
      rememberAgent: false,
    });
    expect(second.session?.desiredModel?.modelId).toBe('fake-model-a');
    expect(second.session?.desiredEffort).toBe(EffortLevel.MEDIUM);

    const secondId = second.session?.id;
    if (secondId === undefined) return;
    await testDaemon.client.setSessionModel({
      sessionId: secondId,
      model: { providerId: 'fake', modelId: 'fake-model-a' },
      effort: EffortLevel.HIGH,
      clientRequestId: 'prefs-effort-high',
      rememberModel: false,
      rememberEffort: true,
    });

    const third = await testDaemon.client.createProjectSession({
      projectId,
      baseBranch: '',
      newBranch: '',
      worktreeName: '',
      agentId: 'fake-agent',
      effort: EffortLevel.UNSPECIFIED,
      mode: '',
      rememberAgent: false,
    });
    expect(third.session?.desiredModel?.modelId).toBe('fake-model-a');
    expect(third.session?.desiredEffort).toBe(EffortLevel.HIGH);

    const last = await testDaemon.client.getProjectSessionPreferences({ projectId });
    expect(last.preferences?.lastUsed?.model?.modelId).toBe('fake-model-a');
    expect(last.preferences?.lastUsed?.effort).toBe(EffortLevel.HIGH);
  });

  it('同步创建 Worktree 保存 false，显式选择在创建成功后记录', async () => {
    const testDaemon = await daemon();
    const projectId = await gitProject(testDaemon);
    const empty = {
      agentId: '',
      mode: '',
      providerId: '',
      effort: EffortLevel.UNSPECIFIED,
    };

    await testDaemon.client.setProjectSessionDefault({
      projectId,
      field: ProjectSessionPreferenceField.SYNC_WORKTREE,
      value: { ...empty, syncWorktree: false },
    });
    const stored = await testDaemon.client.getProjectSessionPreferences({
      projectId,
      skipResolved: true,
    });
    expect(stored.preferences?.defaults?.syncWorktree).toBe(false);

    await testDaemon.client.createProjectSession({
      projectId,
      baseBranch: 'main',
      newBranch: 'feature/sync',
      worktreeName: '',
      agentId: 'fake-agent',
      effort: EffortLevel.UNSPECIFIED,
      mode: '',
      rememberAgent: false,
      syncWorktree: false,
      rememberSyncWorktree: true,
    });
    const recorded = await testDaemon.client.getProjectSessionPreferences({
      projectId,
      skipResolved: true,
    });
    expect(recorded.preferences?.lastUsed?.syncWorktree).toBe(false);

    await testDaemon.client.setProjectSessionDefault({
      projectId,
      field: ProjectSessionPreferenceField.SYNC_WORKTREE,
      value: empty,
    });
    const resolved = await testDaemon.client.getProjectSessionPreferences({ projectId });
    expect(resolved.preferences?.defaults?.syncWorktree).toBeUndefined();
    expect(resolved.preferences?.resolved?.syncWorktree).toBe(false);
  });
});
