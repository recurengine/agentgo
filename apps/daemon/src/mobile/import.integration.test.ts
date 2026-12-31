import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  NativeImportPayload,
  NativeImportProject,
  NativeSessionSource,
} from '@agentgo/provider';
import type { MobileRequest } from '@agentgo/core/mobile';
import type { MobileSession } from '@agentgo/core/mobile';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';

const CONN_ID = 'conn-import';
const daemons: TestDaemon[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function summary(id: string, updatedAt: number) {
  return {
    id,
    title: `标题 ${id}`,
    preview: `预览 ${id}`,
    createdAt: updatedAt - 1_000,
    updatedAt,
    lastUserMessageAt: updatedAt,
  };
}

class FakeSource implements NativeSessionSource {
  readonly agentId = 'codex';

  constructor(private readonly projects: NativeImportProject[]) {}

  async scan(): Promise<NativeImportProject[]> {
    return this.projects;
  }

  async read(projectKey: string, nativeSessionId: string): Promise<NativeImportPayload | null> {
    const project = this.projects.find((entry) => entry.key === projectKey);
    const session = project?.sessions.find((entry) => entry.id === nativeSessionId);
    if (project === undefined || session === undefined) return null;
    return {
      kind: 'codex-thread',
      nativeSessionId,
      workspacePath: project.path,
      storageRoot: '/native/root',
      provider: 'openai',
      title: session.title,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      lastUserMessageAt: session.lastUserMessageAt,
      lines: [
        {
          nativeSessionId,
          provider: 'openai',
          createdAt: session.createdAt,
          entry: {
            type: 'user',
            uuid: `u-${nativeSessionId}`,
            parentUuid: null,
            timestamp: new Date(session.createdAt).toISOString(),
            message: { role: 'user', content: '你好' },
          },
        },
      ],
    };
  }
}

let requestCounter = 0;
function request(method: MobileRequest['method'], params: Record<string, unknown> = {}): MobileRequest {
  requestCounter += 1;
  return { kind: 'request', id: `req-${requestCounter}`, method, params };
}

async function setup(): Promise<{ daemon: TestDaemon; sessions: ReturnType<typeof summary>[] }> {
  const bin = await mkdtemp(join(tmpdir(), 'agentgo-import-bin-'));
  dirs.push(bin);
  for (const binary of ['claude', 'codex']) {
    const path = join(bin, binary);
    await writeFile(path, '#!/bin/sh\necho "1.0.0"\n');
    await chmod(path, 0o755);
  }
  const sessions = Array.from({ length: 22 }, (_, index) =>
    summary(`m-${String(index).padStart(2, '0')}`, 1_767_225_600_000 + index),
  );
  const projectPath = await mkdtemp(join(tmpdir(), 'agentgo-import-mobile-'));
  dirs.push(projectPath);
  const source = new FakeSource([
    {
      key: 'mobile-project',
      path: projectPath,
      name: 'mobile',
      updatedAt: sessions[0]?.updatedAt ?? 0,
      sessions,
    },
  ]);
  const daemon = await startTestDaemon({
    importSources: { codex: source },
    env: { PATH: `${bin}:${process.env.PATH ?? ''}` },
  });
  daemons.push(daemon);
  return { daemon, sessions };
}

describe('[agent-session-import/mobile-relay-paging] 移动端分步分页拉取与导入', () => {
  it('先拉 Agent，再分页拉项目与会话，最后导入', async () => {
    const { daemon, sessions } = await setup();
    const agents = (await daemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_import_agents'),
    )) as { agents: Array<{ id: string; importable: boolean }> };
    expect(agents.agents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'codex', importable: true }),
      ]),
    );

    const projectPage = (await daemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_import_projects', { agentId: 'codex', limit: 10 }),
    )) as { items: Array<{ key: string; sessionCount: number }>; hasMore: boolean };
    expect(projectPage.items).toEqual([
      expect.objectContaining({ key: 'mobile-project', sessionCount: 22 }),
    ]);
    expect(projectPage.hasMore).toBe(false);

    const first = (await daemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_import_sessions', {
        agentId: 'codex',
        projectKey: 'mobile-project',
        limit: 10,
      }),
    )) as { items: Array<{ id: string }>; hasMore: boolean; nextCursor?: string };
    expect(first.items).toHaveLength(10);
    expect(first.hasMore).toBe(true);
    const second = (await daemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_import_sessions', {
        agentId: 'codex',
        projectKey: 'mobile-project',
        limit: 10,
        cursor: first.nextCursor,
      }),
    )) as { items: Array<{ id: string }>; hasMore: boolean; nextCursor?: string };
    expect(second.items).toHaveLength(10);
    expect(second.hasMore).toBe(true);
    const third = (await daemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_import_sessions', {
        agentId: 'codex',
        projectKey: 'mobile-project',
        limit: 10,
        cursor: second.nextCursor,
      }),
    )) as { items: Array<{ id: string }>; hasMore: boolean };
    expect(third.items).toHaveLength(2);
    expect(third.hasMore).toBe(false);
    const ids = [...first.items, ...second.items, ...third.items].map((entry) => entry.id);
    expect(ids).toEqual(sessions.map((entry) => entry.id));

    const imported = (await daemon.handle.mobile.dispatch(
      CONN_ID,
      request('import_session', {
        agentId: 'codex',
        projectKey: 'mobile-project',
        nativeSessionId: 'm-00',
      }),
    )) as { session: MobileSession; created: boolean; projectId: string };
    expect(imported.created).toBe(true);
    expect(imported.session).toMatchObject({
      agentId: 'codex',
      title: '标题 m-00',
      status: 'completed',
    });
    expect(imported.projectId).not.toBe('');

    const allSessions = (await daemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_sessions'),
    )) as { sessions: MobileSession[] };
    expect(allSessions.sessions.map((session) => session.id)).toContain(imported.session.id);

    const listed = (await daemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_import_sessions', {
        agentId: 'codex',
        projectKey: 'mobile-project',
        limit: 10,
      }),
    )) as { items: Array<{ id: string; imported: boolean; importedSessionId: string }> };
    expect(listed.items.find((entry) => entry.id === 'm-00')).toMatchObject({
      imported: true,
      importedSessionId: imported.session.id,
    });

    const duplicate = (await daemon.handle.mobile.dispatch(
      CONN_ID,
      request('import_session', {
        agentId: 'codex',
        projectKey: 'mobile-project',
        nativeSessionId: 'm-00',
      }),
    )) as { created: boolean; session: MobileSession };
    expect(duplicate.created).toBe(false);
    expect(duplicate.session.id).toBe(imported.session.id);
  });

  it('未知来源返回可诊断错误', async () => {
    const { daemon } = await setup();
    await expect(
      daemon.handle.mobile.dispatch(CONN_ID, request('list_import_projects', { agentId: 'missing' })),
    ).rejects.toMatchObject({ code: 'invalid_argument' });
    await expect(
      daemon.handle.mobile.dispatch(
        CONN_ID,
        request('list_import_sessions', { agentId: 'codex', projectKey: 'missing' }),
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
  });
});
