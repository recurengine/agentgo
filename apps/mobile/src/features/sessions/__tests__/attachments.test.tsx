import { Alert, Platform } from 'react-native';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { renderWithRelay } from '../../../testing/render.js';
import * as Intake from '../../../platform/file-intake';
import { File, Paths } from 'expo-file-system';
import * as ImageManipulator from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import type { MobileEvent } from '@agentgo/core/mobile';
import { emptySessionDraft, sanitizeSessionDraft, sanitizeSessionQueue, sessionDraftKey, type SessionDraft, type SessionQueuedPrompt } from '@agentgo/core/session-draft';
import type { MobileRelayClient, MobileRelayOptions } from '../../../platform/relay';
import { SessionScreen } from '../SessionScreen';
import type { SessionDraftStore } from '../../../platform/session-drafts';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=',
  'base64',
);
const PNG_BASE64 = PNG.toString('base64');

type Screen = Awaited<ReturnType<typeof renderWithRelay>>;

const relayOptions = {
  serverUrl: 'http://127.0.0.1:1',
  computerId: 'c1',
  getAccessToken: async () => 'token',
  deviceId: 'd1',
  pairingKey: 'pairing-key',
};

class FakeRelay {
  static latest: FakeRelay | null = null;
  static chunkError: string | undefined;
  static startTurnError: string | undefined;
  static events: MobileEvent[] = [];
  options: MobileRelayOptions;
  requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  private attachmentSeq = 0;

  constructor(options: MobileRelayOptions) {
    this.options = options;
    FakeRelay.latest = this;
  }

  connect(): Promise<void> {
    return Promise.resolve().then(() => this.options.onConnected?.());
  }

  request(method: string, params: Record<string, unknown>): Promise<unknown> {
    this.requests.push({ method, params });
    switch (method) {
      case 'get_ai_recipient':
        return Promise.resolve({ id: 'a'.repeat(64), provider: 'Fake', model: 'demo', origin: '', idle: false });
      case 'get_session':
        return Promise.resolve({
          session: {
            id: 's1',
            agentId: 'fake-agent',
            status: 'completed',
            title: 'Demo',
            createdAt: 1,
            updatedAt: 1,
            lastUserMessageAt: 1,
            lastSeq: 0,
          },
          storeEpoch: 'epoch-1',
        });
      case 'list_agents':
        return Promise.resolve({
          agents: [
            {
              id: 'fake-agent',
              name: 'Fake Agent',
              version: '1.0.0',
              inboundProtocol: 'fake',
              switchMode: 'perTurn',
              toolCalling: true,
              vision: false,
              reasoning: false,
              modelSwitch: true,
              modes: ['default'],
            },
          ],
        });
      case 'list_models':
        return Promise.resolve({
          models: [
            {
              model: { providerId: 'fake', modelId: 'one' },
              state: 'available',
              reasons: [],
              route: 'native',
              effectiveEffortLevels: ['low', 'medium', 'high'],
              providerName: 'Fake',
              providerOfficial: true,
              vision: true,
            },
          ],
        });
      case 'list_commands':
        return Promise.resolve({ commands: [], state: 'unsupported' });
      case 'stage_attachment_begin':
        return Promise.resolve({ uploadId: `upload-${this.attachmentSeq + 1}` });
      case 'stage_attachment_chunk':
        if (FakeRelay.chunkError !== undefined) {
          return Promise.reject(new Error(FakeRelay.chunkError));
        }
        return Promise.resolve({
          accepted:
            (params.offset as number) +
            Buffer.from(params.data as string, 'base64').byteLength,
        });
      case 'stage_attachment_commit': {
        this.attachmentSeq += 1;
        return Promise.resolve({
          attachment: {
            id: `attachment-${this.attachmentSeq}`,
            name: params.name ?? 'image.jpg',
            mimeType: params.mimeType ?? 'image/jpeg',
            size: params.size ?? PNG.byteLength,
            sha256: params.sha256 ?? 'a'.repeat(64),
          },
        });
      }
      case 'read_attachment':
        return Promise.resolve({
          data: PNG_BASE64,
          eof: true,
          totalSize: PNG.byteLength,
        });
      case 'start_turn':
        if (FakeRelay.startTurnError !== undefined) {
          return Promise.reject(new Error(FakeRelay.startTurnError));
        }
        return Promise.resolve({ turn: { id: 't1', status: 'running' } });
      default:
        return Promise.resolve({});
    }
  }

  subscribeSession(): void {}

