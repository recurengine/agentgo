import { describe, expect, it } from 'vitest';
import { DOCUMENT_MIME_TYPES, isTextDocumentMime, normalizeDocumentMime, normalizeImageMime } from './index.js';

describe('[session-chat/document-delivery] 文档类型', () => {
  it('识别扩展名、通用类型和系统分享的文本别名', () => {
    for (const [extension, type] of Object.entries(DOCUMENT_MIME_TYPES)) {
      const name = '报告.' + extension.toUpperCase();
      expect(normalizeDocumentMime(type, name)).toBe(type);
      expect(normalizeDocumentMime('', name)).toBe(type);
      expect(normalizeDocumentMime('application/octet-stream', name)).toBe(type);
    }
    expect(normalizeDocumentMime('text/plain; charset=utf-8', '说明.md')).toBe('text/markdown');
    expect(normalizeDocumentMime('application/vnd.ms-excel', '名单.csv')).toBe('text/csv');
  });

  it.each([
    ['网页.HTML', 'text/html; charset=UTF-8', 'text/html'],
    ['page.htm', 'text/plain', 'text/html'],
    ['style.css', 'text/css', 'text/css'],
    ['script.js', 'application/javascript', 'text/javascript'],
    ['script.mjs', 'text/x-javascript', 'text/javascript'],
    ['data.json', 'text/plain', 'application/json'],
    ['index.ts', 'video/mp2t', 'text/typescript'],
    ['tree.xml', 'text/xml', 'application/xml'],
    ['图.svg', 'image/svg+xml', 'image/svg+xml'],
    ['settings.yml', 'text/x-yaml', 'application/yaml'],
    ['code.py', 'text/x-python-script', 'text/x-python'],
  ])('按 UTF-8 文档接收 %s，不走图片分支', (name, mime, canonical) => {
    expect(normalizeDocumentMime(mime, name)).toBe(canonical);
    expect(isTextDocumentMime(canonical)).toBe(true);
    expect(normalizeImageMime(canonical)).toBeUndefined();
  });

  it('[session-chat/document-rejected] 拒绝不匹配类型、无后缀及伪装文件', () => {
    expect(normalizeDocumentMime('text/html', 'page.html.exe')).toBeUndefined();
    expect(normalizeDocumentMime('image/png', 'page.html')).toBeUndefined();
    expect(normalizeDocumentMime('application/pdf', '报告.txt')).toBeUndefined();
    expect(normalizeDocumentMime('application/pdf', '报告.pdf.exe')).toBeUndefined();
    expect(normalizeDocumentMime('text/plain', '报告')).toBeUndefined();
    expect(normalizeDocumentMime('image/png', '截图.pdf')).toBeUndefined();
    expect(normalizeDocumentMime('', '报告.constructor')).toBeUndefined();
    expect(normalizeDocumentMime('', '报告.__proto__')).toBeUndefined();
  });
});
