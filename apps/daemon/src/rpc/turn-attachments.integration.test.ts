import { createHash, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { DaemonErrorCode } from '@agentgo/proto/daemon';
import { ConnectError } from '@connectrpc/connect';
import { buildDurableTranscript } from '@agentgo/core/transcript';
import type { DaemonClient } from '@agentgo/client/daemon';
import { daemonBusinessCode } from '../testing/errors.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { durableEvents, waitForIdle } from '../testing/projection.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=',
  'base64',
);
const daemons: TestDaemon[] = [];
afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function daemon(): Promise<TestDaemon> {
  const instance = await startTestDaemon('happy');
  daemons.push(instance);
  return instance;
}

interface UploadedAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
}

async function upload(
  client: DaemonClient,
  sessionId: string,
  bytes: Buffer = PNG,
): Promise<UploadedAttachment> {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const begun = await client.beginAttachment({
    sessionId,
    clientTurnId: 'upload-turn',
    clientAttachmentId: `local-${randomUUID()}`,
    name: 'screenshot.png',
    mimeType: 'image/png',
    size: BigInt(bytes.byteLength),
    sha256,
  });
  await client.appendAttachment({
    uploadId: begun.uploadId,
    offset: 0n,
    data: bytes,
  });
  const committed = await client.commitAttachment({ uploadId: begun.uploadId });
  const attachment = committed.attachment;
  if (attachment === undefined) throw new Error('attachment missing');
  return {
    id: attachment.id,
    name: attachment.name,
    mimeType: attachment.mimeType,
    size: Number(attachment.size),
    sha256: attachment.sha256,
  };
}

async function expectConnectError(
  promise: Promise<unknown>,
  code: DaemonErrorCode,
  message?: string,
): Promise<void> {
  let error: unknown;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(ConnectError);
  expect(daemonBusinessCode(error)).toBe(code);
  if (message !== undefined) {
    expect((error as ConnectError).message).toContain(message);
  }
}

async function createSession(testDaemon: TestDaemon): Promise<string> {
  const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
  const sessionId = created.session?.id;
  if (sessionId === undefined) throw new Error('session missing');
  return sessionId;
}

describe('[session-chat/start-turn-binds-images] 图片附件绑定', () => {
  it('纯图片 turn 绑定附件，事件只含元数据', async () => {
    const testDaemon = await daemon();
    const sessionId = await createSession(testDaemon);
    const attachment = await upload(testDaemon.client, sessionId);

    const started = await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'image-turn-1',
      input: '',
      attachmentIds: [attachment.id],
    });
    expect(started.turn?.id).toBeTruthy();
    await waitForIdle(testDaemon, sessionId);

    const events = durableEvents(testDaemon, sessionId);
    const turnStarted = events.find(
      (event) => event.type === 'turn.started' && event.turnId === started.turn?.id,
    );
    expect(turnStarted).toBeDefined();
    const payload = (turnStarted?.payload ?? {}) as Record<string, unknown>;
    expect(payload.attachments).toEqual([attachment]);
    expect(JSON.stringify(payload)).not.toContain(PNG.toString('base64').slice(0, 32));

    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.title).toBe('screenshot.png');

    const items = buildDurableTranscript(events);
    const user = items.find((item) => item.type === 'user');
    expect(user).toMatchObject({ text: '', attachments: [attachment] });
  });

  it('[session-chat/start-turn-unknown-attachment] 拒绝未知或跨会话附件', async () => {
    const testDaemon = await daemon();
    const owner = await createSession(testDaemon);
    const other = await createSession(testDaemon);
    const attachment = await upload(testDaemon.client, owner);

    await expectConnectError(
      testDaemon.client.startTurn({
        sessionId: owner,
        clientTurnId: 'unknown-attachment',
        input: 'hello',
        attachmentIds: [randomUUID()],
      }),
      DaemonErrorCode.NOT_FOUND,
    );
    await expectConnectError(
      testDaemon.client.startTurn({
        sessionId: other,
        clientTurnId: 'cross-session-attachment',
        input: 'hello',
        attachmentIds: [attachment.id],
      }),
      DaemonErrorCode.NOT_FOUND,
    );
  });

  it('[session-chat/start-turn-empty-rejected] 空文本且无附件被拒绝', async () => {
    const testDaemon = await daemon();
    const sessionId = await createSession(testDaemon);
    await expectConnectError(
      testDaemon.client.startTurn({
        sessionId,
        clientTurnId: 'empty-turn',
        input: '   ',
      }),
      DaemonErrorCode.INVALID_ARGUMENT,
    );
  });

  it('[session-chat/start-turn-attachment-idempotent] 重复 clientTurnId 不重复绑定', async () => {
    const testDaemon = await daemon();
    const sessionId = await createSession(testDaemon);
    const attachment = await upload(testDaemon.client, sessionId);

    const first = await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'duplicate-turn',
      input: '',
      attachmentIds: [attachment.id],
    });
    const second = await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'duplicate-turn',
      input: '',
      attachmentIds: [attachment.id],
    });
    expect(second.turn?.id).toBe(first.turn?.id);
    await waitForIdle(testDaemon, sessionId);

    const startedEvents = durableEvents(testDaemon, sessionId).filter(
      (event) => event.type === 'turn.started' && event.turnId === first.turn?.id,
    );
    expect(startedEvents).toHaveLength(1);
  });
});

describe('[session-chat/command-with-images-rejected] 命令轮拒绝图片', () => {
  it('不创建 turn 且保留命令语义', async () => {
    const testDaemon = await daemon();
    const sessionId = await createSession(testDaemon);
    const attachment = await upload(testDaemon.client, sessionId);

    await expectConnectError(
      testDaemon.client.startTurn({
        sessionId,
        clientTurnId: 'command-with-image',
        input: '/help',
        attachmentIds: [attachment.id],
      }),
      DaemonErrorCode.FAILED_PRECONDITION,
      'attachments_not_supported_for_command',
    );

    const events = durableEvents(testDaemon, sessionId);
    expect(
      events.some(
        (event) =>
          event.type === 'turn.started' &&
          (event.payload as { clientTurnId?: string }).clientTurnId === 'command-with-image',
      ),
    ).toBe(false);
  });
});

describe('[session-chat/images-limit-exceeded] 本轮附件数量上限', () => {
  it('超过 4 张时拒绝启动 turn', async () => {
    const testDaemon = await daemon();
    const sessionId = await createSession(testDaemon);
    const attachments: UploadedAttachment[] = [];
    for (let index = 0; index < 5; index += 1) {
      attachments.push(await upload(testDaemon.client, sessionId));
    }
    await expectConnectError(
      testDaemon.client.startTurn({
        sessionId,
        clientTurnId: 'too-many-images',
        input: 'hello',
        attachmentIds: attachments.map((attachment) => attachment.id),
      }),
      DaemonErrorCode.INVALID_ARGUMENT,
      'attachment_limit_exceeded',
    );
  });
});
