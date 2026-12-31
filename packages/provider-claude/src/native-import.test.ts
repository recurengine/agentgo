import { utimesSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NativeImportError } from '@agentgo/provider';
import { createClaudeNativeSessionSource } from './native-import.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup(): Promise<{
  home: string;
  configDir: string;
  projectDir: string;
}> {
  const home = await mkdtemp(join(tmpdir(), 'agentgo-claude-import-'));
  dirs.push(home);
  const configDir = join(home, '.claude');
  const projectDir = join(configDir, 'projects', '-work-demo');
  await mkdir(projectDir, { recursive: true });
  return { home, configDir, projectDir };
}

function line(value: Record<string, unknown>): string {
  return `${JSON.stringify(value)}\n`;
}

describe('[agent-session-import/source-claude] Claude 原生会话发现与读取', () => {
  it('扫描项目与会话元数据', async () => {
    const { configDir, projectDir } = await setup();
    await writeFile(
      join(projectDir, 'n1.jsonl'),
      line({
        type: 'user',
        uuid: 'u1',
        parentUuid: null,
        timestamp: '2026-01-01T00:00:00.000Z',
        cwd: '/work/demo',
        sessionId: 'n1',
        version: '2.1.0',
        message: { role: 'user', content: '第一行问题' },
      }) +
        line({
          type: 'assistant',
          uuid: 'a1',
          timestamp: '2026-01-01T00:00:05.000Z',
          cwd: '/work/demo',
          sessionId: 'n1',
          message: { role: 'assistant', content: [{ type: 'text', text: '回答' }] },
        }) +
        line({ type: 'ai-title', aiTitle: '演示会话', sessionId: 'n1' }),
    );
    await writeFile(join(projectDir, 'ignored.txt'), 'nope');
    const source = createClaudeNativeSessionSource({ configDir, homeDir: '' });
    const projects = await source.scan();
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({
      key: '-work-demo',
      path: '/work/demo',
      name: 'demo',
      updatedAt: Date.parse('2026-01-01T00:00:05.000Z'),
    });
    expect(projects[0]?.sessions).toEqual([
      {
        id: 'n1',
        title: '演示会话',
        preview: '第一行问题',
        createdAt: Date.parse('2026-01-01T00:00:00.000Z'),
        updatedAt: Date.parse('2026-01-01T00:00:05.000Z'),
        lastUserMessageAt: Date.parse('2026-01-01T00:00:00.000Z'),
      },
    ]);
  });

  it('项目与会话路径取会话起始 cwd，忽略中途切换的子目录', async () => {
    const { configDir, projectDir } = await setup();
    await writeFile(
      join(projectDir, 'a-other.jsonl'),
      line({
        type: 'user',
        timestamp: '2026-01-02T00:00:00.000Z',
        cwd: '/work/other',
        sessionId: 'a-other',
        message: { role: 'user', content: '别的起始目录' },
      }),
    );
    await writeFile(
      join(projectDir, 'b-demo.jsonl'),
      line({
        type: 'user',
        timestamp: '2026-01-01T00:00:00.000Z',
        cwd: '/work/demo',
        sessionId: 'b-demo',
        message: { role: 'user', content: '起始目录' },
      }) +
        line({
          type: 'assistant',
          timestamp: '2026-01-01T00:00:05.000Z',
          cwd: '/work/demo/sub',
          sessionId: 'b-demo',
          message: { role: 'assistant', content: [{ type: 'text', text: '进子目录' }] },
        }),
    );
    const source = createClaudeNativeSessionSource({ configDir, homeDir: '' });
    const projects = await source.scan();
    expect(projects[0]).toMatchObject({
      key: '-work-demo',
      path: '/work/demo',
      name: 'demo',
    });
    const payload = await source.read('-work-demo', 'b-demo');
    expect(payload?.workspacePath).toBe('/work/demo');
  });

  it('仅有标题的会话用整数文件时间兜底', async () => {
    const { configDir, projectDir } = await setup();
    const file = join(projectDir, 'n3.jsonl');
    await writeFile(
      join(projectDir, 'n3.jsonl'),
      line({ type: 'ai-title', aiTitle: '空会话', sessionId: 'n3' }),
    );
    utimesSync(file, 1_795_764_122.467, 1_795_764_122.467);
    const source = createClaudeNativeSessionSource({ configDir, homeDir: '' });
    const projects = await source.scan();
    const session = projects[0]?.sessions[0];
    expect(session?.title).toBe('空会话');
    expect(Number.isInteger(session?.createdAt)).toBe(true);
    expect(Number.isInteger(session?.updatedAt)).toBe(true);
    expect(Number.isInteger(session?.lastUserMessageAt)).toBe(true);
    expect(projects[0]?.updatedAt).toBe(session?.updatedAt);
    const payload = await source.read('-work-demo', 'n3');
    expect(Number.isInteger(payload?.createdAt)).toBe(true);
    expect(Number.isInteger(payload?.updatedAt)).toBe(true);
    expect(Number.isInteger(payload?.lastUserMessageAt)).toBe(true);
  });

  it('大文件仍从尾部读到 ai-title', async () => {
    const { configDir, projectDir } = await setup();
    const padding = 'x'.repeat(1024);
    let content = line({
      type: 'user',
      uuid: 'u1',
      timestamp: '2026-02-01T00:00:00.000Z',
      cwd: '/work/big',
      sessionId: 'n2',
      message: { role: 'user', content: '开头' },
    });
    while (content.length < 300 * 1024) {
      content += line({ type: 'file-history-snapshot', padding });
    }
    content += line({ type: 'ai-title', aiTitle: '大文件标题', sessionId: 'n2' });
    await writeFile(join(projectDir, 'n2.jsonl'), content);
    const source = createClaudeNativeSessionSource({ configDir, homeDir: '' });
    const projects = await source.scan();
    expect(projects[0]?.sessions[0]?.title).toBe('大文件标题');
  });

  it('read 返回主会话与子代理文件', async () => {
    const { configDir, projectDir } = await setup();
    const subagents = join(projectDir, 'n1', 'subagents');
    await mkdir(subagents, { recursive: true });
    await writeFile(
      join(projectDir, 'n1.jsonl'),
      line({
        type: 'user',
        timestamp: '2026-01-01T00:00:00.000Z',
        cwd: '/work/demo',
        sessionId: 'n1',
        version: '2.1.0',
        message: { role: 'user', content: 'hello' },
      }),
    );
    await writeFile(join(subagents, 'agent-a.jsonl'), line({ type: 'assistant' }));
    const source = createClaudeNativeSessionSource({ configDir, homeDir: '' });
    const payload = await source.read('-work-demo', 'n1');
    expect(payload).toMatchObject({
      kind: 'claude-jsonl',
      nativeSessionId: 'n1',
      workspacePath: '/work/demo',
      provider: 'anthropic',
      title: 'hello',
      agentVersion: '2.1.0',
    });
    expect(payload?.files?.map((file) => file.subpath ?? '')).toEqual([
      '',
      'subagents/agent-a',
    ]);
  });

  it('拒绝非法引用并对缺失会话返回 null', async () => {
    const { configDir } = await setup();
    const source = createClaudeNativeSessionSource({ configDir, homeDir: '' });
    await expect(source.read('..', 'n1')).rejects.toBeInstanceOf(NativeImportError);
    await expect(source.read('-work-demo', '../n1')).rejects.toBeInstanceOf(
      NativeImportError,
    );
    await expect(source.read('-work-demo', 'missing')).resolves.toBeNull();
  });

  it('没有存储目录时返回空列表', async () => {
    const home = await mkdtemp(join(tmpdir(), 'agentgo-claude-empty-'));
    dirs.push(home);
    const source = createClaudeNativeSessionSource({
      configDir: join(home, 'missing'),
      homeDir: home,
    });
    await expect(source.scan()).resolves.toEqual([]);
  });
});
