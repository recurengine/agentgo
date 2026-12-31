import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ProjectRepository } from '../projects/project-repository.js';
import { closeDatabase, openDatabaseAt, SessionRepository } from '../store/index.js';
import { attachLegacyFileSessions, createFileWorkspace, fileTaskPath } from './file-inbox.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function fixture() {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'agentgo-legacy-inbox-')));
  const db = openDatabaseAt(join(home, 'state.db'));
  cleanups.push(async () => {
    closeDatabase(db);
    await rm(home, { recursive: true, force: true });
  });
  const sessions = new SessionRepository(db);
  const projects = new ProjectRepository(db);
  const inbox = join(home, 'AgentGo', 'Inbox');
  const create = (projectPath: string, projectId?: string) => sessions.create({
    agentId: 'fake-agent', status: 'completed', title: 'file task', activeTurnId: null,
    createdAt: 1, updatedAt: 2, lastUserMessageAt: 1, endedAt: null, projectPath,
    ...(projectId === undefined ? {} : { projectId }),
  });
  return { home, db, inbox, sessions, projects, create };
}

describe('[file-inbox/create] 旧版文件会话归类', () => {
  it('仅归入旧版生成的完整目录，保留历史文件和其他项目归属，可重复启动', async () => {
    const { home, db, inbox, sessions, projects, create } = await fixture();
    const task = await fileTaskPath(home, 'first');
    const output = join(task, 'output', 'saved.txt');
    await createFileWorkspace(task, () => writeFile(output, 'saved'));
    const id = create(task);
    const other = projects.create({ name: '文件处理', path: home, createdAt: 1, updatedAt: 1 });
    const assigned = await fileTaskPath(home, 'assigned');
    await mkdir(join(assigned, 'output'), { recursive: true });
    const assignedId = create(assigned, other);
    const unrelated = join(inbox, 'ordinary');
    await mkdir(join(unrelated, 'output'), { recursive: true });
    const ordinaryId = create(unrelated);
    const outside = join(home, 'another', 'AgentGo', 'Inbox', 'a'.repeat(32));
    await mkdir(join(outside, 'output'), { recursive: true });
    const outsideId = create(outside);

    await attachLegacyFileSessions(db, home);
    const project = projects.getByPath(inbox);
    expect(project).toMatchObject({ name: '文件处理', path: inbox });
    expect(project?.id).not.toBe(other);
    expect(sessions.get(id)).toMatchObject({ projectId: project?.id, projectPath: task });
    expect(sessions.get(assignedId)?.projectId).toBe(other);
    expect(sessions.get(ordinaryId)?.projectId).toBeUndefined();
    expect(sessions.get(outsideId)?.projectId).toBeUndefined();
    expect(sessions.listChangedAfter(2, '', 10).map((s) => s.id)).toEqual([id]);
    const before = sessions.get(id);
    await attachLegacyFileSessions(db, home);
    expect(sessions.get(id)).toEqual(before);
    expect(projects.list()).toHaveLength(2);
    expect(await readFile(output, 'utf8')).toBe('saved');
  });

  it('跳过缺失或链接目录，无符合条件的会话时不会注册项目', async () => {
    const { home, db, sessions, projects, create } = await fixture();
    create(await fileTaskPath(home, 'missing'));
    const target = join(home, 'other');
    await mkdir(join(target, 'output'), { recursive: true });
    const link = await fileTaskPath(home, 'linked');
    await symlink(target, link, 'junction');
    create(link);
    const badOutput = await fileTaskPath(home, 'linked-output');
    await mkdir(badOutput);
    await symlink(target, join(badOutput, 'output'), 'junction');
    create(badOutput);
    await attachLegacyFileSessions(db, home);
    expect(projects.list()).toEqual([]);
    expect(sessions.maxUpdatedAt()).toBe(2);
  });
});
