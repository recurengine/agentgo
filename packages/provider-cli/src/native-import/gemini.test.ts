import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createGeminiNativeSessionSource } from './gemini.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup(): Promise<{ home: string; chats: string }> {
  const home = await mkdtemp(join(tmpdir(), 'agentgo-gemini-import-'));
  dirs.push(home);
  await mkdir(join(home, 'tmp', 'demo-slug', 'chats'), { recursive: true });
  await writeFile(
    join(home, 'projects.json'),
    JSON.stringify({ projects: { '/work/demo': 'demo-slug' } }),
  );
  return { home, chats: join(home, 'tmp', 'demo-slug', 'chats') };
}

describe('[agent-session-import/source-acp-clis] Gemini 原生会话', () => {
  it('扫描项目并从 projects.json 解析路径', async () => {
    const { home, chats } = await setup();
    await writeFile(
      join(chats, 'session-2026-01-01T00-00-abc.json'),
      JSON.stringify({
        sessionId: 'gem-1',
        projectHash: 'hash',
        startTime: '2026-01-01T00:00:00.000Z',
        lastUpdated: '2026-01-01T00:00:05.000Z',
        messages: [
          { id: 'm1', timestamp: '2026-01-01T00:00:00.000Z', type: 'user', content: '帮我看看' },
          {
            id: 'm2',
            timestamp: '2026-01-01T00:00:05.000Z',
            type: 'gemini',
            content: '看完了',
          },
        ],
      }),
    );
    const source = createGeminiNativeSessionSource({ geminiHome: home });
    const projects = await source.scan();
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({ key: 'demo-slug', path: '/work/demo', name: 'demo' });
    expect(projects[0]?.sessions[0]).toMatchObject({
      id: 'gem-1',
      title: '帮我看看',
      preview: '帮我看看',
      createdAt: Date.parse('2026-01-01T00:00:00.000Z'),
      updatedAt: Date.parse('2026-01-01T00:00:05.000Z'),
    });
  });

  it('read 转换思考、工具调用与结果', async () => {
    const { home, chats } = await setup();
    await writeFile(
      join(chats, 'session-2026-01-01T00-00-abc.json'),
      JSON.stringify({
        sessionId: 'gem-1',
        startTime: '2026-01-01T00:00:00.000Z',
        lastUpdated: '2026-01-01T00:00:05.000Z',
        messages: [
          { id: 'm1', timestamp: '2026-01-01T00:00:00.000Z', type: 'user', content: '你好' },
          {
            id: 'm2',
            timestamp: '2026-01-01T00:00:01.000Z',
            type: 'gemini',
            content: '',
            thoughts: ['先列目录'],
            toolCalls: [
              {
                id: 'c1',
                name: 'run_shell_command',
                args: { command: 'ls' },
                result: [
                  {
                    functionResponse: {
                      id: 'c1',
                      name: 'run_shell_command',
                      response: { output: 'a.txt\n' },
                    },
                  },
                ],
              },
            ],
          },
          {
            id: 'm3',
            timestamp: '2026-01-01T00:00:05.000Z',
            type: 'gemini',
            content: '只有一个文件',
          },
        ],
      }),
    );
    const source = createGeminiNativeSessionSource({ geminiHome: home });
    const payload = await source.read('demo-slug', 'gem-1');
    expect(payload).toMatchObject({
      kind: 'acp-session',
      nativeSessionId: 'gem-1',
      workspacePath: '/work/demo',
      provider: 'google',
      title: '你好',
    });
    const entries = payload?.lines?.map((line) => line.entry) ?? [];
    expect(entries.map((entry) => entry.type)).toEqual([
      'user',
      'assistant',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(new Set(entries.map((entry) => entry.uuid)).size).toBe(entries.length);
    expect((entries[1]?.message as { content: unknown[] }).content).toEqual([
      { type: 'thinking', thinking: '先列目录' },
    ]);
    expect((entries[2]?.message as { content: { name?: string }[] }).content[0]).toMatchObject({
      type: 'tool_use',
      name: 'run_shell_command',
    });
    expect((entries[3]?.message as { content: { tool_use_id?: string }[] }).content[0]).toMatchObject({
      type: 'tool_result',
      tool_use_id: 'c1',
    });
    expect(entries[4]?.message).toEqual({
      role: 'assistant',
      content: [{ type: 'text', text: '只有一个文件' }],
    });
  });

  it('支持 sha256 项目目录与 JSONL 会话', async () => {
    const home = await mkdtemp(join(tmpdir(), 'agentgo-gemini-jsonl-'));
    dirs.push(home);
    const path = '/work/hashed';
    const hash = createHash('sha256').update(path).digest('hex');
    await mkdir(join(home, 'tmp', hash, 'chats'), { recursive: true });
    await writeFile(
      join(home, 'projects.json'),
      JSON.stringify({ projects: { [path]: 'hashed-slug' } }),
    );
    const text = [
      JSON.stringify({
        sessionId: 'gem-2',
        projectHash: hash,
        startTime: '2026-02-01T00:00:00.000Z',
        lastUpdated: '2026-02-01T00:00:02.000Z',
        kind: 'main',
      }),
      JSON.stringify({
        id: 'm1',
        timestamp: '2026-02-01T00:00:00.000Z',
        type: 'user',
        content: 'jsonl 问题',
      }),
      JSON.stringify({
        id: 'm2',
        timestamp: '2026-02-01T00:00:02.000Z',
        type: 'gemini',
        content: 'jsonl 回答',
      }),
      JSON.stringify({ $set: { lastUpdated: '2026-02-01T00:00:02.000Z' } }),
    ].join('\n');
    await writeFile(join(home, 'tmp', hash, 'chats', 'session-x.jsonl'), text);
    const source = createGeminiNativeSessionSource({ geminiHome: home });
    const projects = await source.scan();
    expect(projects[0]).toMatchObject({ key: hash, path });
    expect(projects[0]?.sessions[0]?.title).toBe('jsonl 问题');
    const payload = await source.read(hash, 'gem-2');
    expect(payload?.lines?.map((line) => line.entry.type)).toEqual(['user', 'assistant']);
  });

  it('过滤 session_context 注入消息', async () => {
    const { home, chats } = await setup();
    await writeFile(
      join(chats, 'session-2026-01-01T00-00-abc.json'),
      JSON.stringify({
        sessionId: 'gem-3',
        startTime: '2026-01-01T00:00:00.000Z',
        lastUpdated: '2026-01-01T00:00:01.000Z',
        messages: [
          {
            id: 'm1',
            timestamp: '2026-01-01T00:00:00.000Z',
            type: 'user',
            content: '<session_context>ignored</session_context>',
          },
          { id: 'm2', timestamp: '2026-01-01T00:00:01.000Z', type: 'user', content: '真实问题' },
        ],
      }),
    );
    const source = createGeminiNativeSessionSource({ geminiHome: home });
    const payload = await source.read('demo-slug', 'gem-3');
    expect(payload?.lines?.map((line) => line.entry.message)).toEqual([
      { role: 'user', content: '真实问题' },
    ]);
    expect(payload?.title).toBe('真实问题');
  });

  it('把压缩摘要消息转换为压缩标记并保留完整历史', async () => {
    const { home, chats } = await setup();
    const summary = '<state_snapshot>早前对话摘要</state_snapshot>';
    await writeFile(
      join(chats, 'session-2026-01-01T00-00-cmp.json'),
      JSON.stringify({
        sessionId: 'gem-cmp',
        startTime: '2026-01-01T00:00:00.000Z',
        lastUpdated: '2026-01-01T00:00:09.000Z',
        messages: [
          { id: 'u1', timestamp: '2026-01-01T00:00:00.000Z', type: 'user', content: '旧问题' },
          { id: 'a1', timestamp: '2026-01-01T00:00:01.000Z', type: 'gemini', content: '旧回答' },
          { id: 's1', timestamp: '2026-01-01T00:00:05.000Z', type: 'user', content: [{ text: summary }] },
          { id: 'a2', timestamp: '2026-01-01T00:00:06.000Z', type: 'gemini', content: '继续' },
          { id: 'u2', timestamp: '2026-01-01T00:00:08.000Z', type: 'user', content: '新问题' },
          { id: 'a3', timestamp: '2026-01-01T00:00:09.000Z', type: 'gemini', content: '新回答' },
        ],
      }),
    );
    const source = createGeminiNativeSessionSource({ geminiHome: home });
    const payload = await source.read('demo-slug', 'gem-cmp');
    const entries = payload?.lines?.map((line) => line.entry) ?? [];
    expect(entries.map((entry) => entry.type)).toEqual([
      'user',
      'assistant',
      'system',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(entries[2]).toMatchObject({ subtype: 'context_compaction', summary });
    expect(entries[4]?.message).toEqual({ role: 'user', content: '新问题' });
  });
});
