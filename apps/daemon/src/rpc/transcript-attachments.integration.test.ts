import { createHash, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { buildDurableTranscript } from '@agentgo/core/transcript';
import type { DaemonClient } from '@agentgo/client/daemon';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { durableEvents, waitForIdle } from '../testing/projection.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=',
  'base64',
);
const PNG_SHA = createHash('sha256').update(PNG).digest('hex');

const daemons: TestDaemon[] = [];
afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function daemon(): Promise<TestDaemon> {
  const instance = await startTestDaemon('happy');
  daemons.push(instance);
  return instance;
}

async function createSession(testDaemon: TestDaemon): Promise<string> {
  const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
  const sessionId = created.session?.id;
  if (sessionId === undefined) throw new Error('session missing');
  return sessionId;
}

async function upload(client: DaemonClient, sessionId: string): Promise<{
  id: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
}> {
  const begun = await client.beginAttachment({
    sessionId,
    clientTurnId: 'reopen-turn',
    clientAttachmentId: `local-${randomUUID()}`,
    name: 'screenshot.png',
    mimeType: 'image/png',
    size: BigInt(PNG.byteLength),
    sha256: PNG_SHA,
  });
  await client.appendAttachment({
    uploadId: begun.uploadId,
    offset: 0n,
    data: PNG,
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

describe('[desktop-chat/image-reopen] 重开会话图片恢复', () => {
  it('从 durable 事件重建用户消息的附件元数据', async () => {
    const testDaemon = await daemon();
    const sessionId = await createSession(testDaemon);
    const attachment = await upload(testDaemon.client, sessionId);

    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'reopen-image',
      input: '',
      attachmentIds: [attachment.id],
    });
    await waitForIdle(testDaemon, sessionId);

    const page = await testDaemon.client.listSessionEvents({
      sessionId,
      afterSeq: 0n,
      limit: 500,
    });
    const started = page.events.find((event) => event.type === 'turn.started');
    expect(started).toBeDefined();
    const payload = JSON.parse(started?.payloadJson ?? '{}') as Record<string, unknown>;
    expect(payload.attachments).toEqual([attachment]);

    const items = buildDurableTranscript(durableEvents(testDaemon, sessionId));
    const user = items.find((item) => item.type === 'user');
    expect(user).toMatchObject({
      type: 'user',
      text: '',
      attachments: [attachment],
    });
  });
});
