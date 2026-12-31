import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVault } from '@agentgo/core/testing';
import type {
  AgentDescriptor,
  NativeImportPayload,
  NativeImportProject,
  NativeSessionSource,
} from '@agentgo/provider';
import { NativeImportError, ProviderRegistry } from '@agentgo/provider';
import { DaemonError } from '../errors.js';
import { ProjectRepository, ProjectService } from '../projects/index.js';
import {
  closeDatabase,
  NativeContextRepository,
  openDatabaseAt,
  type DaemonDatabase,
} from '../store/index.js';
import type { AgentManager } from '../agents/index.js';
import { SessionManager } from '../sessions/index.js';
import { NativeImportService } from './service.js';

const dirs: string[] = [];
const dbs: DaemonDatabase[] = [];
const managers: SessionManager[] = [];

afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.shutdown()));
  for (const db of dbs.splice(0)) closeDatabase(db);
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const DESCRIPTOR: AgentDescriptor = {
  id: 'claude',
  name: 'Claude Code',
  version: '1.0.0',
  provider: 'anthropic',
  inboundProtocol: 'anthropic_messages',
  switchMode: 'perTurn',
  capabilities: { toolCalling: true, vision: false, reasoning: false, modelSwitch: true },
  nativeContext: {
    supported: true,
    resume: true,
    export: 'structured',
    seed: 'native-jsonl',
    persistentHome: true,
  },
};

class FakeSource implements NativeSessionSource {
  readonly agentId = 'claude';
  readonly reads: Array<[string, string]> = [];
  failWith: NativeImportError | null = null;

  constructor(readonly projects: NativeImportProject[]) {}

  async scan(): Promise<NativeImportProject[]> {
    return this.projects;
  }

  async read(projectKey: string, nativeSessionId: string): Promise<NativeImportPayload | null> {
    this.reads.push([projectKey, nativeSessionId]);
    if (this.failWith !== null) throw this.failWith;
    const project = this.projects.find((entry) => entry.key === projectKey);
    const summary = project?.sessions.find((entry) => entry.id === nativeSessionId);
    if (project === undefined || summary === undefined) return null;
    const userUuid = `u-${nativeSessionId}`;
    return {
      kind: 'claude-jsonl',
      nativeSessionId,
      workspacePath: project.path,
      storageRoot: '/native/root',
      provider: 'anthropic',
      title: summary.title,
      createdAt: summary.createdAt,
      updatedAt: summary.updatedAt,
      lastUserMessageAt: summary.lastUserMessageAt,
      lines: [
        {
          nativeSessionId,
          provider: 'anthropic',
          createdAt: summary.createdAt,
          entry: {
            type: 'user',
            uuid: userUuid,
            parentUuid: null,
            timestamp: new Date(summary.createdAt).toISOString(),
            message: { role: 'user', content: `问题 ${nativeSessionId}` },
          },
        },
        {
          nativeSessionId,
          provider: 'anthropic',
          createdAt: summary.updatedAt,
          entry: {
            type: 'assistant',
            uuid: `a-${nativeSessionId}`,
            parentUuid: userUuid,
            timestamp: new Date(summary.updatedAt).toISOString(),
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: '回答' }],
            },
          },
        },
      ],
    };
  }
}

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

function project(key: string, path: string, sessions: ReturnType<typeof summary>[]): NativeImportProject {
  return {
    key,
    path,
    name: key,
    updatedAt: sessions[0]?.updatedAt ?? 0,
    sessions,
  };
}

async function setup() {
  const home = await mkdtemp(join(tmpdir(), 'agentgo-import-home-'));
  dirs.push(home);
  const nativeDir = await mkdtemp(join(tmpdir(), 'agentgo-import-native-'));
  dirs.push(nativeDir);
  const projectDir = await mkdtemp(join(tmpdir(), 'agentgo-import-project-'));
  dirs.push(projectDir);
  const db = openDatabaseAt(join(home, 'state.db'));
  dbs.push(db);
  const registry = new ProviderRegistry();
  registry.register(DESCRIPTOR, () => {
    throw new Error('adapter must not be constructed during import');
  });
  const manager = new SessionManager({ home, db, registry, vault: new MemoryVault() });
  managers.push(manager);
  const projects = new ProjectService({
    db,
    home,
    sessionCount: () => 0,
  });
  const sessionsA = Array.from({ length: 25 }, (_, index) =>
    summary(`s-${String(index).padStart(2, '0')}`, 1_767_225_600_000 + index),
  );
  const source = new FakeSource([
    project('project-a', projectDir, sessionsA),
    project('project-b', '/work/missing', [summary('b-1', 1_767_225_700_000)]),
  ]);
  const agentManager = {
    list: async () => [
      {
        id: 'claude',
        name: 'Claude Code',
        version: '1.0.0',
        installed: true,
      },
      {
        id: 'kimi',
        name: 'Kimi CLI',
        version: '0.0.1',
        installed: true,
      },
      {
        id: 'codex',
        name: 'Codex',
        version: '0.0.1',
        installed: false,
      },
    ],
  } as unknown as AgentManager;
  const service = new NativeImportService({
    agentManager,
    projects,
    sessions: manager,
    nativeContexts: new NativeContextRepository(db),
    sources: { claude: source },
    now: () => 1_767_226_000_000,
  });
  return { home, nativeDir, projectDir, db, manager, service, source, projects };
}

