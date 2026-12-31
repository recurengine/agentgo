import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NativeImportError } from '@agentgo/provider';
import { createCodexNativeSessionSource } from './native-import.js';

const dirs: string[] = [];
const ID = '01a24014-2406-7503-907c-3ee8b42b5dec';

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup(): Promise<{ codexHome: string; dir: string }> {
  const codexHome = await mkdtemp(join(tmpdir(), 'agentgo-codex-import-'));
  dirs.push(codexHome);
  const dir = join(codexHome, 'sessions', '2026', '01', '01');
  await mkdir(dir, { recursive: true });
  return { codexHome, dir };
}

function line(value: Record<string, unknown>): string {
  return `${JSON.stringify(value)}\n`;
}

function sessionMeta(): string {
  return line({
    timestamp: '2026-01-01T00:00:00.000Z',
    type: 'session_meta',
    payload: {
      id: ID,
      session_id: ID,
      cwd: '/work/demo',
      timestamp: '2026-01-01T00:00:00.000Z',
      cli_version: '0.174.0',
    },
  });
}

function eventItem(item: Record<string, unknown>, ms: number): string {
  return line({
    timestamp: new Date(ms).toISOString(),
    type: 'event_msg',
    payload: {
      type: 'item_completed',
      item,
      started_at_ms: ms,
      completed_at_ms: ms,
    },
  });
}

