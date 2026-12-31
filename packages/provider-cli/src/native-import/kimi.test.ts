import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createKimiNativeSessionSource } from './kimi.js';

const dirs: string[] = [];
const fixture = fileURLToPath(
  new URL('../../../../tests/fixtures/fake-acp-agent/index.mjs', import.meta.url),
);

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'agentgo-kimi-import-'));
  dirs.push(home);
  await mkdir(join(home, 'sessions', '.index-cache'), { recursive: true });
  return home;
}

function env(overrides: Record<string, string>): NodeJS.ProcessEnv {
  return { ...process.env, ...overrides };
}

const REPLAY = JSON.stringify([
  {
    sessionUpdate: 'user_message_chunk',
    messageId: 'u1',
    content: { type: 'text', text: '你好' },
  },
  {
    sessionUpdate: 'agent_message_chunk',
    messageId: 'a1',
    content: { type: 'text', text: '回答' },
  },
  {
    sessionUpdate: 'tool_call',
    toolCallId: 't1',
    title: 'Bash',
    kind: 'execute',
    rawInput: { command: 'ls' },
  },
  {
    sessionUpdate: 'tool_call_update',
    toolCallId: 't1',
    status: 'completed',
    rawOutput: 'a.txt',
  },
]);

describe('[agent-session-import/source-acp-clis] Kimi ACP 会话', () => {
  it('通过 session/list 发现项目并用 session/load 回放历史', async () => {
    const home = await setup();
    const source = createKimiNativeSessionSource({
      kimiHome: home,
      command: process.execPath,
      args: [fixture],
      env: env({
        FAKE_ACP_MODE: 'happy',
        FAKE_ACP_SESSIONS: JSON.stringify([
          {
            sessionId: 'kimi-1',
            cwd: '/work/demo',
            title: 'Kimi 会话',
            updatedAt: '2026-01-01T00:00:05.000Z',
          },
        ]),
        FAKE_ACP_REPLAY: REPLAY,
      }),
      timeout: 15_000,
    });
    const projects = await source.scan();
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({ key: '/work/demo', path: '/work/demo', name: 'demo' });
    expect(projects[0]?.sessions[0]).toMatchObject({
      id: 'kimi-1',
      title: 'Kimi 会话',
      updatedAt: Date.parse('2026-01-01T00:00:05.000Z'),
    });
    const payload = await source.read('/work/demo', 'kimi-1');
    expect(payload).toMatchObject({
      kind: 'acp-session',
      nativeSessionId: 'kimi-1',
      workspacePath: '/work/demo',
      provider: 'moonshot',
      title: 'Kimi 会话',
    });
    const entries = payload?.lines?.map((line) => line.entry) ?? [];
    expect(entries.map((entry) => entry.type)).toEqual([
      'user',
      'assistant',
      'assistant',
      'user',
    ]);
    expect(entries[0]?.message).toEqual({ role: 'user', content: '你好' });
    expect(entries[1]?.message).toEqual({
      role: 'assistant',
      content: [{ type: 'text', text: '回答' }],
    });
    expect((entries[2]?.message as { content: { name?: string }[] }).content[0]).toMatchObject({
      type: 'tool_use',
      name: 'Bash',
    });
    expect((entries[3]?.message as { content: { tool_use_id?: string }[] }).content[0]).toMatchObject({
      type: 'tool_result',
      tool_use_id: 't1',
    });
  });

  it('ACP 无会话时使用本地索引，且回放失败仍可续跑导入', async () => {
    const home = await setup();
    await writeFile(
      join(home, 'sessions', '.index-cache', 'scan.json'),
      JSON.stringify({
        version: 2,
        sessions: {
          'local-1': {
            sessionId: 'local-1',
            cwd: '/work/local',
            title: '本地会话',
            updatedAt: '2026-02-01T00:00:00.000Z',
          },
        },
      }),
    );
    const source = createKimiNativeSessionSource({
      kimiHome: home,
      command: process.execPath,
      args: [fixture],
      env: env({ FAKE_ACP_MODE: 'happy', FAKE_ACP_SESSIONS: '[]', FAKE_ACP_REPLAY: '[]' }),
      timeout: 15_000,
    });
    const projects = await source.scan();
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({ key: '/work/local', name: 'local' });
    expect(projects[0]?.sessions[0]?.title).toBe('本地会话');
    const payload = await source.read('/work/local', 'local-1');
    expect(payload).toMatchObject({ nativeSessionId: 'local-1', title: '本地会话' });
    expect(payload?.lines).toEqual([]);
  });

  it('拒绝未知项目', async () => {
    const home = await setup();
    const source = createKimiNativeSessionSource({ kimiHome: home });
    await expect(source.read('relative', 'x')).rejects.toMatchObject({
      code: 'unknown_project',
    });
  });

  it('从本地 wire 导入完整历史与压缩标记', async () => {
    const home = await setup();
    await writeFile(
      join(home, 'sessions', '.index-cache', 'scan.json'),
      JSON.stringify({
        version: 2,
        sessions: {
          'kimi-cmp': {
            sessionId: 'kimi-cmp',
            cwd: '/work/demo',
            title: '压缩会话',
            updatedAt: '2026-02-01T00:00:00.000Z',
          },
        },
      }),
    );
    const wireDir = join(home, 'sessions', 'ws', 'kimi-cmp', 'agents', 'main');
    await mkdir(wireDir, { recursive: true });
    const wire = [
      {
        type: 'context.append_message',
        time: 1767225601000,
        message: {
          role: 'user',
          content: [{ type: 'text', text: '旧问题' }],
          id: 'u1',
          origin: { kind: 'user' },
        },
      },
      {
        type: 'context.append_loop_event',
        time: 1767225602000,
        event: { type: 'content.part', uuid: 'p1', part: { type: 'text', text: '旧回答' } },
      },
      { type: 'context.apply_compaction', time: 1767225603000, summary: 'Kimi 摘要' },
      {
        type: 'context.append_message',
        time: 1767225604000,
        message: {
          role: 'user',
          content: [{ type: 'text', text: '新问题' }],
          id: 'u2',
          origin: { kind: 'user' },
        },
      },
      {
        type: 'context.append_loop_event',
        time: 1767225605000,
        event: { type: 'content.part', uuid: 'p2', part: { type: 'text', text: '新回答' } },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join('\n');
    await writeFile(join(wireDir, 'wire.jsonl'), wire);
    const source = createKimiNativeSessionSource({
      kimiHome: home,
      command: process.execPath,
      args: [fixture],
      env: env({ FAKE_ACP_MODE: 'happy', FAKE_ACP_SESSIONS: '[]', FAKE_ACP_REPLAY: '[]' }),
      timeout: 15_000,
    });
    const payload = await source.read('/work/demo', 'kimi-cmp');
    const entries = payload?.lines?.map((line) => line.entry) ?? [];
    expect(entries.map((entry) => entry.type)).toEqual([
      'user',
      'assistant',
      'system',
      'user',
      'assistant',
    ]);
    expect(entries[2]).toMatchObject({ subtype: 'context_compaction', summary: 'Kimi 摘要' });
  });
});
