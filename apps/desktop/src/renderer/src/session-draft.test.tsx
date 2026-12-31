import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SessionStatus } from '@agentgo/proto/daemon';
import type { Session } from '@agentgo/client/daemon';
import { App } from './App.js';
import { createMemoryDesktopDraftStore } from './lib/session-draft-store.js';
import { MemoryStorage, createFakeDaemon, desktopSettings, fakeSession } from './test-utils.js';

function session(id: string, title: string): Session {
  return {
    ...fakeSession,
    id,
    title,
    status: SessionStatus.COMPLETED,
    projectId: 'project-1',
    projectPath: '/tmp/demo',
  } as unknown as Session;
}

function pngFile(name = 'shot.png'): File {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const file = new File([bytes], name, { type: 'image/png' });
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => bytes.buffer as ArrayBuffer,
  });
  return file;
}

beforeAll(() => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:draft-test'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: vi.fn(),
  });
});

afterAll(() => {
  vi.restoreAllMocks();
});

async function openSession(id: string): Promise<HTMLTextAreaElement> {
  fireEvent.click(await screen.findByTestId(`session-${id}`));
  return (await screen.findByTestId('chat-input')) as HTMLTextAreaElement;
}

describe('[desktop-chat/draft-return-text] [desktop-chat/draft-restart-text] 文字草稿随会话保留', () => {
  it('切换会话不串用，重建应用后恢复原样文字', async () => {
    const sessions = [session('session-1', 'Alpha'), session('session-2', 'Beta')];
    const store = createMemoryDesktopDraftStore();
    const first = render(
      <App
        daemonClient={createFakeDaemon({ sessions, session: sessions[0]! }).client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
        draftStore={store}
      />,
    );
    const alpha = await openSession('session-1');
    fireEvent.change(alpha, { target: { value: '  keep me  ' } });

    const beta = await openSession('session-2');
    await waitFor(() => expect(beta.value).toBe(''));
    fireEvent.change(beta, { target: { value: 'beta draft' } });

    const alphaAgain = await openSession('session-1');
    await waitFor(() => expect(alphaAgain.value).toBe('  keep me  '));
    first.unmount();

    render(
      <App
        daemonClient={createFakeDaemon({ sessions, session: sessions[0]! }).client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
        draftStore={store}
      />,
    );
    const restored = await openSession('session-1');
    await waitFor(() => expect(restored.value).toBe('  keep me  '));
  });
});

describe('[desktop-chat/draft-images] 待发送图片随草稿恢复并重新上传', () => {
  it('离开后返回仍显示图片，重启后也能恢复', async () => {
    const sessions = [session('session-1', 'Alpha'), session('session-2', 'Beta')];
    const store = createMemoryDesktopDraftStore();
    const daemon = createFakeDaemon({ sessions, session: sessions[0]! });
    const first = render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
        draftStore={store}
      />,
    );
    await openSession('session-1');
    fireEvent.change(screen.getByTestId('image-file-input'), {
      target: { files: [pngFile('draft.png')] },
    });
    await waitFor(() => expect(document.querySelectorAll('.pending-image')).toHaveLength(1));

    await openSession('session-2');
    await waitFor(() => expect(document.querySelectorAll('.pending-image')).toHaveLength(0));
    await openSession('session-1');
    await waitFor(() => expect(document.querySelectorAll('.pending-image')).toHaveLength(1));
    first.unmount();

    render(
      <App
        daemonClient={createFakeDaemon({ sessions, session: sessions[0]! }).client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
        draftStore={store}
      />,
    );
    await openSession('session-1');
    await waitFor(() => expect(document.querySelectorAll('.pending-image')).toHaveLength(1));
  });
});


describe('[desktop-chat/draft-send-failure] 发送失败恢复文字草稿', () => {
  it('提交后服务端拒绝时恢复，并再次离开返回仍可见', async () => {
    const sessions = [session('session-1', 'Alpha'), session('session-2', 'Beta')];
    const store = createMemoryDesktopDraftStore();
    const daemon = createFakeDaemon({ sessions, session: sessions[0]! });
    (daemon.client as unknown as { startTurn: () => Promise<never> }).startTurn = vi.fn(
      async () => {
        throw new Error('rejected');
      },
    );
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
        draftStore={store}
      />,
    );
    const input = await openSession('session-1');
    fireEvent.change(input, { target: { value: 'retry me' } });
    fireEvent.click(screen.getByTestId('send'));
    await waitFor(() => expect(input.value).toBe('retry me'));

    const beta = await openSession('session-2');
    await waitFor(() => expect(beta.value).toBe(''));
    const back = await openSession('session-1');
    await waitFor(() => expect(back.value).toBe('retry me'));
  });
});
