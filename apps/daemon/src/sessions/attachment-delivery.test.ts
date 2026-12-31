import { describe, expect, it } from 'vitest';
import { MAX_NATIVE_IMAGE_BYTES } from '@agentgo/core/attachments';
import type { TurnAttachmentInput } from '@agentgo/provider';
import { renderAttachmentHint, selectAttachmentDelivery } from './attachment-delivery.js';

function delivery(
  overrides: Partial<Parameters<typeof selectAttachmentDelivery>[0]> = {},
): string {
  return selectAttachmentDelivery({
    attachments: [{ mimeType: 'image/png', size: 123 }],
    agentId: 'claude',
    agentVision: true,
    modelVision: true,
    route: 'native',
    inboundProtocol: 'anthropic_messages',
    ...overrides,
  });
}

describe('[provider-adapters/attachment-path-fallback] 投递方式选择', () => {
  it('Claude + Agent/模型 vision + native 路由使用 native', () => {
    expect(delivery()).toBe('native');
  });

  it('[session-chat/document-delivery] 文档与混合附件始终走路径', () => {
    const document = { mimeType: 'application/pdf', size: 123 };
    expect(delivery({ attachments: [document] })).toBe('path');
    expect(delivery({ attachments: [{ mimeType: 'image/svg+xml', size: 123 }] })).toBe('path');
    expect(delivery({ attachments: [{ mimeType: 'image/png', size: 123 }, document] })).toBe('path');
  });

  it('大图与小图混合时只投递工作区路径', () => {
    const image = { mimeType: 'image/jpeg', size: MAX_NATIVE_IMAGE_BYTES };
    expect(delivery({ attachments: [image] })).toBe('native');
    expect(delivery({ attachments: [image, { ...image, size: image.size + 1 }] })).toBe('path');
  });

  it('模型不支持 vision 时使用 path', () => {
    expect(delivery({ modelVision: false })).toBe('path');
  });

  it('Agent 不支持 vision 时使用 path', () => {
    expect(delivery({ agentVision: false })).toBe('path');
  });

  it('跨协议 gateway 使用 path', () => {
    expect(
      delivery({
        route: 'gateway',
        resolvedProtocol: 'openai_chat',
        inboundProtocol: 'anthropic_messages',
      }),
    ).toBe('path');
  });

  it('同协议 gateway 可以使用 native', () => {
    expect(
      delivery({
        route: 'gateway',
        resolvedProtocol: 'anthropic_messages',
        inboundProtocol: 'anthropic_messages',
      }),
    ).toBe('native');
  });

  it('非 Claude Agent 即使声明 vision 也使用 path', () => {
    expect(delivery({ agentId: 'codex' })).toBe('path');
  });
});

describe('[provider-adapters/attachment-path-fallback] 路径提示', () => {
  it('包含 workspace 相对路径与 mime', () => {
    const attachment: TurnAttachmentInput = {
      id: 'attachment-1',
      name: 'screenshot.png',
      mimeType: 'image/png',
      size: 123,
      sha256: 'a'.repeat(64),
      daemonPath: '/home/agentgo/attachments/session/attachment-1',
      workspacePath: '.agentgo/uploads/session/turn/screenshot.png',
    };
    const hint = renderAttachmentHint([attachment]);
    expect(hint).toContain('.agentgo/uploads/session/turn/screenshot.png');
    expect(hint).toContain('image/png');
    expect(hint).toContain('workspace-relative');
  });

  it('没有附件时提示为空', () => {
    expect(renderAttachmentHint([])).toBe('');
  });
});
