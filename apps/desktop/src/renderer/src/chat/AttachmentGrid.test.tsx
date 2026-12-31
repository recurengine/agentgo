import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createFakeDaemon } from '../test-utils.js';
import { AttachmentGrid } from './AttachmentGrid.js';

it('[session-chat/document-delivery] 文档以文件名与大小展示，不下载为图片', () => {
  const { client } = createFakeDaemon();
  const read = vi.spyOn(client, 'readAttachment');
  const meta = { size: 2048, sha256: 'a'.repeat(64) };
  render(
    <AttachmentGrid
      attachments={[
        { ...meta, id: 'document', name: '合同.pdf', mimeType: 'application/pdf' },
        { ...meta, id: 'image', name: '截图.png', mimeType: 'image/png' },
      ]}
      client={client}
      sessionId="session"
      labels={{ viewImage: '查看图片', close: '关闭', loadFailed: '加载失败' }}
      previewUrls={{ image: 'blob:test' }}
    />,
  );
  expect(read).not.toHaveBeenCalled();
  expect(screen.getByText('合同.pdf')).toBeTruthy();
  expect(screen.getByText('2 KB')).toBeTruthy();
  expect(screen.getAllByRole('img')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: '查看图片: 截图.png' }));
  expect(screen.getByRole('dialog')).toBeTruthy();
});

it('HTML、SVG 和超大图片仅显示文件卡片，不自动下载或运行', () => {
  const { client } = createFakeDaemon();
  const read = vi.spyOn(client, 'readAttachment');
  const meta = { size: 1024, sha256: 'b'.repeat(64) };
  render(
    <AttachmentGrid
      attachments={[
        { ...meta, id: 'html', name: '页面.html', mimeType: 'text/html' },
        { ...meta, id: 'svg', name: '图.svg', mimeType: 'image/svg+xml' },
        { ...meta, id: 'png', name: '大图.png', mimeType: 'image/png', size: 100 * 1024 * 1024 },
      ]}
      client={client}
      sessionId="session"
      labels={{ viewImage: '查看图片', close: '关闭', loadFailed: '加载失败' }}
      previewUrls={{}}
    />,
  );
  expect(read).not.toHaveBeenCalled();
  for (const file of ['页面.html', '图.svg', '大图.png']) expect(screen.getByText(file)).toBeTruthy();
  expect(screen.queryByRole('img')).toBeNull();
});
