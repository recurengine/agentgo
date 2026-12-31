import { Buffer } from 'buffer';
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { contentSha256Hex } from '@agentgo/crypto';
import {
  PREVIEW_CACHE_DEFAULT_MAX_BYTES,
  PREVIEW_CACHE_LIMIT_OPTIONS,
} from '@agentgo/core/mobile';
import {
  PreviewCache,
  isInAppImageName,
  isInAppMediaName,
  isInAppVideoName,
  mimeTypeForName,
  normalizeCacheMaxBytes,
  scopeKey,
} from '../preview-cache';

function root(name: string): Directory {
  const directory = new Directory(Paths.document, `preview-cache-test-${name}`);
  if (directory.exists) directory.delete();
  return directory;
}

function sha(text: string): string {
  return contentSha256Hex(new Uint8Array(Buffer.from(text, 'utf8')));
}

describe('[file-inbox/export] 系统分享副本', () => {
  beforeEach(() => jest.mocked(Sharing.shareAsync).mockClear());

  it('以当前文件名导出原始字节，保留缓存并在后续清理过期副本', async () => {
    const directory = root('export');
    let now = Date.now();
    const cache = new PreviewCache({ root: directory, now: () => now });
    const bytes = new Uint8Array([0x50, 0x4b, 0, 0x80, 0xff]);
    const temp = await cache.createTempFile('old.xlsx');
    await temp.file.write(bytes);
    const entry = await cache.adopt({
      kind: 'file', path: 'output/old.xlsx', sessionId: 's1', computerId: 'c1',
    }, temp.directory, {
      sha256: contentSha256Hex(bytes),
      originalName: 'old.xlsx',
      size: bytes.length,
      fileName: temp.fileName,
      mimeType: mimeTypeForName('old.xlsx'),
      binary: true,
    });
    await cache.share(entry, '销售 汇总.xlsx');
    const [uri] = jest.mocked(Sharing.shareAsync).mock.calls[0]!;
    expect(decodeURIComponent(uri)).toMatch(/\/销售 汇总\.xlsx$/);
    expect(uri).not.toBe(entry.fileUri);
    expect(await new File(uri).bytes()).toEqual(bytes);
    expect(await new File(entry.fileUri).bytes()).toEqual(bytes);
    expect(entry.mimeType).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(mimeTypeForName('output/summary.csv')).toBe('text/csv');

    now += 25 * 60 * 60 * 1000;
    await cache.share(entry, 'updated.xlsx');
    expect(new File(uri).exists).toBe(false);
    directory.delete();
  });

  it('拒绝路径、已丢失或被截断的本地副本，也拒绝不可用的系统分享', async () => {
    const directory = root('export-invalid');
    const cache = new PreviewCache({ root: directory });
    const entry = await cache.storeText({
      kind: 'file', path: 'output/a.txt', sessionId: 's2', computerId: 'c1',
    }, 'hello', {
      sha256: sha('hello'), originalName: 'a.txt', mimeType: 'text/plain', binary: false,
    });
    for (const name of ['..', '../result.txt', '..\\result.txt', '.', ' ']) {
      await expect(cache.share(entry, name)).rejects.toThrow();
    }
    jest.mocked(Sharing.isAvailableAsync).mockResolvedValueOnce(false);
    await expect(cache.share(entry, 'a.txt')).rejects.toThrow();
    const file = new File(entry.fileUri);
    await file.write('bad');
    await expect(cache.share(entry, 'a.txt')).rejects.toThrow();
    file.delete();
    await expect(cache.share(entry, 'a.txt')).rejects.toThrow();
    expect(Sharing.shareAsync).not.toHaveBeenCalled();
    directory.delete();
  });
});

