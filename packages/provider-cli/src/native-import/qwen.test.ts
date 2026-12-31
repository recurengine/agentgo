import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createQwenNativeSessionSource } from './qwen.js';

const dirs: string[] = [];
const fixture = fileURLToPath(
  new URL('../../../../tests/fixtures/fake-acp-agent/index.mjs', import.meta.url),
);

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'agentgo-qwen-import-'));
  dirs.push(home);
  return home;
}

function env(overrides: Record<string, string>): NodeJS.ProcessEnv {
  return { ...process.env, ...overrides };
}

describe('[agent-session-import/source-acp-clis] Qwen 原生会话', () => {
  it('本地 JSONL 优先，runtime sidecar 提供工作区', async () => {
    const home = await setup();
    const chats = join(home, 'projects', '-work-demo', 'chats');
    await mkdir(chats, { recursive: true });
    await writeFile(
      join(chats, 'qwen-1.runtime.json'),
      JSON.stringify({ sessionId: 'qwen-1', workDir: '/work/demo' }),
    );
    await writeFile(
      join(chats, 'qwen-1.jsonl'),
      [
        JSON.stringify({
          sessionId: 'qwen-1',
          startTime: '2026-01-01T00:00:00.000Z',
          lastUpdated: '2026-01-01T00:00:02.000Z',
        }),
        JSON.stringify({
          id: 'm1',
          timestamp: '2026-01-01T00:00:00.000Z',
          type: 'user',
          content: '你好',
        }),
        JSON.stringify({
          id: 'm2',
          timestamp: '2026-01-01T00:00:02.000Z',
          type: 'gemini',
          content: '回答',
        }),
      ].join('\n'),
    );
    const source = createQwenNativeSessionSource({
      qwenHome: home,
      command: process.execPath,
      args: [fixture],
      env: env({ FAKE_ACP_MODE: 'happy', FAKE_ACP_SESSIONS: '[]', FAKE_ACP_REPLAY: '[]' }),
      timeout: 15_000,
    });
    const projects = await source.scan();
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({ key: '/work/demo', name: 'demo' });
    expect(projects[0]?.sessions[0]).toMatchObject({ id: 'qwen-1', title: '你好' });
    const payload = await source.read('/work/demo', 'qwen-1');
    expect(payload).toMatchObject({
      nativeSessionId: 'qwen-1',
      workspacePath: '/work/demo',
      provider: 'qwen',
      title: '你好',
    });
    expect(payload?.lines?.map((line) => line.entry.message)).toEqual([
      { role: 'user', content: '你好' },
      { role: 'assistant', content: [{ type: 'text', text: '回答' }] },
    ]);
  });

  it('无本地文件时使用 ACP list + load 回放', async () => {
    const home = await setup();
    const source = createQwenNativeSessionSource({
      qwenHome: home,
      command: process.execPath,
      args: [fixture],
      env: env({
        FAKE_ACP_MODE: 'happy',
        FAKE_ACP_SESSIONS: JSON.stringify([
          { sessionId: 'qwen-2', cwd: '/work/acp', title: 'ACP 会话' },
        ]),
        FAKE_ACP_REPLAY: JSON.stringify([
          {
            sessionUpdate: 'user_message_chunk',
            messageId: 'u1',
            content: { type: 'text', text: '问题' },
          },
          {
            sessionUpdate: 'agent_message_chunk',
            messageId: 'a1',
            content: { type: 'text', text: '答案' },
          },
        ]),
      }),
      timeout: 15_000,
    });
    const projects = await source.scan();
    expect(projects[0]).toMatchObject({ key: '/work/acp', path: '/work/acp' });
    const payload = await source.read('/work/acp', 'qwen-2');
    expect(payload?.lines?.map((line) => line.entry.message)).toEqual([
      { role: 'user', content: '问题' },
      { role: 'assistant', content: [{ type: 'text', text: '答案' }] },
    ]);
  });

  it('拒绝未知项目与会话引用', async () => {
    const home = await setup();
    const source = createQwenNativeSessionSource({ qwenHome: home });
    await expect(source.read('relative', 'x')).rejects.toMatchObject({ code: 'unknown_project' });
    await expect(source.read('/work/demo', '../x')).rejects.toMatchObject({
      code: 'unknown_session',
    });
  });

  it('导入真实记录格式并保留压缩标记与摘要', async () => {
    const home = await setup();
    const chats = join(home, 'projects', '-work-demo', 'chats');
    await mkdir(chats, { recursive: true });
    await writeFile(
      join(chats, 'qwen-cmp.runtime.json'),
      JSON.stringify({ sessionId: 'qwen-cmp', workDir: '/work/demo' }),
    );
    const summary = '<state_snapshot>Qwen 早前摘要</state_snapshot>';
    await writeFile(
      join(chats, 'qwen-cmp.jsonl'),
      [
        JSON.stringify({
          sessionId: 'qwen-cmp',
          startTime: '2026-01-01T00:00:00.000Z',
          lastUpdated: '2026-01-01T00:00:09.000Z',
        }),
        JSON.stringify({
          id: 'u1',
          timestamp: '2026-01-01T00:00:00.000Z',
          type: 'user',
          message: { role: 'user', parts: [{ text: '旧问题' }] },
        }),
        JSON.stringify({
          id: 'a1',
          timestamp: '2026-01-01T00:00:01.000Z',
          type: 'assistant',
          message: { role: 'model', parts: [{ text: '旧回答', thought: true }, { text: '旧回答正文' }] },
        }),
        JSON.stringify({
          id: 'c1',
          timestamp: '2026-01-01T00:00:05.000Z',
          type: 'system',
          subtype: 'chat_compression',
          systemPayload: {
            compressedHistory: [
              { role: 'user', parts: [{ text: summary }] },
              { role: 'model', parts: [{ text: 'Continue' }] },
            ],
            contextPrefixLength: 0,
          },
        }),
        JSON.stringify({
          id: 'u2',
          timestamp: '2026-01-01T00:00:08.000Z',
          type: 'user',
          message: { role: 'user', parts: [{ text: '新问题' }] },
        }),
        JSON.stringify({
          id: 'a2',
          timestamp: '2026-01-01T00:00:09.000Z',
          type: 'assistant',
          message: { role: 'model', parts: [{ text: '新回答' }] },
        }),
      ].join('\n'),
    );
    const source = createQwenNativeSessionSource({
      qwenHome: home,
      command: process.execPath,
      args: [fixture],
      env: env({ FAKE_ACP_MODE: 'happy', FAKE_ACP_SESSIONS: '[]', FAKE_ACP_REPLAY: '[]' }),
      timeout: 15_000,
    });
    const payload = await source.read('/work/demo', 'qwen-cmp');
    const entries = payload?.lines?.map((line) => line.entry) ?? [];
    expect(entries.map((entry) => entry.type)).toEqual([
      'user',
      'assistant',
      'assistant',
      'system',
      'user',
      'assistant',
    ]);
    expect(entries[3]).toMatchObject({ subtype: 'context_compaction', summary });
    expect((entries[2]?.message as { content: unknown[] }).content).toEqual([
      { type: 'text', text: '旧回答正文' },
    ]);
  });
});