describe('[agent-session-import/pagination] 原生项目与会话分页', () => {
  it('按游标分页且游标不透明、非法游标被拒绝', async () => {
    const { service } = await setup();
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page += 1) {
      const result = await service.listSessions('claude', 'project-a', cursor, 10);
      seen.push(...result.items.map((entry) => entry.id));
      expect(result.items.length).toBeLessThanOrEqual(10);
      if (!result.hasMore) break;
      cursor = result.nextCursor;
    }
    expect(seen).toHaveLength(25);
    expect(new Set(seen).size).toBe(25);
    const first = await service.listSessions('claude', 'project-a', undefined, 10);
    expect(first.nextCursor).not.toBe('');
    await expect(
      service.listProjects('claude', 'not-a-cursor', 10),
    ).rejects.toMatchObject({ code: 'invalid_argument' });
  });

  it('时间戳在响应边界取整为整数', async () => {
    const { service, source, projectDir } = await setup();
    source.projects.push({
      key: 'project-frac',
      path: projectDir,
      name: 'frac',
      updatedAt: 1_767_225_600_000.75,
      sessions: [
        {
          id: 'f-1',
          title: '小数时间',
          preview: '',
          createdAt: 1_767_225_500_000.25,
          updatedAt: 1_767_225_600_000.75,
          lastUserMessageAt: 1_767_225_600_000.5,
        },
      ],
    });
    const projects = await service.listProjects('claude');
    expect(projects.items.find((entry) => entry.key === 'project-frac')?.updatedAt).toBe(
      1_767_225_600_000,
    );
    const sessions = await service.listSessions('claude', 'project-frac');
    expect(sessions.items[0]).toMatchObject({
      createdAt: 1_767_225_500_000,
      updatedAt: 1_767_225_600_000,
      lastUserMessageAt: 1_767_225_600_000,
    });
  });

  it('项目分页保留会话数量与可用性', async () => {
    const { service } = await setup();
    const page = await service.listProjects('claude', undefined, 10);
    expect(page.items.map((entry) => entry.key)).toEqual(['project-a', 'project-b']);
    expect(page.items[0]).toMatchObject({ sessionCount: 25, available: true });
    expect(page.items[1]).toMatchObject({ sessionCount: 1, available: false });
  });

  it('按已登记项目过滤原生项目并在分页前匹配', async () => {
    const { service, projects, projectDir, source } = await setup();
    const added = await projects.addProject(realpathSync(projectDir));
    source.projects.reverse();
    const matched = await service.listProjects('claude', undefined, 1, added.id);
    expect(matched.items.map((entry) => entry.key)).toEqual(['project-a']);
    const missing = await service.listProjects('claude', undefined, 10, 'unknown-project');
    expect(missing.items).toEqual([]);
    const all = await service.listProjects('claude', undefined, 1);
    expect(all.items.map((entry) => entry.key)).toEqual(['project-b']);
  });
});

describe('[agent-session-import/import-session] 导入历史并记录来源', () => {
  it('不会把内置文件处理项目根目录交给导入的会话', async () => {
    const { service, db, projectDir, source } = await setup();
    const path = join(realpathSync(projectDir), 'AgentGo', 'Inbox');
    await mkdir(path, { recursive: true });
    const id = new ProjectRepository(db).ensureFileInbox(path, Date.now());
    source.projects.push(project('inbox', path, [summary('f-1', 1_767_225_700_000)]));
    expect((await service.listProjects('claude', undefined, 10, id)).items).toEqual([]);
    await expect(service.importSession('claude', 'inbox', 'f-1')).rejects.toMatchObject({
      code: 'failed_precondition',
    });
  });

  it('写入完整历史、保留标题并记录来源而不绑定 resume', async () => {
    const { service, manager, db, projectDir } = await setup();
    const result = await service.importSession('claude', 'project-a', 's-00');
    expect(result.created).toBe(true);
    expect(result.projectId).not.toBe('');
    const session = manager.getSession(result.session.id);
    expect(session).toMatchObject({
      agentId: 'claude',
      status: 'completed',
      title: '标题 s-00',
      projectPath: realpathSync(projectDir),
    });
    const events = manager.listEvents(session.id, { limit: 100 }).events;
    expect(events.map((event) => event.type)).toEqual([
      'session.created',
      'user',
      'assistant',
    ]);
    const ledger = new NativeContextRepository(db).findByNativeSessionId(
      'claude',
      'native',
      's-00',
    );
    expect(ledger).toMatchObject({
      sessionId: session.id,
      state: 'empty',
      kind: 'claude-jsonl',
      sourceNativeSessionId: 's-00',
      workspacePath: projectDir,
    });
    expect(ledger?.nativeSessionId).toBeUndefined();
    expect(ledger?.coveredThroughSeq).toBe(0);
    const listed = await service.listSessions('claude', 'project-a');
    expect(listed.items.find((entry) => entry.id === 's-00')).toMatchObject({
      imported: true,
      importedSessionId: session.id,
    });
  });

  it('目录不存在时不登记项目但仍导入历史', async () => {
    const { service, manager } = await setup();
    const result = await service.importSession('claude', 'project-b', 'b-1');
    expect(result.projectId).toBe('');
    const session = manager.getSession(result.session.id);
    expect(session.projectId).toBeUndefined();
    expect(session.projectPath).toBeUndefined();
  });
});

