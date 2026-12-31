import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createOpencodeNativeSessionSource } from './opencode.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup(): Promise<{ dataHome: string; storage: string }> {
  const dataHome = await mkdtemp(join(tmpdir(), 'agentgo-opencode-import-'));
  dirs.push(dataHome);
  const storage = join(dataHome, 'opencode', 'storage');
  await mkdir(join(storage, 'project'), { recursive: true });
  await mkdir(join(storage, 'session', 'proj1'), { recursive: true });
  await mkdir(join(storage, 'message', 'ses_1'), { recursive: true });
  await mkdir(join(storage, 'part', 'msg_1'), { recursive: true });
  await mkdir(join(storage, 'part', 'msg_2'), { recursive: true });
  await writeFile(
    join(storage, 'project', 'proj1.json'),
    JSON.stringify({ id: 'proj1', worktree: '/work/demo' }),
  );
  await writeFile(
    join(storage, 'session', 'proj1', 'ses_1.json'),
    JSON.stringify({
      id: 'ses_1',
      projectID: 'proj1',
      directory: '/work/demo',
      title: '演示会话',
      time: { created: 1767225600000, updated: 1767225605000 },
    }),
  );
  return { dataHome, storage };
}

describe('[agent-session-import/source-acp-clis] opencode 原生会话', () => {
  it('扫描项目与会话', async () => {
    const { dataHome } = await setup();
    const source = createOpencodeNativeSessionSource({ dataHome });
    const projects = await source.scan();
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({ key: 'proj1', path: '/work/demo', name: 'demo' });
    expect(projects[0]?.sessions[0]).toEqual({
      id: 'ses_1',
      title: '演示会话',
      preview: '演示会话',
      createdAt: 1767225600000,
      updatedAt: 1767225605000,
      lastUserMessageAt: 1767225605000,
    });
  });

  it('read 按消息与 part 顺序转换', async () => {
    const { dataHome, storage } = await setup();
    await writeFile(
      join(storage, 'message', 'ses_1', 'msg_1.json'),
      JSON.stringify({ id: 'msg_1', role: 'user', time: { created: 1767225600000 } }),
    );
    await writeFile(
      join(storage, 'part', 'msg_1', 'prt_1.json'),
      JSON.stringify({ id: 'prt_1', type: 'text', text: '你好' }),
    );
    await writeFile(
      join(storage, 'message', 'ses_1', 'msg_2.json'),
      JSON.stringify({ id: 'msg_2', role: 'assistant', time: { created: 1767225601000 } }),
    );
    await writeFile(
      join(storage, 'part', 'msg_2', 'prt_1.json'),
      JSON.stringify({ id: 'prt_1', type: 'reasoning', text: '想一想', time: { start: 1767225601000 } }),
    );
    await writeFile(
      join(storage, 'part', 'msg_2', 'prt_2.json'),
      JSON.stringify({ id: 'prt_2', type: 'text', text: '回答' }),
    );
    await writeFile(
      join(storage, 'part', 'msg_2', 'prt_3.json'),
      JSON.stringify({
        id: 'prt_3',
        type: 'tool',
        callID: 'call-1',
        tool: 'read',
        state: { status: 'completed', input: { filePath: '/work/demo/a.txt' }, output: 'hi' },
      }),
    );
    const source = createOpencodeNativeSessionSource({ dataHome });
    const payload = await source.read('proj1', 'ses_1');
    expect(payload).toMatchObject({
      kind: 'acp-session',
      nativeSessionId: 'ses_1',
      workspacePath: '/work/demo',
      provider: 'openai',
      title: '演示会话',
    });
    const entries = payload?.lines?.map((line) => line.entry) ?? [];
    expect(entries.map((entry) => entry.type)).toEqual([
      'user',
      'assistant',
      'assistant',
      'assistant',
      'user',
    ]);
    expect(entries[0]?.message).toEqual({ role: 'user', content: '你好' });
    expect((entries[1]?.message as { content: unknown[] }).content).toEqual([
      { type: 'thinking', thinking: '想一想' },
    ]);
    expect((entries[2]?.message as { content: unknown[] }).content).toEqual([
      { type: 'text', text: '回答' },
    ]);
    expect((entries[3]?.message as { content: { tool_use_id?: string }[] }).content[0]).toMatchObject({
      type: 'tool_use',
      name: 'read',
    });
    expect((entries[4]?.message as { content: { tool_use_id?: string }[] }).content[0]).toMatchObject({
      type: 'tool_result',
      tool_use_id: 'call-1',
    });
  });

  it('从 opencode.db 导入并把 compaction 消息转换为压缩标记', async () => {
    const dataHome = await mkdtemp(join(tmpdir(), 'agentgo-opencode-db-'));
    dirs.push(dataHome);
    const root = join(dataHome, 'opencode');
    await mkdir(root, { recursive: true });
    const db = new DatabaseSync(join(root, 'opencode.db'));
    db.exec(`
      CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT NOT NULL, title TEXT NOT NULL,
        time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, parent_id TEXT);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data TEXT NOT NULL,
        time_created INTEGER NOT NULL);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, data TEXT NOT NULL,
        time_created INTEGER NOT NULL);
    `);
    db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?)').run(
      'ses_cmp', '/work/demo', '压缩会话', 1767225600000, 1767225604000, null,
    );
    const insertMessage = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)');
    const insertPart = db.prepare('INSERT INTO part VALUES (?, ?, ?, ?)');
    insertMessage.run('m1', 'ses_cmp', JSON.stringify({ role: 'user' }), 1767225601000);
    insertPart.run('p1', 'm1', JSON.stringify({ type: 'text', text: '旧问题' }), 1767225601000);
    insertMessage.run(
      'm2',
      'ses_cmp',
      JSON.stringify({ role: 'assistant', mode: 'compaction', summary: true }),
      1767225602000,
    );
    insertPart.run('p2', 'm2', JSON.stringify({ type: 'text', text: 'OpenCode 摘要' }), 1767225602000);
    insertMessage.run('m3', 'ses_cmp', JSON.stringify({ role: 'assistant' }), 1767225603000);
    insertPart.run('p3', 'm3', JSON.stringify({ type: 'text', text: '新回答' }), 1767225603000);
    db.close();
    const source = createOpencodeNativeSessionSource({ dataHome });
    const projects = await source.scan();
    expect(projects[0]).toMatchObject({ key: '/work/demo', path: '/work/demo' });
    const payload = await source.read('/work/demo', 'ses_cmp');
    const entries = payload?.lines?.map((line) => line.entry) ?? [];
    expect(entries.map((entry) => entry.type)).toEqual(['user', 'system', 'assistant']);
    expect(entries[1]).toMatchObject({ subtype: 'context_compaction', summary: 'OpenCode 摘要' });
  });
});
