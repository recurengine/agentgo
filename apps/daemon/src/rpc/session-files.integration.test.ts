import { afterEach, describe, expect, it } from 'vitest';
import { ConnectError } from '@connectrpc/connect';
import { DaemonErrorCode } from '@agentgo/proto/daemon';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { daemonBusinessCode } from '../testing/errors.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function setup(): Promise<{
  daemon: TestDaemon;
  sessionId: string;
  workspace: string;
}> {
  const daemon = await startTestDaemon('happy');
  daemons.push(daemon);
  const created = await daemon.client.createSession({ agentId: 'fake-agent' });
  const sessionId = created.session?.id;
  if (sessionId === undefined) throw new Error('missing session id');
  const workspace = join(daemon.home, 'workspaces', sessionId);
  await mkdir(workspace, { recursive: true });
  return { daemon, sessionId, workspace };
}

describe('[desktop-chat/file-preview-scope] 会话文件读取作用域', () => {
  it('读取工作区文本、二进制与超限文件', async () => {
    const { daemon, sessionId, workspace } = await setup();
    await mkdir(join(workspace, 'src'), { recursive: true });
    const text = 'export const a = 1;\n';
    await writeFile(join(workspace, 'src', 'a.ts'), text);
    await writeFile(join(workspace, 'blob.bin'), Buffer.from([0, 1, 2, 3]));
    await writeFile(join(workspace, 'large.txt'), 'x'.repeat(300 * 1024));

    const textReply = await daemon.client.readSessionFile({
      sessionId,
      path: 'src/a.ts',
    });
    expect(textReply).toMatchObject({
      path: 'src/a.ts',
      content: text,
      binary: false,
      truncated: false,
      error: '',
    });
    expect(Number(textReply.size)).toBe(text.length);

    const binaryReply = await daemon.client.readSessionFile({
      sessionId,
      path: 'blob.bin',
    });
    expect(binaryReply).toMatchObject({ binary: true, content: '', error: '' });
    expect(Number(binaryReply.size)).toBe(4);

    const largeReply = await daemon.client.readSessionFile({
      sessionId,
      path: 'large.txt',
    });
    expect(largeReply.truncated).toBe(true);
    expect(largeReply.content.length).toBe(256 * 1024);
    expect(largeReply.error).toBe('');
  });

  it('拒绝工作区外路径、内部路径与逃逸符号链接', async () => {
    const { daemon, sessionId, workspace } = await setup();
    await writeFile(join(daemon.home, 'outside.txt'), 'secret');
    await mkdir(join(workspace, '.agentgo'), { recursive: true });
    await writeFile(join(workspace, '.agentgo', 'secret'), 'internal');
    await symlink(join(daemon.home, 'outside.txt'), join(workspace, 'link.txt'));

    for (const path of [
      '../outside.txt',
      join(daemon.home, 'outside.txt'),
      '.agentgo/secret',
      'link.txt',
    ]) {
      const reply = await daemon.client.readSessionFile({ sessionId, path });
      expect(reply.error.length).toBeGreaterThan(0);
      expect(reply.content).toBe('');
    }
  });

  it('未知会话返回 not found', async () => {
    const { daemon } = await setup();
    let error: unknown;
    try {
      await daemon.client.readSessionFile({ sessionId: '999999', path: 'a.txt' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.NOT_FOUND);
  });
});

describe('[desktop-chat/files-markdown-image-scope] 会话图片读取作用域', () => {
  it('返回受支持图片字节并拒绝非图片与越界路径', async () => {
    const { daemon, sessionId, workspace } = await setup();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    await mkdir(join(workspace, 'assets'), { recursive: true });
    await writeFile(join(workspace, 'assets', 'a.png'), png);
    await writeFile(join(workspace, 'assets', 'a.svg'), '<svg />');
    await writeFile(join(daemon.home, 'outside.png'), png);
    await symlink(join(daemon.home, 'outside.png'), join(workspace, 'assets', 'link.png'));

    const reply = await daemon.client.readSessionFileImage({
      sessionId,
      path: 'assets/a.png',
    });
    expect(reply.error).toBe('');
    expect(reply.path).toBe('assets/a.png');
    expect(reply.mimeType).toBe('image/png');
    expect(Number(reply.size)).toBe(png.length);
    expect(Buffer.from(reply.data)).toEqual(png);

    for (const path of ['assets/a.svg', 'assets/a.txt', '../outside.png', '.git/a.png', 'assets/link.png']) {
      const rejected = await daemon.client.readSessionFileImage({ sessionId, path });
      expect(rejected.error.length).toBeGreaterThan(0);
      expect(rejected.data.length).toBe(0);
    }
  });

  it('未知会话返回 not found', async () => {
    const { daemon } = await setup();
    let error: unknown;
    try {
      await daemon.client.readSessionFileImage({ sessionId: '999999', path: 'a.png' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.NOT_FOUND);
  });
});

describe('[desktop-chat/file-preview-binary-video] 会话媒体流', () => {
  it('通过本地媒体流返回完整视频并支持范围请求', async () => {
    const { daemon, sessionId, workspace } = await setup();
    const mp4 = Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 1, 2, 3, 4]);
    await writeFile(join(workspace, 'clip.mp4'), mp4);
    const url = new URL(`http://127.0.0.1:${daemon.handle.endpoint.port}/session-media`);
    url.searchParams.set('sessionId', sessionId);
    url.searchParams.set('path', 'clip.mp4');
    url.searchParams.set('token', daemon.handle.endpoint.token);

    const full = await fetch(url);
    expect(full.status).toBe(200);
    expect(full.headers.get('content-type')).toBe('video/mp4');
    expect(full.headers.get('accept-ranges')).toBe('bytes');
    expect(Buffer.from(await full.arrayBuffer())).toEqual(mp4);

    const partial = await fetch(url, { headers: { range: 'bytes=4-7' } });
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe(`bytes 4-7/${mp4.length}`);
    expect(Buffer.from(await partial.arrayBuffer())).toEqual(mp4.subarray(4, 8));

    const unauthorized = new URL(url);
    unauthorized.searchParams.set('token', 'bad');
    expect((await fetch(unauthorized)).status).toBe(401);
  });
});