  unsubscribeSession(): void {}

  listSessionEvents(
    _sessionId: string,
    params: { afterSeq?: number; beforeSeq?: number; limit?: number } = {},
  ): Promise<{ events: MobileEvent[]; lastSeq: number; firstSeq: number }> {
    const all = [...FakeRelay.events].sort((left, right) => left.seq - right.seq);
    const events =
      params.beforeSeq === undefined
        ? all.filter((event) => event.seq > (params.afterSeq ?? 0))
        : all.filter((event) => event.seq < params.beforeSeq!);
    return Promise.resolve({
      events,
      lastSeq: Math.max(0, ...all.map((event) => event.seq)),
      firstSeq: all[0]?.seq ?? 0,
    });
  }

  close(): void {}
}

afterEach(() => jest.restoreAllMocks());

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation((_title, _body, buttons) => {
    buttons?.find(({ text }) => text === '允许共享')?.onPress?.();
  });
  FakeRelay.chunkError = undefined;
  FakeRelay.startTurnError = undefined;
  FakeRelay.events = [];
  (ImagePicker.requestCameraPermissionsAsync as jest.Mock).mockResolvedValue({
    granted: true,
  });
  (ImagePicker.requestMediaLibraryPermissionsAsync as jest.Mock).mockResolvedValue({
    granted: true,
  });
  (ImagePicker.launchCameraAsync as jest.Mock).mockResolvedValue({
    canceled: true,
    assets: [],
  });
  (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValue({
    canceled: true,
    assets: [],
  });
  (ImageManipulator.manipulateAsync as jest.Mock).mockImplementation(
    async (uri: string) => ({ uri: `${uri}-jpeg`, width: 1, height: 1 }),
  );
  for (const name of ['pic.png', 'pic.heic-jpeg', 'camera.png']) {
    new File(Paths.cache, name).writeSync(PNG);
  }
  new File(Paths.cache, 'report').writeSync('%PDF-1.7');
});

function relay(): FakeRelay {
  const value = FakeRelay.latest;
  if (value === null) throw new Error('relay not created');
  return value;
}

async function renderScreen(draftStore?: SessionDraftStore): Promise<Screen> {
  const view = await renderWithRelay(
    <SessionScreen
      sessionId="s1"
      relayOptions={relayOptions}
      draftStore={draftStore}
      draftScope="test-scope"
      createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
    />,
  );
  await waitFor(() =>
    expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
  );
  await waitFor(() =>
    expect(view.getByTestId('session-status').props.children).toBe('completed'),
  );
  return view;
}

async function emit(view: Screen, event: MobileEvent): Promise<void> {
  FakeRelay.events.push(event);
  await act(async () => {
    relay().options.onSessionEventsChanged?.({
      sessionId: event.sessionId,
      lastSeq: event.seq,
    });
    await Promise.resolve();
  });
  expect(view).toBeTruthy();
}

const libraryAsset = {
  uri: new File(Paths.cache, 'pic.png').uri,
  fileName: 'pic.png',
  mimeType: 'image/png',
  fileSize: PNG.byteLength,
  width: 1,
  height: 1,
};

