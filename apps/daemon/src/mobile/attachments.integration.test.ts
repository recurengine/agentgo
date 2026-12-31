import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ATTACHMENT_CHUNK_BYTES, MAX_ATTACHMENT_BYTES } from '@agentgo/core/attachments';
import { buildDurableTranscript } from '@agentgo/core/transcript';
import { afterEach, describe, expect, it } from 'vitest';
import type { MobileRequest } from '@agentgo/core/mobile';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { durableEvents, waitForIdle } from '../testing/projection.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=',
  'base64',
);
const PNG_SHA = createHash('sha256').update(PNG).digest('hex');

const daemons: TestDaemon[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function daemon(): Promise<TestDaemon> {
  const instance = await startTestDaemon('happy');
  daemons.push(instance);
  return instance;
}

function request(
  method: MobileRequest['method'],
  params: Record<string, unknown>,
  id = 'r1',
): MobileRequest {
  return { kind: 'request', id, method, params };
}

async function uploadOverRelay(
  testDaemon: TestDaemon,
  sessionId: string,
  file = { name: 'screenshot.png', mimeType: 'image/png', bytes: PNG },
): Promise<string> {
  const { name, mimeType, bytes } = file;
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const begun = (await testDaemon.handle.mobile.dispatch(
    'phone-1',
    request('stage_attachment_begin', {
      sessionId,
      clientTurnId: 'mobile-turn-1',
      clientAttachmentId: 'local-' + sha256.slice(0, 8),
      name,
      mimeType,
      size: bytes.byteLength,
      sha256,
    }),
  )) as { uploadId: string };
  let offset = 0;
  const chunkSize = 100;
  while (offset < bytes.byteLength) {
    const part = bytes.subarray(offset, offset + chunkSize);
    const accepted = (await testDaemon.handle.mobile.dispatch(
      'phone-1',
      request('stage_attachment_chunk', {
        sessionId,
        uploadId: begun.uploadId,
        offset,
        data: part.toString('base64'),
      }),
    )) as { accepted: number };
    expect(accepted.accepted).toBe(offset + part.byteLength);
    offset += part.byteLength;
  }
  const committed = (await testDaemon.handle.mobile.dispatch(
    'phone-1',
    request('stage_attachment_commit', {
      sessionId,
      uploadId: begun.uploadId,
    }),
  )) as { attachment: { id: string; size: number; sha256: string } };
  expect(committed.attachment.size).toBe(bytes.byteLength);
  expect(committed.attachment.sha256).toBe(sha256);
  return committed.attachment.id;
}

describe('[mobile-workspace/relay-image-staging] 手机 relay 图片上传', () => {
  it('分块上传、提交并分块读取', async () => {
    const testDaemon = await daemon();
    const session = await testDaemon.handle.manager.createSession('fake-agent');
    const attachmentId = await uploadOverRelay(testDaemon, session.id);

    const chunks: Buffer[] = [];
    let offset = 0;
    for (;;) {
      const chunk = (await testDaemon.handle.mobile.dispatch(
        'phone-1',
        request('read_attachment', {
          sessionId: session.id,
          attachmentId,
          offset,
          length: 64,
        }),
      )) as { data: string; eof: boolean; totalSize: number };
      expect(chunk.totalSize).toBe(PNG.byteLength);
      const bytes = Buffer.from(chunk.data, 'base64');
      chunks.push(bytes);
      offset += bytes.byteLength;
      if (chunk.eof) break;
    }
    expect(Buffer.concat(chunks).equals(PNG)).toBe(true);
  });

  it('[mobile-workspace/relay-image-rejects-foreign] 拒绝跨会话读取', async () => {
    const testDaemon = await daemon();
    const owner = await testDaemon.handle.manager.createSession('fake-agent');
    const other = await testDaemon.handle.manager.createSession('fake-agent');
    const attachmentId = await uploadOverRelay(testDaemon, owner.id);

    await expect(
      testDaemon.handle.mobile.dispatch(
        'phone-1',
        request('read_attachment', {
          sessionId: other.id,
          attachmentId,
        }),
      ),
    ).rejects.toThrow(/not found/);
  });
});

it('[session-chat/document-delivery] 100 MiB HTML 分块上传、校验并按路径投递，拒绝多出的一个字节', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-large-document-'));
  dirs.push(dir);
  const inputFile = join(dir, 'inputs.jsonl');
  const testDaemon = await startTestDaemon({ osHome: dir, env: { FAKE_AGENT_INPUT_FILE: inputFile } });
  daemons.push(testDaemon);
  const { manager, mobile } = testDaemon.handle;
  const { session } = await mobile.dispatch('phone-1', request('create_file_session', {
    agentId: 'fake-agent', clientRequestId: 'large-doc',
  })) as { session: { id: string } };
  const sessionId = session.id;
  const size = 100 * 1024 * 1024;
  expect(MAX_ATTACHMENT_BYTES).toBe(size);
  // Reuse a single chunk for both the expected hash and the relay upload.
  const chunk = Buffer.alloc(ATTACHMENT_CHUNK_BYTES, ' ');
  chunk.write('<script>neverRunThis()</script>');
  const hash = createHash('sha256');
  for (let offset = 0; offset < size; offset += chunk.length) hash.update(chunk);
  const sha256 = hash.digest('hex');
  const file = {
    sessionId, clientTurnId: 'large-turn', clientAttachmentId: 'local-html',
    name: '页面.html', mimeType: 'text/html', size, sha256,
  };
  await expect(mobile.dispatch('phone-1', request('stage_attachment_begin', {
    ...file, size: size + 1,
  }))).rejects.toThrow(/attachment_too_large/);
  const { uploadId } = await mobile.dispatch('phone-1', request('stage_attachment_begin', file)) as {
    uploadId: string;
  };
  const data = chunk.toString('base64');
  for (let offset = 0; offset < size; offset += chunk.length) {
    const result = await mobile.dispatch('phone-1', request('stage_attachment_chunk', {
      sessionId, uploadId, offset, data,
    }));
    expect(result).toMatchObject({ accepted: offset + chunk.length });
  }
  const { attachment } = await mobile.dispatch('phone-1', request('stage_attachment_commit', {
    sessionId, uploadId,
  })) as { attachment: { id: string; sha256: string; size: number } };
  expect(attachment).toMatchObject({ sha256, size });
  const read = await mobile.dispatch('phone-1', request('read_attachment', {
    sessionId, attachmentId: attachment.id, length: size,
  }));
  expect(read).toMatchObject({ eof: false, totalSize: size, data });
  await mobile.dispatch('phone-1', request('start_turn', {
    sessionId, clientTurnId: file.clientTurnId, input: '检查文件', attachmentIds: [attachment.id],
  }));
  await waitForIdle(testDaemon, sessionId);
  const { input } = JSON.parse(await readFile(inputFile, 'utf8')) as { input: string };
  const path = input.match(/\.agentgo\/uploads\/[^"]+页面\.html/)?.[0];
  expect(path).toBeDefined();
  expect(input).not.toContain('neverRunThis');
  expect((await stat(join(manager.workspacePathFor(sessionId), path ?? ''))).size).toBe(size);
}, 30_000);

describe('AttachmentService RPC', () => {
  it('桌面客户端可分块上传并流式读取', async () => {
    const testDaemon = await daemon();
    const session = await testDaemon.handle.manager.createSession('fake-agent');
    const begun = await testDaemon.client.beginAttachment({
      sessionId: session.id,
      clientTurnId: 'desktop-turn-1',
      clientAttachmentId: 'local-image-1',
      name: 'screenshot.png',
      mimeType: 'image/png',
      size: BigInt(PNG.byteLength),
      sha256: PNG_SHA,
    });
    const appended = await testDaemon.client.appendAttachment({
      uploadId: begun.uploadId,
      offset: 0n,
      data: PNG,
    });
    expect(appended.accepted).toBe(BigInt(PNG.byteLength));
    const committed = await testDaemon.client.commitAttachment({
      uploadId: begun.uploadId,
    });
    expect(committed.attachment?.id).toBeTruthy();
    expect(committed.attachment?.sha256).toBe(PNG_SHA);

    const chunks: Uint8Array[] = [];
    for await (const reply of testDaemon.client.readAttachment({
      sessionId: session.id,
      attachmentId: committed.attachment?.id ?? '',
      offset: 0n,
    })) {
      chunks.push(reply.data);
    }
    expect(Buffer.concat(chunks).equals(PNG)).toBe(true);
  });
});

it('[session-chat/document-delivery] 手机混合附件可在工作区读取，提示仅发给 Agent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-document-turn-'));
  dirs.push(dir);
  const inputFile = join(dir, 'inputs.jsonl');
  const testDaemon = await startTestDaemon({ osHome: dir, env: { FAKE_AGENT_INPUT_FILE: inputFile } });
  daemons.push(testDaemon);
  const { manager, mobile } = testDaemon.handle;
  const { session } = await mobile.dispatch('phone-1', request('create_file_session', {
    agentId: 'fake-agent', clientRequestId: 'inbox-docs',
  })) as { session: { id: string } };
  const bytes = Buffer.from('仅存在文件内的机密内容\n'.repeat(10));
  const doc = await uploadOverRelay(testDaemon, session.id, {
    name: '说明.md',
    mimeType: 'text/markdown',
    bytes,
  });
  const image = await uploadOverRelay(testDaemon, session.id);
  const turn = {
    clientTurnId: 'mobile-document-turn',
    input: '请汇总',
    attachmentIds: [doc, image],
  };
  const other = await manager.createSession('fake-agent');
  await expect(
    mobile.dispatch(
      'phone-1',
      request('start_turn', {
        ...turn,
        sessionId: other.id,
      }),
    ),
  ).rejects.toThrow(/not found/);
  expect(durableEvents(testDaemon, other.id).some((event) => event.type === 'turn.started')).toBe(
    false,
  );

  await mobile.dispatch('phone-1', request('start_turn', { ...turn, sessionId: session.id }));
  await waitForIdle(testDaemon, session.id);
  const { input } = JSON.parse(await readFile(inputFile, 'utf8')) as { input: string };
  expect(input).toContain(turn.input);
  expect(input).toContain('output/');
  expect(input).toContain('screenshot.png');
  expect(input).not.toContain('机密内容');
  const file = input.match(/\.agentgo\/uploads\/[^"]+说明\.md/)?.[0];
  expect(file).toBeDefined();
  expect(await readFile(join(manager.workspacePathFor(session.id), file ?? ''))).toEqual(bytes);

  const events = durableEvents(testDaemon, session.id);
  const user = buildDurableTranscript(events).find((item) => item.type === 'user');
  expect(user).toMatchObject({
    text: turn.input,
    attachments: [
      { id: doc, name: '说明.md', mimeType: 'text/markdown' },
      { id: image, name: 'screenshot.png', mimeType: 'image/png' },
    ],
  });
  expect(JSON.stringify(events)).not.toContain(bytes.toString('base64'));
  expect(JSON.stringify(events)).not.toContain('机密内容');
});

it('[session-chat/document-retry] 手机丢失回复后从头重传仍只绑定一次', async () => {
  const testDaemon = await daemon();
  const { manager, mobile } = testDaemon.handle;
  const { id: sessionId } = await manager.createSession('fake-agent');
  const file = { name: '任务清单.txt', mimeType: 'text/plain', bytes: Buffer.from('one item') };
  const submit = async () => {
    const attachmentId = await uploadOverRelay(testDaemon, sessionId, file);
    const result = (await mobile.dispatch(
      'phone-1',
      request('start_turn', {
        sessionId,
        clientTurnId: 'mobile-turn-1',
        input: '整理',
        attachmentIds: [attachmentId],
      }),
    )) as { turn: { id: string } };
    return { attachmentId, turnId: result.turn.id };
  };
  const first = await submit();
  await waitForIdle(testDaemon, sessionId);
  expect(await submit()).toEqual(first);
  expect(
    durableEvents(testDaemon, sessionId).filter((event) => event.type === 'turn.started'),
  ).toHaveLength(1);
});
