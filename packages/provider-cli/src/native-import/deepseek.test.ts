import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createDeepseekNativeSessionSource } from './deepseek.js';

const dirs: string[] = [];
const ID = '6371ee37-e958-4cb8-9df1-77a84da26c5c';

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup(): Promise<{ dshHome: string; file: string }> {
  const dshHome = await mkdtemp(join(tmpdir(), 'agentgo-dsh-import-'));
  dirs.push(dshHome);
  const dir = join(dshHome, 'sessions', '--work-demo--', ID);
  await mkdir(dir, { recursive: true });
  return { dshHome, file: join(dir, 'session.v4.jsonl.zstd') };
}

function line(value: Record<string, unknown>): string {
  return `${JSON.stringify(value)}\n`;
}

async function writeSession(file: string, titleSource: string): Promise<void> {
  const events = [
    line({
      type: 'session',
      version: 4,
      id: ID,
      createdAt: 1767225600000,
      cwd: '/work/demo',
    }),
    line({
      type: 'user/message',
      seq: 1,
      time: 1767225601000,
      data: { content: [{ type: 'text', text: '查一下天气' }] },
    }),
    line({
      type: 'assistant/message',
      seq: 2,
      time: 1767225602000,
      data: {
        message: {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: '需要搜索' },
            { type: 'tool-call', id: 'call-1', name: 'bash', arguments: '{"command":"ls"}' },
          ],
        },
      },
    }),
    line({
      type: 'tool/result',
      seq: 3,
      time: 1767225603000,
      data: {
        toolCallId: 'call-1',
        isError: false,
        content: [{ type: 'text', text: 'a.txt' }],
      },
    }),
    line({
      type: 'assistant/message',
      seq: 4,
      time: 1767225604000,
      data: {
        message: { role: 'assistant', content: [{ type: 'text', text: '今天晴' }] },
      },
    }),
    line({
      type: 'session/title',
      seq: 5,
      time: 1767225605000,
      data: { title: '天气查询', source: { kind: titleSource } },
    }),
  ].join('');
  await writeFile(file, zstdCompressSync(Buffer.from(events, 'utf8')));
}

describe('[agent-session-import/source-acp-clis] DeepSeek Harness 原生会话', () => {
  it('扫描 zstd 会话并保留标题', async () => {
    const { dshHome, file } = await setup();
    await writeSession(file, 'model');
    const source = createDeepseekNativeSessionSource({ dshHome });
    const projects = await source.scan();
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({ key: '/work/demo', path: '/work/demo', name: 'demo' });
    expect(projects[0]?.sessions[0]).toEqual({
      id: ID,
      title: '天气查询',
      preview: '查一下天气',
      createdAt: 1767225600000,
      updatedAt: 1767225605000,
      lastUserMessageAt: 1767225601000,
    });
  });

  it('read 解压并转换消息与工具调用', async () => {
    const { dshHome, file } = await setup();
    await writeSession(file, 'model');
    const source = createDeepseekNativeSessionSource({ dshHome });
    const payload = await source.read('/work/demo', ID);
    expect(payload).toMatchObject({
      kind: 'acp-session',
      nativeSessionId: ID,
      workspacePath: '/work/demo',
      provider: 'deepseek',
      title: '天气查询',
    });
    const entries = payload?.lines?.map((line) => line.entry) ?? [];
    expect(entries.map((entry) => entry.type)).toEqual([
      'user',
      'assistant',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(entries[0]?.message).toEqual({ role: 'user', content: '查一下天气' });
    expect((entries[1]?.message as { content: unknown[] }).content).toEqual([
      { type: 'thinking', thinking: '需要搜索' },
    ]);
    expect((entries[2]?.message as { content: { name?: string }[] }).content[0]).toMatchObject({
      type: 'tool_use',
      name: 'bash',
    });
    expect((entries[3]?.message as { content: { tool_use_id?: string }[] }).content[0]).toMatchObject({
      type: 'tool_result',
      tool_use_id: 'call-1',
    });
    expect(entries[4]?.message).toEqual({
      role: 'assistant',
      content: [{ type: 'text', text: '今天晴' }],
    });
  });

  it('忽略 fallback 标题并回退首条用户消息', async () => {
    const { dshHome, file } = await setup();
    await writeSession(file, 'fallback');
    const source = createDeepseekNativeSessionSource({ dshHome });
    const projects = await source.scan();
    expect(projects[0]?.sessions[0]?.title).toBe('查一下天气');
  });

  it('拒绝未知项目与会话', async () => {
    const { dshHome } = await setup();
    const source = createDeepseekNativeSessionSource({ dshHome });
    await expect(source.read('relative', ID)).rejects.toMatchObject({ code: 'unknown_project' });
    await expect(source.read('/work/demo', '../x')).rejects.toMatchObject({
      code: 'unknown_session',
    });
    await expect(source.read('/work/demo', 'missing')).resolves.toBeNull();
  });

  it('把 compaction/summary 事件转换为压缩标记', async () => {
    const { dshHome, file } = await setup();
    const events = [
      line({ type: 'session', version: 4, id: ID, createdAt: 1767225600000, cwd: '/work/demo' }),
      line({
        type: 'user/message',
        seq: 1,
        time: 1767225601000,
        data: { content: [{ type: 'text', text: '旧问题' }] },
      }),
      line({
        type: 'compaction/summary',
        seq: 2,
        time: 1767225602000,
        data: { summary: [{ type: 'text', text: 'DSH 摘要' }] },
      }),
      line({
        type: 'assistant/message',
        seq: 3,
        time: 1767225603000,
        data: { message: { role: 'assistant', content: [{ type: 'text', text: '新回答' }] } },
      }),
    ].join('');
    await writeFile(file, zstdCompressSync(Buffer.from(events, 'utf8')));
    const source = createDeepseekNativeSessionSource({ dshHome });
    const payload = await source.read('/work/demo', ID);
    const entries = payload?.lines?.map((line) => line.entry) ?? [];
    expect(entries.map((entry) => entry.type)).toEqual(['user', 'system', 'assistant']);
    expect(entries[1]).toMatchObject({ subtype: 'context_compaction', summary: 'DSH 摘要' });
  });
});
