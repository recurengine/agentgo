import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findAgentBinary, findSpawnableClaudeBinary } from './binary.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function binDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-agent-binary-'));
  dirs.push(dir);
  return dir;
}

describe('[agents-management/detect] Agent 可执行文件查找', () => {
  it('在 PATH 中查找可执行文件，跳过不可执行文件与同名目录', async () => {
    const nonExecutable = await binDir();
    const nested = await binDir();
    const executable = await binDir();
    await writeFile(join(nonExecutable, 'claude'), '#!/bin/sh\n', { mode: 0o644 });
    await mkdir(join(nested, 'claude'));
    await writeFile(join(executable, 'claude'), '#!/bin/sh\n', { mode: 0o755 });

    expect(findAgentBinary('claude', { PATH: nonExecutable })).toBeNull();
    expect(findAgentBinary('claude', { PATH: nested })).toBeNull();
    expect(
      findAgentBinary('claude', {
        PATH: [nonExecutable, nested, executable].join(delimiter),
      }),
    ).toBe(join(executable, 'claude'));
  });

  it('AGENTGO_AGENT_BIN_DIR 优先于 PATH', async () => {
    const managed = await binDir();
    const pathDir = await binDir();
    await writeFile(join(managed, 'claude'), '#!/bin/sh\n', { mode: 0o755 });
    await writeFile(join(pathDir, 'claude'), '#!/bin/sh\n', { mode: 0o755 });
    expect(
      findAgentBinary('claude', {
        AGENTGO_AGENT_BIN_DIR: managed,
        PATH: pathDir,
      }),
    ).toBe(join(managed, 'claude'));
  });

  it('Windows 下尝试 .cmd 与 .exe 后缀', async () => {
    const dir = await binDir();
    await writeFile(join(dir, 'claude.cmd'), '@echo off\n', { mode: 0o755 });
    expect(findAgentBinary('claude', { PATH: dir }, 'win32')).toBe(join(dir, 'claude.cmd'));
    expect(findAgentBinary('claude', { PATH: dir }, 'darwin')).toBeNull();
  });

  it('未找到时返回 null', async () => {
    const dir = await binDir();
    expect(findAgentBinary('claude', { PATH: dir })).toBeNull();
    expect(findAgentBinary('claude', {})).toBeNull();
  });

  it('非 Windows 平台直接返回可 spawn 的 claude 路径', async () => {
    const dir = await binDir();
    await writeFile(join(dir, 'claude'), '#!/bin/sh\n', { mode: 0o755 });
    expect(findSpawnableClaudeBinary({ PATH: dir }, 'darwin')).toBe(join(dir, 'claude'));
  });

  it('Windows 下不返回 .cmd，解析 npm 安装的原生 claude.exe', async () => {
    const dir = await binDir();
    await writeFile(join(dir, 'claude.cmd'), '@echo off\n', { mode: 0o755 });
    expect(findSpawnableClaudeBinary({ PATH: dir }, 'win32')).toBeNull();

    const npmBin = join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin');
    await mkdir(npmBin, { recursive: true });
    await writeFile(join(npmBin, 'claude.exe'), 'MZ', { mode: 0o755 });
    expect(findSpawnableClaudeBinary({ PATH: dir }, 'win32')).toBe(join(npmBin, 'claude.exe'));
  });
});
