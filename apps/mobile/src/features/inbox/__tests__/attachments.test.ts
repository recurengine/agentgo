import { Buffer } from 'buffer';
import { File, FileMode, Paths } from 'expo-file-system';
import { ATTACHMENT_CHUNK_BYTES, MAX_ATTACHMENT_BYTES, MAX_IMAGE_PREVIEW_BYTES } from '@agentgo/core/attachments';
import { messages } from '@agentgo/i18n';
import { canPreviewImage, loadImagePreview } from '../../sessions/image-attachments';
import { readIncomingFile, stageAttachment } from '../attachments';
import { intakeError } from '../file-tasks';

const document = {
  name: 'report.html',
  mimeType: 'text/html',
  uri: new File(Paths.cache, 'report.html').uri,
  size: MAX_ATTACHMENT_BYTES,
};
const ids = { clientTurnId: 'turn', clientAttachmentId: 'item' };
const copy = messages.mobile.fileInbox;

afterEach(() => jest.restoreAllMocks());

it('按 256 KiB 顺序上传恰好达到上限的大文件，只提前计算原生摘要，不发送本机路径', async () => {
  const chunk = new Uint8Array(ATTACHMENT_CHUNK_BYTES);
  const sha256 = '1'.repeat(64);
  const fixture = new File(document.uri);
  fixture.writeSync('file');
  const handle = fixture.open(FileMode.ReadOnly);
  jest.spyOn(File.prototype, 'size', 'get').mockReturnValue(document.size);
  const digest = jest.spyOn(File.prototype, 'digest').mockResolvedValue(sha256);
  let acknowledged = 0;
  let read = 0;
  const close = jest.spyOn(handle, 'close');
  jest.spyOn(handle, 'readBytes').mockImplementation(async (length) => {
    expect(length).toBe(ATTACHMENT_CHUNK_BYTES);
    expect(acknowledged).toBe(read);
    read += length;
    return chunk;
  });
  const open = jest.spyOn(File.prototype, 'open').mockReturnValue(handle);
  const prepared = await readIncomingFile(document);
  if ('error' in prepared) throw new Error(prepared.error);
  const progress = jest.fn();
  const request = async (method: string, params: Record<string, unknown>) => {
    if (method === 'stage_attachment_begin') {
      expect(params).toEqual({ ...ids, name: document.name, mimeType: 'text/html',
        size: document.size, sha256, sessionId: 's1' });
      return { uploadId: 'upload' };
    }
    if (method === 'stage_attachment_chunk') {
      expect(params.offset).toBe(acknowledged);
      acknowledged += Buffer.byteLength(params.data as string, 'base64');
      return { accepted: acknowledged };
    }
    expect(method).toBe('stage_attachment_commit');
    expect(close).toHaveBeenCalledTimes(1);
    return { attachment: { id: 'id', sha256 } };
  };
  await expect(stageAttachment({ request }, 's1', { ...ids, ...prepared }, progress, () => true))
    .resolves.toEqual({ id: 'id', sha256 });
  expect(open).toHaveBeenCalledWith(FileMode.ReadOnly);
  expect(digest).toHaveBeenCalledWith('SHA-256');
  expect(acknowledged).toBe(MAX_ATTACHMENT_BYTES);
  expect(progress).toHaveBeenLastCalledWith(99);
});

it('单件超限、件数超限和读取失败分别报告，大小变化不继续上传', async () => {
  await expect(readIncomingFile({ ...document, size: MAX_ATTACHMENT_BYTES + 1 }))
    .resolves.toEqual({ error: 'too_large' });
  new File(document.uri).writeSync('test');
  await expect(readIncomingFile(document)).resolves.toEqual({ error: 'read_failed' });
  expect(intakeError({ code: 'limit' }, copy)).toBe(copy.tooMany);
  expect(intakeError({ code: 'too_large' }, copy)).toBe(copy.tooLarge);
  expect(intakeError({ code: 'read_failed' }, copy)).toBe(copy.readFailed);
});

it('取消后丢弃本次暂存，重试从头上传并包含最后一个不满块的尾部', async () => {
  const size = ATTACHMENT_CHUNK_BYTES + 3;
  const file = new File(document.uri);
  file.writeSync(new Uint8Array(size));
  const prepared = await readIncomingFile({ ...document, size });
  if ('error' in prepared) throw new Error(prepared.error);
  const request = jest.fn(async (method, params) => {
    switch (method) {
      case 'stage_attachment_begin': return { uploadId: 'upload' };
      case 'stage_attachment_chunk':
        return { accepted: params.offset + Buffer.from(params.data, 'base64').length };
      case 'stage_attachment_abort': return {};
      case 'stage_attachment_commit': return { attachment: { id: 'id', sha256: prepared.sha256 } };
      default: throw new Error(method);
    }
  });
  let active = true;
  await expect(stageAttachment({ request }, 's', { ...ids, ...prepared },
    () => { active = false; }, () => active, () => true)).rejects.toThrow('cancelled');
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    'stage_attachment_begin', 'stage_attachment_chunk', 'stage_attachment_abort',
  ]);
  request.mockClear();
  await stageAttachment({ request }, 's', { ...ids, ...prepared }, jest.fn(), () => true);
  const chunks = request.mock.calls.filter(([method]) => method === 'stage_attachment_chunk');
  expect(chunks.map(([, params]) => params.offset)).toEqual([0, ATTACHMENT_CHUNK_BYTES]);
  expect(Buffer.from(chunks[1]![1].data, 'base64')).toHaveLength(3);
});

it('SVG、网页、脚本、超大图片只展示文件卡片，预览不读取超限内容', async () => {
  for (const mimeType of ['image/svg+xml', 'text/html', 'text/javascript']) {
    expect(canPreviewImage({ mimeType, size: 10 })).toBe(false);
  }
  expect(canPreviewImage({ mimeType: 'image/png', size: MAX_IMAGE_PREVIEW_BYTES })).toBe(true);
  const totalSize = MAX_IMAGE_PREVIEW_BYTES + 1;
  expect(canPreviewImage({ mimeType: 'image/png', size: totalSize })).toBe(false);
  const request = jest.fn(async () => ({ data: 'YWJj', eof: false, totalSize }));
  await expect(loadImagePreview({ request }, 's', '1', 'image/svg+xml', () => true)).resolves.toBeUndefined();
  expect(request).not.toHaveBeenCalled();
  await expect(loadImagePreview({ request }, 's', '2', 'image/png', () => true)).resolves.toBeUndefined();
  expect(request).toHaveBeenCalledTimes(1);
});

it('会话历史图片分块预览只向 Expo 传递原生 Uint8Array，保留每块的实际范围', async () => {
  const fixture = new File(Paths.cache, 'preview-test.png');
  fixture.writeSync('');
  const handle = fixture.open(FileMode.WriteOnly);
  const write = jest.spyOn(handle, 'writeBytes').mockResolvedValue(undefined);
  const close = jest.spyOn(handle, 'close');
  jest.spyOn(File.prototype, 'open').mockReturnValue(handle);
  const request = jest.fn()
    .mockResolvedValueOnce({ data: 'iVBO', totalSize: 5, eof: false })
    .mockResolvedValueOnce({ data: 'Rw0=', totalSize: 5, eof: true });
  const image = await loadImagePreview({ request }, 's', 'previous', 'image/png', () => true);
  expect(image).toBeDefined();
  expect(close).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledTimes(2);
  for (const [part] of write.mock.calls) expect(part.constructor).toBe(Uint8Array);
  expect(write.mock.calls.flatMap(([part]) => Array.from(part))).toEqual([137, 80, 78, 71, 13]);
});
