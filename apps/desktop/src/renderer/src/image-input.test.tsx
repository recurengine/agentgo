import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  createSessionViaNewChat,
  desktopSettings,
  daemonEvent,
  type FakeDaemon,
} from './test-utils.js';

beforeAll(() => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:test-url'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: vi.fn(),
  });
});

function pngFile(name = 'shot.png'): File {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const file = new File([bytes], name, { type: 'image/png' });
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => bytes.buffer as ArrayBuffer,
  });
  return file;
}

function nonImageFile(name: string, type = 'text/markdown'): File {
  return new File(['hello'], name, { type });
}

function attachmentElement(selector: string): HTMLElement {
  const element = document.querySelector(selector);
  if (!(element instanceof HTMLElement)) throw new Error(`missing element: ${selector}`);
  return element;
}

async function renderSession(daemon: FakeDaemon): Promise<void> {
  render(
    <App
      daemonClient={daemon.client}
      initialSettings={desktopSettings()}
      storage={new MemoryStorage()}
    />,
  );
  await createSessionViaNewChat();
  await waitFor(() =>
    expect(screen.getByTestId('session-status').textContent).toBe('completed'),
  );
}

function addFiles(files: File[]): void {
  fireEvent.change(screen.getByTestId('image-file-input'), {
    target: { files },
  });
}

async function waitForReadyImage(): Promise<void> {
  await waitFor(() => {
    expect(document.querySelector('.pending-image.is-ready')).not.toBeNull();
  });
}

describe('[desktop-chat/composer-image-paste] 桌面图片输入', () => {
  it('支持粘贴、拖拽、文件选择与删除', async () => {
    const daemon = createFakeDaemon();
    await renderSession(daemon);

    addFiles([pngFile('picker.png')]);
    await waitFor(() =>
      expect(document.querySelectorAll('.pending-image')).toHaveLength(1),
    );

    fireEvent.paste(screen.getByTestId('chat-input'), {
      clipboardData: {
        items: [
          { kind: 'file', type: 'image/png', getAsFile: () => pngFile('paste.png') },
        ],
      },
    });
    await waitFor(() =>
      expect(document.querySelectorAll('.pending-image')).toHaveLength(2),
    );

    fireEvent.drop(screen.getByTestId('composer'), {
      dataTransfer: { files: [pngFile('drop.png')], types: ['Files'] },
    });
    await waitFor(() =>
      expect(document.querySelectorAll('.pending-image')).toHaveLength(3),
    );

    const remove = attachmentElement('[data-testid^="pending-image-remove-"]');
    fireEvent.click(remove);
    await waitFor(() =>
      expect(document.querySelectorAll('.pending-image')).toHaveLength(2),
    );
  });

  it('[desktop-chat/composer-image-upload-progress] 上传中禁用发送，失败可重试', async () => {
    const daemon = createFakeDaemon();
    const append = daemon.client.appendAttachment as unknown as ReturnType<typeof vi.fn>;
    let release: (() => void) | undefined;
    append.mockImplementation(
      async (request: { offset: bigint; data: Uint8Array }) =>
        new Promise((resolve) => {
          release = () =>
            resolve({ accepted: request.offset + BigInt(request.data.byteLength) });
        }),
    );
    await renderSession(daemon);
    addFiles([pngFile('slow.png')]);
    await waitFor(() =>
      expect(document.querySelector('.pending-image.is-uploading')).not.toBeNull(),
    );
    expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(true);
    release?.();
    await waitForReadyImage();

    append.mockImplementation(async () => {
      throw new Error('upload failed');
    });
    addFiles([pngFile('broken.png')]);
    await waitFor(() =>
      expect(
        document.querySelector('[data-testid^="pending-image-retry-"]'),
      ).not.toBeNull(),
    );
    expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(true);

    append.mockImplementation(
      async (request: { offset: bigint; data: Uint8Array }) => ({
        accepted: request.offset + BigInt(request.data.byteLength),
      }),
    );
    const retry = attachmentElement('[data-testid^="pending-image-retry-"]');
    fireEvent.click(retry);
    await waitFor(() =>
      expect(document.querySelectorAll('.pending-image.is-ready')).toHaveLength(2),
    );
  });

  it('[desktop-chat/composer-image-limit] 超过 4 张被拒绝', async () => {
    const daemon = createFakeDaemon();
    await renderSession(daemon);
    addFiles([
      pngFile('1.png'),
      pngFile('2.png'),
      pngFile('3.png'),
      pngFile('4.png'),
      pngFile('5.png'),
    ]);
    await waitFor(() =>
      expect(screen.getByTestId('chat-notice').textContent).toContain('最多 4 张'),
    );
    expect(document.querySelectorAll('.pending-image')).toHaveLength(4);
  });
});