describe('[agent-session-import/source-codex] Codex rollout 发现与转换', () => {
  it('扫描项目与会话并使用首条用户消息作为标题', async () => {
    const { codexHome, dir } = await setup();
    await writeFile(
      join(dir, `rollout-2026-01-01T00-00-00-${ID}.jsonl`),
      sessionMeta() +
        line({
          timestamp: '2026-01-01T00:00:01.000Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: '<environment_context>x</environment_context>' }],
          },
        }) +
        eventItem(
          {
            type: 'UserMessage',
            id: 'u1',
            content: [{ type: 'text', text: '帮我修复登录问题' }],
          },
          Date.parse('2026-01-01T00:00:02.000Z'),
        ) +
        eventItem(
          {
            type: 'AgentMessage',
            id: 'a1',
            content: [{ type: 'Text', text: '好的' }],
          },
          Date.parse('2026-01-01T00:00:05.000Z'),
        ),
    );
    const source = createCodexNativeSessionSource({ codexHome });
    const projects = await source.scan();
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({
      key: '/work/demo',
      path: '/work/demo',
      name: 'demo',
    });
    expect(projects[0]?.sessions).toEqual([
      {
        id: ID,
        title: '帮我修复登录问题',
        preview: '帮我修复登录问题',
        createdAt: Date.parse('2026-01-01T00:00:00.000Z'),
        updatedAt: Date.parse('2026-01-01T00:00:05.000Z'),
        lastUserMessageAt: Date.parse('2026-01-01T00:00:02.000Z'),
      },
    ]);
  });

  it('read 把 event item 转换为 Claude 兼容行', async () => {
    const { codexHome, dir } = await setup();
    await writeFile(
      join(dir, `rollout-2026-01-01T00-00-00-${ID}.jsonl`),
      sessionMeta() +
        eventItem(
          {
            type: 'UserMessage',
            id: 'u1',
            content: [{ type: 'text', text: '列一下文件' }],
          },
          1_767_225_600_000,
        ) +
        eventItem(
          {
            type: 'Reasoning',
            id: 'r1',
            summary_text: ['先查看目录'],
          },
          1_767_225_601_000,
        ) +
        eventItem(
          {
            type: 'CommandExecution',
            id: 'exec-1',
            command: ['/bin/zsh', '-lc', 'ls'],
            cwd: 'file:///work/demo',
            aggregated_output: 'a.txt\n',
            exit_code: 0,
          },
          1_767_225_602_000,
        ) +
        eventItem(
          {
            type: 'AgentMessage',
            id: 'a1',
            content: [{ type: 'Text', text: '只有一个文件' }],
          },
          1_767_225_603_000,
        ),
    );
    const source = createCodexNativeSessionSource({ codexHome });
    const payload = await source.read('/work/demo', ID);
    expect(payload).toMatchObject({
      kind: 'codex-thread',
      nativeSessionId: ID,
      workspacePath: '/work/demo',
      provider: 'openai',
      title: '列一下文件',
      agentVersion: '0.174.0',
    });
    const entries = payload?.lines?.map((entry) => entry.entry) ?? [];
    expect(entries.map((entry) => entry.type)).toEqual([
      'user',
      'assistant',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(entries[0]?.message).toEqual({ role: 'user', content: '列一下文件' });
    expect((entries[1]?.message as { content: unknown[] }).content).toEqual([
      { type: 'thinking', thinking: '先查看目录' },
    ]);
    expect((entries[2]?.message as { content: { type: string; name?: string }[] }).content[0]).toMatchObject({
      type: 'tool_use',
      name: 'exec_command',
    });
    expect((entries[3]?.message as { content: { type: string; tool_use_id?: string }[] }).content[0]).toMatchObject({
      type: 'tool_result',
      tool_use_id: 'exec-1',
    });
    expect(entries[4]?.message).toEqual({
      role: 'assistant',
      content: [{ type: 'text', text: '只有一个文件' }],
    });
  });

  it('没有 event item 时回退到 response_item', async () => {
    const { codexHome, dir } = await setup();
    await writeFile(
      join(dir, `rollout-2026-01-01T00-00-00-${ID}.jsonl`),
      sessionMeta() +
        line({
          timestamp: '2026-01-01T00:00:01.000Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: '你好' }],
          },
        }) +
        line({
          timestamp: '2026-01-01T00:00:02.000Z',
          type: 'response_item',
          payload: {
            type: 'custom_tool_call',
            call_id: 'call-1',
            name: 'exec',
            input: 'console.log(1)',
          },
        }) +
        line({
          timestamp: '2026-01-01T00:00:03.000Z',
          type: 'response_item',
          payload: {
            type: 'custom_tool_call_output',
            call_id: 'call-1',
            output: [{ type: 'input_text', text: '1' }],
          },
        }) +
        line({
          timestamp: '2026-01-01T00:00:04.000Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: '完成' }],
          },
        }),
    );
    const source = createCodexNativeSessionSource({ codexHome });
    const payload = await source.read('/work/demo', ID);
    expect(payload?.lines?.map((entry) => entry.entry.type)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
  });

  it('把 rollout compacted 记录转换为带摘要的压缩标记', async () => {
    const { codexHome, dir } = await setup();
    await writeFile(
      join(dir, `rollout-2026-01-01T00-00-00-${ID}.jsonl`),
      sessionMeta() +
        eventItem(
          { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: '旧问题' }] },
          Date.parse('2026-01-01T00:00:01.000Z'),
        ) +
        line({
          timestamp: '2026-01-01T00:00:02.000Z',
          type: 'compacted',
          payload: { message: 'Codex 摘要' },
        }) +
        eventItem(
          { type: 'ContextCompaction', id: 'c1' },
          Date.parse('2026-01-01T00:00:02.000Z'),
        ) +
        eventItem(
          { type: 'AgentMessage', id: 'a1', content: [{ type: 'Text', text: '压缩后回答' }] },
          Date.parse('2026-01-01T00:00:03.000Z'),
        ),
    );
    const source = createCodexNativeSessionSource({ codexHome });
    const payload = await source.read('/work/demo', ID);
    const entries = payload?.lines?.map((line) => line.entry) ?? [];
    expect(entries.map((entry) => entry.type)).toEqual(['user', 'system', 'assistant']);
    expect(entries[1]).toMatchObject({ subtype: 'context_compaction', summary: 'Codex 摘要' });
  });

  it('超过大小上限时拒绝导入', async () => {
    const { codexHome, dir } = await setup();
    const path = join(dir, `rollout-2026-01-01T00-00-00-${ID}.jsonl`);
    await writeFile(
      path,
      sessionMeta() +
        eventItem(
          { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'hi' }] },
          1_767_225_600_000,
        ),
    );
    await truncate(path, 64 * 1024 * 1024 + 1);
    const source = createCodexNativeSessionSource({ codexHome });
    await expect(source.read('/work/demo', ID)).rejects.toMatchObject({
      code: 'session_too_large',
    });
  });

  it('拒绝路径穿越与未知会话', async () => {
    const { codexHome } = await setup();
    const source = createCodexNativeSessionSource({ codexHome });
    await expect(source.read('relative', ID)).rejects.toBeInstanceOf(NativeImportError);
    await expect(source.read('/work/../etc', ID)).rejects.toBeInstanceOf(NativeImportError);
    await expect(source.read('/work/demo', '../x')).rejects.toBeInstanceOf(NativeImportError);
    await expect(source.read('/work/demo', 'missing')).resolves.toBeNull();
  });
});