describe('[agent-session-import/duplicate-import] 重复导入幂等', () => {
  it('第二次导入返回既有会话且不新增行', async () => {
    const { service, manager } = await setup();
    const first = await service.importSession('claude', 'project-a', 's-01');
    const second = await service.importSession('claude', 'project-a', 's-01');
    expect(second.created).toBe(false);
    expect(second.session.id).toBe(first.session.id);
    expect(manager.listSessions()).toHaveLength(1);
    const listed = await service.listSessions('claude', 'project-a');
    expect(listed.items.find((entry) => entry.id === 's-01')?.importedSessionId).toBe(
      first.session.id,
    );
  });
});

describe('[agent-session-import/duplicate-import-after-bind] 首次 turn 重绑后仍幂等', () => {
  it('按来源 id 与新的 native id 都命中同一会话', async () => {
    const { service, manager, db } = await setup();
    const first = await service.importSession('claude', 'project-a', 's-02');
    const contexts = new NativeContextRepository(db);
    const ledger = contexts.findByNativeSessionId('claude', 'native', 's-02');
    if (ledger === null) throw new Error('import ledger is missing');
    contexts.upsert({
      ...ledger,
      nativeSessionId: 'new-native-s-02',
      state: 'ready',
      coveredThroughSeq: 3,
    });

    expect(contexts.findByNativeSessionId('claude', 'native', 's-02')?.sessionId).toBe(
      first.session.id,
    );
    expect(
      contexts.findByNativeSessionId('claude', 'native', 'new-native-s-02')?.sessionId,
    ).toBe(first.session.id);

    const again = await service.importSession('claude', 'project-a', 's-02');
    expect(again.created).toBe(false);
    expect(again.session.id).toBe(first.session.id);
    expect(manager.listSessions()).toHaveLength(1);
    const listed = await service.listSessions('claude', 'project-a');
    expect(listed.items.find((entry) => entry.id === 's-02')).toMatchObject({
      imported: true,
      importedSessionId: first.session.id,
    });
  });
});

describe('[agent-session-import/delete-does-not-touch-native] 删除导入会话不影响原生文件', () => {
  it('删除只清理 AgentGo 数据', async () => {
    const { service, manager, nativeDir } = await setup();
    const nativeFile = join(nativeDir, 'source.jsonl');
    await writeFile(nativeFile, '{"type":"user"}\n');
    const imported = await service.importSession('claude', 'project-a', 's-02');
    await manager.deleteSession(imported.session.id);
    expect(manager.listSessions()).toHaveLength(0);
    expect(existsSync(nativeFile)).toBe(true);
    const again = await service.importSession('claude', 'project-a', 's-02');
    expect(again.created).toBe(true);
    expect(again.session.id).not.toBe(imported.session.id);
  });
});

describe('[agent-session-import/reject-unknown-source] 未知来源与非法引用', () => {
  it('拒绝未知 Agent、项目与会话', async () => {
    const { service } = await setup();
    await expect(service.listProjects('missing')).rejects.toBeInstanceOf(DaemonError);
    await expect(service.listSessions('claude', 'missing')).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(service.importSession('claude', 'missing', 's-00')).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(service.importSession('claude', 'project-a', 'missing')).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('来源返回过大错误时映射为 failed_precondition', async () => {
    const { service, source } = await setup();
    source.failWith = new NativeImportError('session_too_large', 'too large');
    await expect(service.importSession('claude', 'project-a', 's-00')).rejects.toMatchObject({
      code: 'failed_precondition',
    });
  });

  it('不可导入的已安装 Agent 标记原因', async () => {
    const { service } = await setup();
    const agents = await service.listAgents();
    expect(agents.map((agent) => agent.id)).toEqual(['claude', 'kimi']);
    expect(agents.find((agent) => agent.id === 'kimi')).toMatchObject({
      importable: false,
      unavailableReason: 'unsupported_source',
    });
  });
});