async function addLibraryImage(view: Screen): Promise<void> {
  (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValueOnce({
    canceled: false,
    assets: [libraryAsset],
  });
  await fireEvent.press(view.getByTestId('attach-image'));
  await fireEvent.press(view.getByTestId('image-picker-library'));
  await waitFor(() => expect(view.getByTestId('pending-images')).toBeTruthy());
  await waitFor(() =>
    expect(
      relay().requests.some((req) => req.method === 'stage_attachment_commit'),
    ).toBe(true),
  );
}

describe('[mobile-workspace/composer-image-library] 手机图片输入', () => {
  it('[mobile-workspace/document-compose] 选择文档、移除后再与图片一起发送', async () => {
    const file = { name: '报告.pdf', mimeType: 'application/pdf', uri: new File(Paths.cache, 'report').uri, size: 8 };
    jest.spyOn(Intake, 'pickFiles').mockResolvedValue([file]);
    const view = await renderScreen();
    const addFile = async () => {
      await fireEvent.press(view.getByTestId('attach-image'));
      const dismiss = view.getByTestId('attachment-sheet').props.onDismiss;
      await fireEvent.press(view.getByTestId('attachment-picker-files'));
      if (Platform.OS === 'ios') await act(async () => dismiss());
      await waitFor(() => expect(view.getByText(file.name)).toBeTruthy());
    };
    await addFile();
    expect(view.queryByTestId('attachment-hint')).toBeNull();
    await fireEvent.press(view.getByLabelText('移除附件'));
    expect(view.queryByText(file.name)).toBeNull();
    await addLibraryImage(view);
    await addFile();
    await waitFor(() => expect(relay().requests.filter(r => r.method === 'stage_attachment_commit')).toHaveLength(3));
    await fireEvent.press(view.getByTestId('send'));
    await waitFor(() => expect(relay().requests.find(r => r.method === 'start_turn')?.params)
      .toMatchObject({ attachmentIds: ['attachment-2', 'attachment-3'] }));
    expect(view.getByText(file.name)).toBeTruthy();
    expect(view.getByTestId('attachment-attachment-2')).toBeTruthy();
    expect(relay().requests.some(r => r.method === 'read_attachment' && r.params.attachmentId === 'attachment-3')).toBe(false);
  });

  it('从相册添加、显示非 vision 提示并仅图片发送', async () => {
    const view = await renderScreen();
    await addLibraryImage(view);
    expect(view.getByTestId('attachment-hint').props.children).toContain(
      '可能无法看图',
    );
    await fireEvent.press(view.getByTestId('send'));
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'start_turn')).toBe(true),
    );
    expect(
      relay().requests.find((req) => req.method === 'start_turn')?.params,
    ).toMatchObject({ input: '', attachmentIds: ['attachment-1'], aiRecipientId: 'a'.repeat(64) });
    await waitFor(() => expect(view.getByTestId('attachment-attachment-1')).toBeTruthy());
  });

  it('[mobile-workspace/ios-picker] 告知电脑暂存，取消选择无需图库权限且无上传', async () => {
    const view = await renderScreen();
    (ImagePicker.requestMediaLibraryPermissionsAsync as jest.Mock).mockClear();
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValueOnce({ canceled: true, assets: null });
    await fireEvent.press(view.getByTestId('attach-image'));
    expect(view.getByTestId('image-staging-notice')).toHaveTextContent(/配对电脑/);
    await fireEvent.press(view.getByTestId('image-picker-library'));
    expect(ImagePicker.requestMediaLibraryPermissionsAsync).not.toHaveBeenCalled();
    expect(relay().requests.some((req) => req.method === 'stage_attachment_begin')).toBe(false);
    await addLibraryImage(view);
    expect(ImagePicker.requestMediaLibraryPermissionsAsync).not.toHaveBeenCalled();
  });

  it('Android 拒绝照片权限不会继续打开相册或上传', async () => {
    const view = await renderScreen();
    const os = Platform.OS;
    try {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
      (ImagePicker.requestMediaLibraryPermissionsAsync as jest.Mock).mockResolvedValueOnce({ granted: false });
      (ImagePicker.launchImageLibraryAsync as jest.Mock).mockClear();
      await fireEvent.press(view.getByTestId('attach-image'));
      await fireEvent.press(view.getByTestId('image-picker-library'));
      await waitFor(() => expect(view.getByTestId('session-error')).toBeTruthy());
      expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
      expect(relay().requests.some((req) => req.method === 'stage_attachment_begin')).toBe(false);
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
    }
  });

  it('[mobile-workspace/composer-image-camera] 拍照添加图片', async () => {
    const view = await renderScreen();
    (ImagePicker.launchCameraAsync as jest.Mock).mockResolvedValueOnce({
      canceled: false,
      assets: [{ ...libraryAsset, uri: new File(Paths.cache, 'camera.png').uri, fileName: 'camera.png' }],
    });
    await fireEvent.press(view.getByTestId('attach-image'));
    await fireEvent.press(view.getByTestId('image-picker-camera'));
    await waitFor(() =>
      expect(
        relay().requests.some((req) => req.method === 'stage_attachment_commit'),
      ).toBe(true),
    );
  });

  it('[mobile-workspace/composer-image-permission-denied] 权限被拒有提示', async () => {
    (ImagePicker.requestCameraPermissionsAsync as jest.Mock).mockResolvedValueOnce({
      granted: false,
    });
    const view = await renderScreen();
    await fireEvent.press(view.getByTestId('attach-image'));
    await fireEvent.press(view.getByTestId('image-picker-camera'));
    await waitFor(() =>
      expect(view.getByTestId('session-error').props.children).toContain('权限'),
    );
    expect(
      relay().requests.some((req) => req.method === 'stage_attachment_begin'),
    ).toBe(false);
  });

  it('[mobile-workspace/composer-image-heic] HEIC 转 JPEG 后上传', async () => {
    const view = await renderScreen();
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValueOnce({
      canceled: false,
      assets: [
        {
          ...libraryAsset,
          uri: new File(Paths.cache, 'pic.heic').uri,
          fileName: 'pic.heic',
          mimeType: 'image/heic',
        },
      ],
    });
    await fireEvent.press(view.getByTestId('attach-image'));
    await fireEvent.press(view.getByTestId('image-picker-library'));
    await waitFor(() =>
      expect(
        relay().requests.some((req) => req.method === 'stage_attachment_begin'),
      ).toBe(true),
    );
    const begun = relay().requests.find(
      (req) => req.method === 'stage_attachment_begin',
    );
    expect(begun?.params).toMatchObject({
      mimeType: 'image/jpeg',
      name: 'pic.jpg',
    });
    expect(ImageManipulator.manipulateAsync).toHaveBeenCalled();
  });

  it('相册仍按原有 5 MiB 阈值压缩大图，文件分享上限独立', async () => {
    const view = await renderScreen();
    jest.mocked(ImageManipulator.manipulateAsync).mockClear();
    const asset = { ...libraryAsset, fileSize: 5 * 1024 * 1024 + 1 };
    new File(asset.uri + '-jpeg').writeSync(PNG);
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValueOnce({
      canceled: false, assets: [asset],
    });
    await fireEvent.press(view.getByTestId('attach-image'));
    await fireEvent.press(view.getByTestId('image-picker-library'));
    await waitFor(() => expect(relay().requests.some(r => r.method === 'stage_attachment_commit')).toBe(true));
    expect(ImageManipulator.manipulateAsync).toHaveBeenCalledTimes(1);
    expect(relay().requests.find(r => r.method === 'stage_attachment_begin')?.params)
      .toMatchObject({ name: 'pic.jpg', mimeType: 'image/jpeg' });
  });

  it('[mobile-workspace/composer-image-remove] 删除待发送图片', async () => {
    const view = await renderScreen();
    await addLibraryImage(view);
    await fireEvent.press(
      view.getByTestId(/pending-image-remove-/),
    );
    await waitFor(() => expect(view.queryByTestId('pending-images')).toBeNull());
  });

  it('[mobile-workspace/composer-image-upload-failure] 上传失败可重试', async () => {
    FakeRelay.chunkError = 'upload failed';
    const view = await renderScreen();
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValueOnce({
      canceled: false,
      assets: [libraryAsset],
    });
    await fireEvent.press(view.getByTestId('attach-image'));
    await fireEvent.press(view.getByTestId('image-picker-library'));
    await waitFor(() => expect(view.getByTestId(/pending-image-retry-/)).toBeTruthy());
    expect(view.getByTestId('send').props.accessibilityState?.disabled).toBe(true);

    FakeRelay.chunkError = undefined;
    await fireEvent.press(view.getByTestId(/pending-image-retry-/));
    await waitFor(() =>
      expect(
        relay().requests.filter((req) => req.method === 'stage_attachment_commit')
          .length,
      ).toBeGreaterThan(0),
    );
  });
});

