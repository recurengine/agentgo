import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { DOCUMENT_MIME_TYPES } from '@agentgo/core/attachments';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ATTACHMENT_CHUNK_BYTES,
  MAX_ATTACHMENT_BYTES,
  STAGING_TTL_MS,
  AttachmentStore,
  assertAttachmentCount,
  detectImageMime,
} from './index.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=',
  'base64',
);
const JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43, 0x00]);

function sha256(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

const homes: string[] = [];

async function newStore(now?: () => number): Promise<AttachmentStore> {
  const home = await mkdtemp(join(tmpdir(), 'agentgo-attachments-'));
  homes.push(home);
  const store = new AttachmentStore(home, now);
  await store.init();
  return store;
}

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

interface BeginOverrides {
  sessionId?: string;
  clientTurnId?: string;
  clientAttachmentId?: string;
  name?: string;
  mimeType?: string;
  size?: number;
  sha256?: string;
}

async function begin(
  store: AttachmentStore,
  bytes: Uint8Array = PNG,
  overrides: BeginOverrides = {},
): Promise<string> {
  const { uploadId } = await store.begin({
    sessionId: overrides.sessionId ?? 'session-1',
    clientTurnId: overrides.clientTurnId ?? 'turn-1',
    clientAttachmentId: overrides.clientAttachmentId ?? 'attachment-1',
    name: overrides.name ?? 'screenshot.png',
    mimeType: overrides.mimeType ?? 'image/png',
    size: overrides.size ?? bytes.byteLength,
    sha256: overrides.sha256 ?? sha256(bytes),
  });
  return uploadId;
}

async function commit(
  store: AttachmentStore,
  bytes: Uint8Array = PNG,
  overrides: BeginOverrides = {},
): Promise<{ id: string; sessionId: string }> {
  const uploadId = await begin(store, bytes, overrides);
  let offset = 0;
  while (offset < bytes.byteLength) {
    const end = Math.min(offset + ATTACHMENT_CHUNK_BYTES, bytes.byteLength);
    await store.append(uploadId, offset, bytes.subarray(offset, end));
    offset = end;
  }
  const meta = await store.commit(uploadId);
  return { id: meta.id, sessionId: overrides.sessionId ?? 'session-1' };
}

describe('[session-chat/images-limit-exceeded] attachment limits', () => {
  it('rejects images above the shared upload limit', async () => {
    const store = await newStore();
    await expect(
      store.begin({
        sessionId: 'session-1',
        clientTurnId: 'turn-1',
        clientAttachmentId: 'attachment-1',
        name: 'big.png',
        mimeType: 'image/png',
        size: MAX_ATTACHMENT_BYTES + 1,
        sha256: sha256(Buffer.alloc(1)),
      }),
    ).rejects.toThrow(/attachment_too_large/);
  });

  it('rejects more than four images per turn', () => {
    expect(() => assertAttachmentCount(['1', '2', '3', '4'])).not.toThrow();
    expect(() => assertAttachmentCount(['1', '2', '3', '4', '5'])).toThrow(
      /attachment_limit_exceeded/,
    );
  });
});

describe('[session-chat/image-type-rejected] attachment type validation', () => {
  it('rejects non-whitelisted mime types', async () => {
    const store = await newStore();
    await expect(
      store.begin({
        sessionId: 'session-1',
        clientTurnId: 'turn-1',
        clientAttachmentId: 'attachment-1',
        name: 'not-an-image.bmp',
        mimeType: 'image/bmp',
        size: PNG.byteLength,
        sha256: sha256(PNG),
      }),
    ).rejects.toThrow(/attachment_type_not_supported/);
  });

  it('rejects payload bytes that do not match the declared type', async () => {
    const store = await newStore();
    const uploadId = await begin(store, JPEG_HEADER, { mimeType: 'image/png' });
    await store.append(uploadId, 0, JPEG_HEADER);
    await expect(store.commit(uploadId)).rejects.toThrow(/attachment_type_mismatch/);
  });

  it('detects the supported image headers', () => {
    expect(detectImageMime(PNG)).toBe('image/png');
    expect(detectImageMime(JPEG_HEADER)).toBe('image/jpeg');
    expect(detectImageMime(Buffer.from('GIF89a....'))).toBe('image/gif');
    expect(detectImageMime(Buffer.from('RIFF0000WEBP'))).toBe('image/webp');
    expect(detectImageMime(Buffer.from('not an image'))).toBeUndefined();
  });
});

describe('attachment staging and reading', () => {
  it('stages chunks, commits, and reads the file back', async () => {
    const store = await newStore();
    const bytes = Buffer.concat([PNG, Buffer.alloc(ATTACHMENT_CHUNK_BYTES)]);
    const commitResult = await commit(store, bytes);
    const meta = await store.meta(commitResult.sessionId, commitResult.id);
    expect(meta.size).toBe(bytes.byteLength);
    expect(meta.sha256).toBe(sha256(bytes));
    expect(meta.name).toBe('screenshot.png');

    const first = await store.read(commitResult.sessionId, commitResult.id, 0, 100);
    expect(first.data.equals(bytes.subarray(0, 100))).toBe(true);
    expect(first.eof).toBe(false);

    const tail = await store.read(commitResult.sessionId, commitResult.id, ATTACHMENT_CHUNK_BYTES);
    expect(tail.eof).toBe(true);
    expect((await store.readAll(commitResult.sessionId, commitResult.id)).equals(bytes)).toBe(true);
  });

  it('rejects chunks with the wrong offset or beyond the declared size', async () => {
    const store = await newStore();
    const uploadId = await begin(store);
    await expect(store.append(uploadId, 1, PNG)).rejects.toThrow(/offset mismatch/);
    await store.append(uploadId, 0, PNG);
    await expect(store.append(uploadId, PNG.byteLength, PNG)).rejects.toThrow(
      /exceeds declared size/,
    );
  });

  it('rejects a commit whose content does not match the declared sha256', async () => {
    const store = await newStore();
    const uploadId = await begin(store, PNG, { sha256: sha256(Buffer.from('other')) });
    await store.append(uploadId, 0, PNG);
    await expect(store.commit(uploadId)).rejects.toThrow(/sha256 mismatch/);
  });

  it('rejects cross-session and traversal reads', async () => {
    const store = await newStore();
    const { id, sessionId } = await commit(store);
    await expect(store.read('other-session', id)).rejects.toThrow(/not found/);
    await expect(store.read(sessionId, '../escape')).rejects.toThrow(/invalid attachment id/);
    await expect(store.append('../escape', 0, PNG)).rejects.toThrow(/invalid upload id/);
  });

  it('cleans staging directories older than the TTL', async () => {
    const store = await newStore();
    await begin(store);
    expect(await store.cleanupStaging(Date.now() + STAGING_TTL_MS + 1_000)).toBe(1);
    await begin(store);
    expect(await store.cleanupStaging(Date.now() + STAGING_TTL_MS - 1_000)).toBe(0);
  });
});

describe('[session-chat/document-retry] 重传附件的幂等提交', () => {
  const file = { name: '重试.md', mimeType: 'text/markdown' };
  const bytes = Buffer.from('文件内容');

  it('合并同一上传与不同上传的并发提交，重启后复用相同附件', async () => {
    const home = await mkdtemp(join(tmpdir(), 'agentgo-retry-'));
    homes.push(home);
    const store = new AttachmentStore(home);
    await store.init();
    const uploads = await Promise.all(
      [1, 2, 3].map(async () => {
        const id = await begin(store, bytes, file);
        await store.append(id, 0, bytes);
        return id;
      }),
    );
    const results = await Promise.all(
      uploads.flatMap((id) => [store.commit(id), store.commit(id)]),
    );
    const id = results[0]?.id;
    expect(new Set(results.map((item) => item.id)).size).toBe(1);
    const restarted = new AttachmentStore(home);
    await restarted.init();
    const second = await commit(restarted, bytes, file);
    expect(second.id).toBe(id);
    expect(await restarted.readAll(second.sessionId, second.id)).toEqual(bytes);
    expect(await readdir(join(home, 'attachments', '.staging'))).toEqual([]);
    expect((await readdir(join(home, 'attachments', second.sessionId))).sort()).toEqual([
      id,
      id + '.json',
    ]);
  });

  it('不跨会话、轮次、本地标识、文件名或内容合并，重传也必须验证字节', async () => {
    const store = await newStore();
    const original = await commit(store, bytes, file);
    for (const overrides of [
      { sessionId: 'other' },
      { clientTurnId: 'other' },
      { clientAttachmentId: 'other' },
      { name: '其他.md' },
    ]) {
      const other = await commit(store, bytes, { ...file, ...overrides });
      expect(other.id).not.toBe(original.id);
    }
    const changed = Buffer.from('其他内容');
    expect((await commit(store, changed, file)).id).not.toBe(original.id);
    await expect(commit(store, changed, { ...file, sha256: sha256(bytes) })).rejects.toThrow(
      /sha256 mismatch/,
    );
  });
});

describe('workspace materialization and cleanup', () => {
  it('materializes into .agentgo/uploads and keeps git status clean', async () => {
    const store = await newStore();
    const workspace = await mkdtemp(join(tmpdir(), 'agentgo-workspace-'));
    homes.push(workspace);
    const { id, sessionId } = await commit(store);

    const first = await store.materialize({
      sessionId,
      clientTurnId: 'turn-1',
      attachmentId: id,
      workspacePath: workspace,
    });
    expect(first.relativePath.startsWith('.agentgo/uploads/session-1/turn-1/')).toBe(true);
    expect(first.relativePath.endsWith('-screenshot.png')).toBe(true);
    expect((await readFile(first.absolutePath)).equals(PNG)).toBe(true);

    const gitignore = await readFile(join(workspace, '.agentgo', '.gitignore'), 'utf8');
    expect(gitignore).toBe('*\n');

    const second = await store.materialize({
      sessionId,
      clientTurnId: 'turn-1',
      attachmentId: id,
      workspacePath: workspace,
    });
    expect(second.absolutePath).toBe(first.absolutePath);
  });

  it('removes a session attachment store', async () => {
    const store = await newStore();
    const { id, sessionId } = await commit(store);
    await store.removeSession(sessionId);
    await expect(store.read(sessionId, id)).rejects.toThrow(/not found/);
  });
});

// Tiny stored ZIP members let us exercise the package directory without a
// native zip executable, large Office fixtures or an extraction dependency.
function officePackage(...parts: string[]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  const data = Buffer.from('<part/>');
  let offset = 0;
  for (const part of ['[Content_Types].xml', ...parts]) {
    const name = Buffer.from(part);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, data);

    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    header.copy(record, 6, 4);
    record.writeUInt32LE(offset, 42);
    central.push(record, name);
    offset += header.length + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(parts.length + 1, 8);
  end.writeUInt16LE(parts.length + 1, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

describe('[session-chat/document-delivery] 文档存储与工作区副本', () => {
  it.each([
    ['docx', officePackage('word/document.xml')],
    ['xlsx', officePackage('xl/workbook.xml')],
    ['pptx', officePackage('ppt/presentation.xml')],
    ['pdf', Buffer.from('%PDF-1.7\n1 0 obj\nendobj\n%%EOF\n')],
    ['txt', Buffer.from('中文内容')],
    ['html', Buffer.from('<html><title>标题</title></html>')],
    ['htm', Buffer.from('<p>网页</p>')],
    ['svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['mjs', Buffer.from('export const n = 123;')],
    ['tsx', Buffer.from('export const View = () => <div/>;')],
    ['json', Buffer.from('{"key": "value"}')],
    ['md', Buffer.from('# 标题\n内容')],
    ['csv', Buffer.from('\uFEFF日期,数量\r\n周一,3')],
  ] as const)('按类型提交并读取 %s', async (ext, bytes) => {
    const store = await newStore();
    const mimeType = DOCUMENT_MIME_TYPES[ext];
    const name = '资料.' + ext;
    const { id, sessionId } = await commit(store, bytes, { name, mimeType });
    expect(await store.meta(sessionId, id)).toMatchObject({ name, mimeType, size: bytes.length });
    expect(await store.readAll(sessionId, id)).toEqual(bytes);
    await expect(store.readAll('other-session', id)).rejects.toThrow(/not found/);
  });

  it('跨分块的 UTF-8 字符有效，文件末尾截断或夹带 NUL 时拒绝提交', async () => {
    const store = await newStore();
    const meta = { name: '页面.htm', mimeType: 'text/plain' };
    const html = Buffer.concat([
      Buffer.alloc(ATTACHMENT_CHUNK_BYTES - 1, ' '),
      Buffer.from('页'),
    ]);
    const { id, sessionId } = await commit(store, html, meta);
    expect(await store.meta(sessionId, id)).toMatchObject({ name: meta.name, mimeType: 'text/html' });
    for (const bad of [html.subarray(0, -1), Buffer.concat([html, Buffer.from([0])])]) {
      await expect(commit(store, bad, meta)).rejects.toThrow(/attachment_type_mismatch/);
    }
  });

  it('保留长中文扩展名，处理副本不会改写原件', async () => {
    const store = await newStore();
    const bytes = Buffer.from('原始内容');
    const { id, sessionId } = await commit(store, bytes, {
      name: '../../$(echo 1)' + '文档'.repeat(100) + '.md',
      mimeType: 'text/markdown',
    });
    const workspace = await mkdtemp(join(tmpdir(), 'agentgo-workspace-'));
    homes.push(workspace);
    const request = {
      sessionId,
      clientTurnId: 'turn-1',
      attachmentId: id,
      workspacePath: workspace,
    };
    const copy = await store.materialize(request);
    expect(copy.relativePath).toMatch(/^\.agentgo\/uploads\/session-1\/turn-1\/[^/]+\.md$/);
    expect(copy.relativePath).not.toContain('$');
    await writeFile(copy.absolutePath, '修改后');
    expect(await store.readAll(sessionId, id)).toEqual(bytes);
    await expect(store.materialize(request)).rejects.toThrow(/target already exists/);
  });
});

describe('[session-chat/document-rejected] 文档校验', () => {
  it.each([
    ['docx', Buffer.from('PK\x03\x04')],
    ['pptx', officePackage('xl/workbook.xml')],
    ['docx', officePackage('word/document.xml', 'word/vbaProject.bin')],
    ['xlsx', officePackage('xl/workbook.xml', '../outside')],
    ['xlsx', officePackage('xl/workbook.xml').subarray(0, -2)],
    ['pdf', Buffer.from('not a PDF')],
    ['pdf', Buffer.from('%PDF-1.7\ntruncated')],
    ['md', Buffer.from([0, 1, 2, 3])],
    ['txt', Buffer.from([0xff, 0x01])],
    ['csv', PNG],
    ['html', PNG],
    ['jsx', Buffer.from('%PDF-1.7')],
    ['svg', PNG],
  ] as const)('拒绝明显伪造的 %s', async (ext, bytes) => {
    const store = await newStore();
    await expect(
      commit(store, bytes, {
        name: '假文件.' + ext,
        mimeType: DOCUMENT_MIME_TYPES[ext],
      }),
    ).rejects.toThrow(/attachment_type_mismatch/);
  });

  it('上传前拒绝不匹配的扩展名、禁止类型、空和超限文档', async () => {
    const store = await newStore();
    const file = { name: '文档.pdf', mimeType: 'application/pdf' };
    for (const name of ['文档.exe', '文档.txt', '文档.pdf.js']) {
      await expect(begin(store, PNG, { ...file, name })).rejects.toThrow(
        /attachment_type_not_supported/,
      );
    }
    for (const size of [0, MAX_ATTACHMENT_BYTES + 1]) {
      await expect(begin(store, PNG, { ...file, size })).rejects.toThrow(/attachment_too_large/);
    }
  });
});
