import { ALLOWED_IMAGE_MIME_TYPES, MAX_NATIVE_IMAGE_BYTES } from '@agentgo/core/attachments';
import type { AttachmentDelivery, TurnAttachmentInput } from '@agentgo/provider';

export { renderAttachmentHint } from '@agentgo/core/attachments';

/**
 * Pick the attachment delivery mode. Native image blocks are only used for
 * Claude when both the Agent and the selected model can see images, and the
 * route does not translate the request to another protocol.
 */
export function selectAttachmentDelivery(input: {
  attachments: readonly Pick<TurnAttachmentInput, 'mimeType' | 'size'>[];
  agentId: string;
  agentVision: boolean;
  modelVision: boolean;
  route: 'native' | 'gateway';
  resolvedProtocol?: string;
  inboundProtocol: string;
}): AttachmentDelivery {
  // Delivery is selected for the entire turn, including mixed batches.
  if (input.attachments.some((file) =>
    !ALLOWED_IMAGE_MIME_TYPES.has(file.mimeType) || file.size > MAX_NATIVE_IMAGE_BYTES
  )) return 'path';
  if (input.agentId !== 'claude') return 'path';
  if (!input.agentVision || !input.modelVision) return 'path';
  const routeKeepsImages =
    input.route === 'native' || input.resolvedProtocol === input.inboundProtocol;
  return routeKeepsImages ? 'native' : 'path';
}