describe('[mobile-workspace/mobile-image-grid] 手机图片展示', () => {
  it('从 durable 事件渲染图片网格并打开全屏查看器', async () => {
    const view = await renderScreen();
    const attachment = {
      id: 'attachment-9',
      name: 'shot.png',
      mimeType: 'image/png',
      size: PNG.byteLength,
      sha256: 'a'.repeat(64),
    };
    await emit(view, {
      seq: 1,
      sessionId: 's1',
      turnId: 't1',
      type: 'turn.started',
      payloadJson: JSON.stringify({ turnId: 't1', attachments: [attachment] }),
      createdAt: 1,
      rowKind: 'daemon',
    } as MobileEvent);
    await emit(view, {
      seq: 2,
      sessionId: 's1',
      turnId: 't1',
      type: 'user',
      payloadJson: JSON.stringify({
        type: 'user',
        uuid: 'u-1',
        message: { role: 'user', content: '' },
      }),
      createdAt: 2,
      rowKind: 'line',
    } as MobileEvent);

    await waitFor(() => expect(view.getByTestId('attachment-attachment-9')).toBeTruthy());
    await fireEvent.press(view.getByTestId('attachment-attachment-9'));
    expect(view.getByTestId('attachment-viewer')).toBeTruthy();
  });

});


