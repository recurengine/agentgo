import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { DaemonClient } from '@agentgo/client/daemon';
import { useSessionFilesView } from './use-session-files-view.js';
import type { SessionFileView } from '../sessions/types.js';

beforeAll(() => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:test-image'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: vi.fn(),
  });
});

function reply(path: string, content: string): {
  path: string;
  content: string;
  size: bigint;
  binary: boolean;
  truncated: boolean;
  error: string;
} {
  return {
    path,
    content,
    size: BigInt(content.length),
    binary: false,
    truncated: false,
    error: '',
  };
}

function file(path: string, size = 10, updatedAt = 1): SessionFileView {
  return { path, size, updatedAt };
}

function makeClient(
  handler: (request: { sessionId: string; path: string }) => Promise<ReturnType<typeof reply>>,
): { client: DaemonClient; readSessionFile: ReturnType<typeof vi.fn> } {
  const readSessionFile = vi.fn(handler);
  return { client: { readSessionFile } as unknown as DaemonClient, readSessionFile };
}

describe('[desktop-chat/file-preview-reset] 文件预览状态生命周期', () => {
  it('切换会话清空展开、选中与预览', async () => {
    const { client } = makeClient(async (request) => reply(request.path, 'hello'));
    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: string }) =>
        useSessionFilesView({ client, sessionId, files: [file('src/a.ts'), file('README.md')] }),
      { initialProps: { sessionId: 's1' } },
    );

    act(() => result.current.toggleFolder('src'));
    expect(result.current.expandedFolders.has('src')).toBe(true);
    act(() => result.current.toggleTree());
    expect(result.current.treeCollapsed).toBe(true);
    act(() => result.current.selectFile('src/a.ts'));
    await waitFor(() => expect(result.current.preview?.status).toBe('ready'));
    expect(result.current.activePath).toBe('src/a.ts');

    rerender({ sessionId: 's2' });
    await waitFor(() => expect(result.current.expandedFolders.size).toBe(0));
    expect(result.current.activePath).toBeNull();
    expect(result.current.preview).toBeNull();
    expect(result.current.treeCollapsed).toBe(false);
  });

  it('文件消失时清空选中与预览并剪掉目录', async () => {
    const { client } = makeClient(async (request) => reply(request.path, 'hello'));
    const { result, rerender } = renderHook(
      ({ files }: { files: SessionFileView[] }) =>
        useSessionFilesView({ client, sessionId: 's1', files }),
      { initialProps: { files: [file('src/a.ts'), file('README.md')] } },
    );

    act(() => result.current.toggleFolder('src'));
    act(() => result.current.selectFile('src/a.ts'));
    await waitFor(() => expect(result.current.preview?.status).toBe('ready'));

    rerender({ files: [file('README.md')] });
    await waitFor(() => expect(result.current.activePath).toBeNull());
    expect(result.current.preview).toBeNull();
    expect(result.current.expandedFolders.size).toBe(0);
  });

  it('文件元数据变化时重新读取', async () => {
    const readSessionFile = vi
      .fn()
      .mockResolvedValueOnce(reply('src/a.ts', 'one'))
      .mockResolvedValueOnce(reply('src/a.ts', 'two'));
    const client = { readSessionFile } as unknown as DaemonClient;
    const { result, rerender } = renderHook(
      ({ files }: { files: SessionFileView[] }) =>
        useSessionFilesView({ client, sessionId: 's1', files }),
      { initialProps: { files: [file('src/a.ts', 10, 1)] } },
    );

    act(() => result.current.toggleFolder('src'));
    act(() => result.current.selectFile('src/a.ts'));
    await waitFor(() => expect(result.current.preview?.content).toBe('one'));

    rerender({ files: [file('src/a.ts', 20, 2)] });
    await waitFor(() => expect(result.current.preview?.content).toBe('two'));
    expect(readSessionFile).toHaveBeenCalledTimes(2);
  });

  it('读取失败后重试成功', async () => {
    const readSessionFile = vi
      .fn()
      .mockRejectedValueOnce(new Error('读取失败'))
      .mockResolvedValueOnce(reply('src/a.ts', 'ok'));
    const client = { readSessionFile } as unknown as DaemonClient;
    const { result } = renderHook(() =>
      useSessionFilesView({ client, sessionId: 's1', files: [file('src/a.ts')] }),
    );

    act(() => result.current.selectFile('src/a.ts'));
    await waitFor(() => expect(result.current.preview?.status).toBe('error'));
    expect(result.current.preview?.error).toBe('读取失败');

    act(() => result.current.retryPreview());
    await waitFor(() => expect(result.current.preview?.status).toBe('ready'));
    expect(result.current.preview?.content).toBe('ok');
  });

  it('图片按路径缓存，切换会话 revoke object URL', async () => {
    const readSessionFileImage = vi.fn(async (request: { path: string }) => ({
      path: request.path,
      data: new Uint8Array([1, 2, 3]),
      mimeType: 'image/png',
      size: BigInt(3),
      error: '',
    }));
    const client = {
      readSessionFile: vi.fn(),
      readSessionFileImage,
    } as unknown as DaemonClient;
    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: string }) =>
        useSessionFilesView({ client, sessionId, files: [file('img/a.png')] }),
      { initialProps: { sessionId: 's1' } },
    );

    const first = await result.current.loadMedia('img/a.png');
    const second = await result.current.loadMedia('img/a.png');
    expect(first).toBe('blob:test-image');
    expect(second).toBe('blob:test-image');
    expect(readSessionFileImage).toHaveBeenCalledTimes(1);

    rerender({ sessionId: 's2' });
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test-image'));
  });
});