describe('[desktop-chat/image-only-send] 纯图片发送与展示', () => {
  it('纯图片可发送，非 vision 提示可见，点击打开查看器', async () => {
    const daemon = createFakeDaemon();
    await renderSession(daemon);
    addFiles([pngFile('photo.png')]);
    await waitFor(() =>
      expect(screen.getByTestId('attachment-hint').textContent).toContain(
        '可能无法看图',
      ),
    );
    await waitForReadyImage();
    expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByTestId('send'));
    await waitFor(() => expect(daemon.calls.startTurn).toHaveBeenCalled());
    expect(daemon.calls.startTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        input: '',
        attachmentIds: ['attachment-1'],
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('attachment-attachment-1')).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId('attachment-attachment-1'));
    await waitFor(() =>
      expect(screen.getByTestId('attachment-viewer')).toBeTruthy(),
    );
  });

});

describe('[desktop-chat/image-reopen] durable 图片消息', () => {
  it('从 turn.started 附件元数据渲染图片网格', async () => {
    const daemon = createFakeDaemon();
    await renderSession(daemon);
    const attachment = {
      id: 'attachment-9',
      name: 'shot.png',
      mimeType: 'image/png',
      size: 8,
      sha256: 'a'.repeat(64),
    };
    daemon.queue.push({
      ...daemonEvent('turn.started', {
        turnId: 'turn-1',
        clientTurnId: 'user-turn',
        attachments: [attachment],
      }),
      rowKind: 'daemon',
    });
    daemon.queue.push({
      ...daemonEvent('user', {}),
      rowKind: 'line',
      payloadJson: JSON.stringify({
        type: 'user',
        uuid: 'u-1',
        message: { role: 'user', content: '' },
      }),
    });

    await waitFor(
      () =>
        expect(
          screen.getByTestId('attachment-attachment-9').querySelector('img'),
        ).not.toBeNull(),
      { timeout: 3_000 },
    );
    fireEvent.click(screen.getByTestId('attachment-attachment-9'));
    await waitFor(() =>
      expect(screen.getByTestId('attachment-viewer')).toBeTruthy(),
    );
  });
});

describe('[desktop-chat/composer-file-path-drop] 拖入非图片文件插入路径', () => {
  const originalAgentgo = window.agentgo;

  beforeAll(() => {
    window.agentgo = {
      getPathForFile: (file: File) => {
        if (file.name === 'notes.md') return '/Users/a/notes.md';
        if (file.name === 'My Notes.md') return '/Users/a/My Notes.md';
        if (file.name === 'plan.pdf') return '/Users/a/plan.pdf';
        return '';
      },
    } as unknown as typeof window.agentgo;
  });

  afterAll(() => {
    window.agentgo = originalAgentgo;
  });

  it('拖入文件把绝对路径插入光标处，不调用附件上传', async () => {
    const daemon = createFakeDaemon();
    await renderSession(daemon);
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'look' } });
    input.setSelectionRange(0, 0);

    fireEvent.drop(screen.getByTestId('composer'), {
      dataTransfer: { files: [nonImageFile('notes.md')], types: ['Files'] },
    });

    await waitFor(() =>
      expect(input.value).toBe('/Users/a/notes.md look'),
    );
    expect(daemon.client.beginAttachment).not.toHaveBeenCalled();
  });

  it('多文件逐行插入，含空白路径加反引号', async () => {
    const daemon = createFakeDaemon();
    await renderSession(daemon);
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;

    fireEvent.drop(screen.getByTestId('composer'), {
      dataTransfer: {
        files: [nonImageFile('My Notes.md'), nonImageFile('plan.pdf')],
        types: ['Files'],
      },
    });

    await waitFor(() =>
      expect(input.value).toBe('`/Users/a/My Notes.md`\n/Users/a/plan.pdf'),
    );
  });

  it('图片与文件混合拖入分别处理', async () => {
    const daemon = createFakeDaemon();
    await renderSession(daemon);
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;

    fireEvent.drop(screen.getByTestId('composer'), {
      dataTransfer: {
        files: [pngFile('mixed.png'), nonImageFile('notes.md')],
        types: ['Files'],
      },
    });

    await waitFor(() =>
      expect(document.querySelectorAll('.pending-image')).toHaveLength(1),
    );
    expect(input.value).toContain('/Users/a/notes.md');
  });

  it('无法取得路径时提示且不破坏输入', async () => {
    const daemon = createFakeDaemon();
    await renderSession(daemon);
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'keep me' } });

    fireEvent.drop(screen.getByTestId('composer'), {
      dataTransfer: { files: [nonImageFile('unknown.bin')], types: ['Files'] },
    });

    await waitFor(() =>
      expect(screen.getByTestId('chat-notice').textContent).toContain(
        '无法读取拖入文件的路径',
      ),
    );
    expect(input.value).toBe('keep me');
    expect(daemon.client.beginAttachment).not.toHaveBeenCalled();
  });
});