describe('[mobile-workspace/queued-attachment] 运行中带附件发送排队', () => {
  it('[mobile-workspace/queued-attachment-flush] 本轮结束后自动作为新 turn 发送', async () => {
    const view = await renderScreen();
    await emit(view, {
      seq: 1, sessionId: 's1', turnId: 't1', type: 'turn.started',
      payloadJson: JSON.stringify({ turnId: 't1' }), createdAt: 1, rowKind: 'daemon',
    } as MobileEvent);
    await waitFor(() =>
      expect(view.getByTestId('session-status').props.children).toBe('running'),
    );
    await addLibraryImage(view);
    await fireEvent.changeText(view.getByTestId('chat-input'), 'follow up');
    await fireEvent.press(view.getByTestId('send'));

    await waitFor(() => expect(view.getByTestId('queued-prompts')).toBeTruthy());
    expect(relay().requests.some((req) => req.method === 'steer_turn')).toBe(false);
    expect(relay().requests.some((req) => req.method === 'start_turn')).toBe(false);
    expect(view.getByText('follow up')).toBeTruthy();
    expect(view.getByTestId('chat-input').props.value).toBe('');
    expect(view.queryByTestId('pending-images')).toBeNull();

    await emit(view, {
      seq: 2, sessionId: 's1', turnId: 't1', type: 'turn.completed',
      payloadJson: JSON.stringify({ turnId: 't1' }), createdAt: 2, rowKind: 'daemon',
    } as MobileEvent);
    await waitFor(() =>
      expect(relay().requests.filter((req) => req.method === 'start_turn')).toHaveLength(1),
    );
    expect(
      relay().requests.find((req) => req.method === 'start_turn')?.params,
    ).toMatchObject({ input: 'follow up', attachmentIds: ['attachment-1'] });
    await waitFor(() => expect(view.queryByTestId('queued-prompts')).toBeNull());
  });

  it('[mobile-workspace/queued-attachment-persist] 加载已保存的排队消息并自动发送', async () => {
    const store = new MemoryMobileDraftStore();
    store.queues.set(sessionDraftKey('test-scope', 's1'), [
      {
        id: 'q-saved',
        text: 'after reload',
        attachments: [
          {
            id: 'attachment-1',
            name: 'shot.png',
            mimeType: 'image/png',
            size: PNG.byteLength,
            sha256: 'a'.repeat(64),
          },
        ],
      },
    ]);
    const view = await renderWithRelay(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        draftStore={store}
        draftScope="test-scope"
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() =>
      expect(relay().requests.filter((req) => req.method === 'start_turn')).toHaveLength(1),
    );
    expect(
      relay().requests.find((req) => req.method === 'start_turn')?.params,
    ).toMatchObject({ input: 'after reload', attachmentIds: ['attachment-1'] });
    await waitFor(() => expect(view.queryByTestId('queued-prompts')).toBeNull());
  });

  it('[mobile-workspace/queued-attachment-failure] 自动发送失败保留队列并可重试', async () => {
    const view = await renderScreen();
    await emit(view, {
      seq: 1, sessionId: 's1', turnId: 't1', type: 'turn.started',
      payloadJson: JSON.stringify({ turnId: 't1' }), createdAt: 1, rowKind: 'daemon',
    } as MobileEvent);
    await waitFor(() =>
      expect(view.getByTestId('session-status').props.children).toBe('running'),
    );
    await addLibraryImage(view);
    await fireEvent.press(view.getByTestId('send'));
    await waitFor(() => expect(view.getByTestId('queued-prompts')).toBeTruthy());

    FakeRelay.startTurnError = 'boom';
    await emit(view, {
      seq: 2, sessionId: 's1', turnId: 't1', type: 'turn.completed',
      payloadJson: JSON.stringify({ turnId: 't1' }), createdAt: 2, rowKind: 'daemon',
    } as MobileEvent);
    await waitFor(() => expect(view.getByTestId('queued-prompt-error')).toBeTruthy());
    expect(view.getByTestId('queued-prompts')).toBeTruthy();

    FakeRelay.startTurnError = undefined;
    await fireEvent.press(view.getByTestId('queued-prompt-retry'));
    await waitFor(() =>
      expect(relay().requests.filter((req) => req.method === 'start_turn')).toHaveLength(2),
    );
    await waitFor(() => expect(view.queryByTestId('queued-prompts')).toBeNull());
  });
});