describe('PreviewCache', () => {
  it('stores and reads text scoped by file metadata', async () => {
    const directory = root('basic');
    const cache = new PreviewCache({ root: directory, maxBytes: 1024 });
    const scope = {
      computerId: 'c1',
      sessionId: 's1',
      kind: 'file' as const,
      path: 'src/a.ts',
      size: 5,
      updatedAt: 10,
    };
    const text = 'hello';
    const entry = await cache.storeText(scope, text, {
      binary: false,
      originalName: 'a.ts',
      mimeType: 'text/typescript',
      sha256: sha(text),
    });
    expect(entry.size).toBe(5);
    expect(entry.fileUri).toContain(sha(text));

    const hit = await cache.lookup(scope);
    expect(hit?.sha256).toBe(sha(text));
    const read = await cache.readText(hit!, 3);
    expect(read.text).toBe('hel');
    expect(read.truncated).toBe(true);

    expect(
      await cache.lookup({ ...scope, size: 6 }),
    ).toBeNull();
    expect(
      await cache.lookup({ ...scope, updatedAt: 11 }),
    ).toBeNull();
    directory.delete();
  });

  it('stores thumbnails with the original and removes them together', async () => {
    const directory = root('thumb');
    const cache = new PreviewCache({ root: directory, maxBytes: 1024 * 1024 });
    const scope = {
      computerId: 'c1',
      sessionId: 's1',
      kind: 'file' as const,
      path: 'photos/a.png',
      size: 8,
      updatedAt: 10,
    };
    const text = 'original';
    const entry = await cache.storeText(scope, text, {
      binary: true,
      originalName: 'a.png',
      mimeType: 'image/png',
      sha256: sha(text),
    });
    const temp = await cache.createTempFile('thumb.jpg');
    await temp.file.write(new Uint8Array([1, 2, 3]));
    const thumb = await cache.storeThumbnail(entry.sha256, temp.file.uri, {
      width: 720,
      height: 405,
    });
    expect(thumb?.width).toBe(720);
    expect(thumb?.height).toBe(405);
    expect(thumb?.fileUri).toContain(entry.sha256);
    expect(thumb?.fileUri).toContain('thumb.jpg');

    const reopened = new PreviewCache({ root: directory, maxBytes: 1024 * 1024 });
    const hit = await reopened.lookupThumbnail(entry.sha256);
    expect(hit?.width).toBe(720);
    expect(hit?.fileUri).toBe(thumb?.fileUri);
    expect((await reopened.lookup(scope))?.thumb?.fileUri).toBe(thumb?.fileUri);

    directory.delete();
  });

  it('invalidates diff cache when revision changes', async () => {
    const directory = root('diff');
    const cache = new PreviewCache({ root: directory, maxBytes: 1024 });
    const scope = {
      computerId: 'c1',
      sessionId: 's1',
      kind: 'diff' as const,
      path: 'src/a.ts',
      revision: 'r1',
    };
    const text = '+a';
    await cache.storeText(scope, text, {
      binary: false,
      originalName: 'a.ts.diff',
      mimeType: 'text/plain',
      sha256: sha(text),
    });
    expect((await cache.lookup(scope))?.sha256).toBe(sha(text));
    expect(await cache.lookup({ ...scope, revision: 'r2' })).toBeNull();
    directory.delete();
  });

  it('evicts least recently used content above the limit and skips pinned entries', async () => {
    const directory = root('lru');
    const cache = new PreviewCache({ root: directory, maxBytes: 1024 });
    const first = 'first-content';
    const second = 'second-content';
    const firstScope = {
      computerId: 'c1',
      sessionId: 's1',
      kind: 'file' as const,
      path: 'first.txt',
      size: first.length,
      updatedAt: 1,
    };
    const secondScope = {
      ...firstScope,
      path: 'second.txt',
      size: second.length,
    };
    const firstEntry = await cache.storeText(firstScope, first, {
      binary: false,
      originalName: 'first.txt',
      mimeType: 'text/plain',
      sha256: sha(first),
    });
    await cache.storeText(secondScope, second, {
      binary: false,
      originalName: 'second.txt',
      mimeType: 'text/plain',
      sha256: sha(second),
    });
    cache.pin(firstEntry.sha256);
    await cache.setMaxBytes(first.length + 1);
    expect(await cache.lookup(firstScope)).not.toBeNull();
    expect(await cache.lookup(secondScope)).toBeNull();
    cache.unpin(firstEntry.sha256);
    await cache.setMaxBytes(1);
    expect(await cache.lookup(firstScope)).toBeNull();
    directory.delete();
  });

  it('dedupes identical content across scopes', async () => {
    const directory = root('dedupe');
    const cache = new PreviewCache({ root: directory, maxBytes: 1024 });
    const text = 'same';
    const firstScope = {
      computerId: 'c1',
      sessionId: 's1',
      kind: 'file' as const,
      path: 'a.txt',
      size: 4,
      updatedAt: 1,
    };
    const secondScope = { ...firstScope, path: 'b.txt' };
    const a = await cache.storeText(firstScope, text, {
      binary: false,
      originalName: 'a.txt',
      mimeType: 'text/plain',
      sha256: sha(text),
    });
    const b = await cache.storeText(secondScope, text, {
      binary: false,
      originalName: 'b.txt',
      mimeType: 'text/plain',
      sha256: sha(text),
    });
    expect(b.fileUri).toBe(a.fileUri);
    expect(await cache.lookup(firstScope)).not.toBeNull();
    expect(await cache.lookup(secondScope)).not.toBeNull();
    directory.delete();
  });

  it('persists the index and scope across instances', async () => {
    const directory = root('persist');
    const scope = {
      computerId: 'c1',
      sessionId: 's1',
      kind: 'file' as const,
      path: 'persist.txt',
      size: 4,
      updatedAt: 1,
    };
    const first = new PreviewCache({ root: directory, maxBytes: 1024 });
    await first.storeText(scope, 'keep', {
      binary: false,
      originalName: 'persist.txt',
      mimeType: 'text/plain',
      sha256: sha('keep'),
    });
    await first.setMaxBytes(1024);

    const second = new PreviewCache({ root: directory, maxBytes: 1024 });
    const hit = await second.lookup(scope);
    expect(hit?.sha256).toBe(sha('keep'));
    directory.delete();
  });

  it('normalizes limits and scope keys', () => {
    expect(normalizeCacheMaxBytes(undefined)).toBe(PREVIEW_CACHE_DEFAULT_MAX_BYTES);
    expect(normalizeCacheMaxBytes(-1)).toBe(PREVIEW_CACHE_DEFAULT_MAX_BYTES);
    expect(normalizeCacheMaxBytes(123)).toBe(123);
    expect(PREVIEW_CACHE_DEFAULT_MAX_BYTES).toBe(2 * 1024 ** 3);
    expect(PREVIEW_CACHE_LIMIT_OPTIONS).toContain(2 * 1024 ** 3);
    expect(
      scopeKey({
        computerId: 'c',
        sessionId: 's',
        kind: 'diff',
        path: 'p',
        revision: 'r',
      }),
    ).toContain('diff');
  });

  it('[mobile-workspace/preview-cache-scope] 文件作用域可选包含 sha256', () => {
    const base = {
      computerId: 'c',
      sessionId: 's',
      kind: 'file' as const,
      path: 'img/a.png',
      size: 10,
      updatedAt: 2,
    };
    expect(scopeKey(base)).toBe(JSON.stringify(['file', 'c', 's', 'img/a.png', 10, 2]));
    expect(scopeKey({ ...base, sha256: 'abc' })).toBe(
      JSON.stringify(['file', 'c', 's', 'img/a.png', 10, 2, 'abc']),
    );
    expect(scopeKey({ ...base, sha256: '' })).toBe(scopeKey(base));
  });

  it('maps common media file types for system preview', () => {
    expect(mimeTypeForName('video.MP4')).toBe('video/mp4');
    expect(mimeTypeForName('clip.mov')).toBe('video/quicktime');
    expect(mimeTypeForName('clip.webm')).toBe('video/webm');
    expect(mimeTypeForName('audio.m4a')).toBe('audio/mp4');
    expect(mimeTypeForName('bitmap.bmp')).toBe('image/bmp');
    expect(mimeTypeForName('unknown.bin')).toBe('application/octet-stream');
  });

  it('detects images that can render in-app', () => {
    expect(isInAppImageName('photo.PNG')).toBe(true);
    expect(isInAppImageName('photo.jpeg')).toBe(true);
    expect(isInAppImageName('anim.gif')).toBe(true);
    expect(isInAppImageName('shot.webp')).toBe(true);
    expect(isInAppImageName('bitmap.bmp')).toBe(true);
    expect(isInAppImageName('vector.svg')).toBe(false);
    expect(isInAppImageName('doc.pdf')).toBe(false);
    expect(isInAppImageName('photo.png.backup')).toBe(false);
  });

  it('detects videos that can play in-app', () => {
    expect(isInAppVideoName('clip.MP4')).toBe(true);
    expect(isInAppVideoName('clip.m4v')).toBe(true);
    expect(isInAppVideoName('clip.mov')).toBe(true);
    expect(isInAppVideoName('clip.webm')).toBe(false);
    expect(isInAppVideoName('clip.mkv')).toBe(false);
    expect(isInAppMediaName('clip.mp4')).toBe(true);
    expect(isInAppMediaName('photo.png')).toBe(true);
    expect(isInAppMediaName('doc.pdf')).toBe(false);
  });
});