class MemoryMobileDraftStore implements SessionDraftStore {
  drafts = new Map<string, SessionDraft>();
  queues = new Map<string, SessionQueuedPrompt[]>();
  images = new Set<string>();
  async load(scope: string, sessionId: string): Promise<SessionDraft> {
    const draft = this.drafts.get(sessionDraftKey(scope, sessionId));
    return draft === undefined ? emptySessionDraft() : sanitizeSessionDraft(draft);
  }
  async save(scope: string, sessionId: string, draft: SessionDraft): Promise<void> {
    if (draft.text.length === 0 && draft.images.length === 0) {
      this.drafts.delete(sessionDraftKey(scope, sessionId));
    } else {
      this.drafts.set(sessionDraftKey(scope, sessionId), sanitizeSessionDraft(draft));
    }
  }
  async loadQueue(scope: string, sessionId: string): Promise<SessionQueuedPrompt[]> {
    return sanitizeSessionQueue(this.queues.get(sessionDraftKey(scope, sessionId)) ?? []);
  }
  async saveQueue(
    scope: string,
    sessionId: string,
    queue: readonly SessionQueuedPrompt[],
  ): Promise<void> {
    if (queue.length === 0) this.queues.delete(sessionDraftKey(scope, sessionId));
    else this.queues.set(sessionDraftKey(scope, sessionId), sanitizeSessionQueue(queue));
  }
  async saveImage(_scope: string, _sessionId: string, imageId: string, uri: string): Promise<string> {
    const file = new File(Paths.document, imageId);
    await new File(uri).copy(file);
    this.images.add(file.uri);
    return file.uri;
  }
  async imageExists(blobRef: string): Promise<boolean> {
    return this.images.has(blobRef);
  }
  async deleteImages(blobRefs: readonly string[]): Promise<void> {
    for (const ref of blobRefs) this.images.delete(ref);
  }
  async cleanup(): Promise<void> {}
}

describe('[mobile-workspace/draft-return-text] [mobile-workspace/draft-images] 手机会话草稿', () => {
  it('按 URI 复制到草稿后从本地副本重试，SVG 只显示文件名', async () => {
    const store = new MemoryMobileDraftStore();
    const source = new File(Paths.cache, 'figure.svg');
    source.writeSync('<svg/>');
    const file = { name: source.name, mimeType: 'image/svg+xml', uri: source.uri, size: source.size };
    jest.spyOn(Intake, 'pickFiles').mockResolvedValue([file]);
    const save = jest.spyOn(store, 'saveImage');
    FakeRelay.chunkError = 'offline';
    const view = await renderScreen(store);
    await fireEvent.press(view.getByTestId('attach-image'));
    const dismiss = view.getByTestId('attachment-sheet').props.onDismiss;
    await fireEvent.press(view.getByTestId('attachment-picker-files'));
    if (Platform.OS === 'ios') await act(async () => dismiss());
    await waitFor(() => expect(view.getByTestId(/pending-image-retry-/)).toBeTruthy());
    expect(save).toHaveBeenCalledWith('test-scope', 's1', expect.any(String), file.uri);
    expect(view.getByText(file.name)).toBeTruthy();
    expect(view.queryByTestId('attachment-hint')).toBeNull();
    source.delete();
    FakeRelay.chunkError = undefined;
    await fireEvent.press(view.getByTestId(/pending-image-retry-/));
    await waitFor(() => expect(relay().requests.some(r => r.method === 'stage_attachment_commit')).toBe(true));
    await fireEvent.press(view.getByTestId('send'));
    await waitFor(() => expect(relay().requests.some(r => r.method === 'start_turn')).toBe(true));
    expect(view.getByText(file.name)).toBeTruthy();
    expect(relay().requests.some(r => r.method === 'read_attachment')).toBe(false);
  });

  it('离开并重建页面后恢复文字和图片并继续上传', async () => {
    const store = new MemoryMobileDraftStore();
    const first = await renderScreen(store);
    await fireEvent.changeText(first.getByTestId('chat-input'), '  keep me  ');
    await addLibraryImage(first);
    await waitFor(() => expect(first.getByTestId('pending-images')).toBeTruthy());
    first.unmount();

    const second = await renderScreen(store);
    await waitFor(() =>
      expect(second.getByTestId('chat-input').props.value).toBe('  keep me  '),
    );
    await waitFor(() => expect(second.getByTestId('pending-images')).toBeTruthy());
    await waitFor(() =>
      expect(
        relay().requests.some((req) => req.method === 'stage_attachment_commit'),
      ).toBe(true),
    );
  });
});
