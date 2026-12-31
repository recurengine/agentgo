import { Buffer } from 'buffer';
import {
  ATTACHMENT_CHUNK_BYTES,
  MAX_ATTACHMENT_BYTES,
  normalizeDocumentMime,
  normalizeImageMime,
} from '@agentgo/core/attachments';
import { File, FileMode } from 'expo-file-system';
import type { IncomingFile } from '../../platform/file-intake.js';
import type { RelayPort } from '../../platform/relay-provider.js';

export type PreparedAttachment = IncomingFile & { sha256: string };
type PreparationResult = PreparedAttachment | { error: 'unsupported' | 'too_large' | 'read_failed' };

export async function readIncomingFile(file: IncomingFile): Promise<PreparationResult> {
  const { uri, name } = file;
  const mimeType = normalizeDocumentMime(file.mimeType, name) ?? normalizeImageMime(file.mimeType);
  if (!mimeType) return { error: 'unsupported' };
  if (file.size > MAX_ATTACHMENT_BYTES) return { error: 'too_large' };
  try {
    const source = new File(uri);
    const size = source.size;
    if (size > MAX_ATTACHMENT_BYTES) return { error: 'too_large' };
    if (!size || size !== file.size) return { error: 'read_failed' };
    // The upload protocol requires the digest before the first chunk. Expo computes
    // it natively in 64 KiB blocks, without materializing the file on the JS heap.
    return { uri, name, mimeType, size, sha256: await source.digest('SHA-256') };
  } catch {
    return { error: 'read_failed' };
  }
}

export async function stageAttachment(
  relay: Pick<RelayPort, 'request'>,
  sessionId: string,
  file: PreparedAttachment & { clientTurnId: string; clientAttachmentId: string },
  onProgress: (percent: number) => void,
  active: () => boolean,
  canAbort = active,
): Promise<{ id: string; sha256: string }> {
  const { name, mimeType, clientTurnId, clientAttachmentId, size, sha256 } = file;
  if (!active()) throw new Error('Upload cancelled');
  const source = new File(file.uri);
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_ATTACHMENT_BYTES || source.size !== size) {
    throw new Error('Invalid attachment size');
  }
  // Never include the phone-local URI when forwarding the attachment metadata.
  const { uploadId } = (await relay.request('stage_attachment_begin', {
    sessionId, clientTurnId, clientAttachmentId, name, mimeType, size, sha256,
  })) as { uploadId: string };
  try {
    const handle = source.open(FileMode.ReadOnly);
    try {
      let offset = 0;
      while (offset < size && active()) {
        const bytes = await handle.readBytes(Math.min(ATTACHMENT_CHUNK_BYTES, size - offset));
        if (!active()) throw new Error('Upload cancelled');
        if (!bytes.byteLength) throw new Error('Incomplete attachment');
        const reply = (await relay.request('stage_attachment_chunk', {
          sessionId,
          uploadId,
          offset,
          data: Buffer.from(bytes).toString('base64'),
        })) as { accepted: number };
        if (reply.accepted !== offset + bytes.byteLength) throw new Error('Invalid attachment offset');
        offset = reply.accepted;
        if (active()) onProgress(Math.min(99, Math.round((100 * offset) / size)));
      }
    } finally {
      handle.close();
    }
    if (!active()) throw new Error('Upload cancelled');
    const { attachment } = (await relay.request('stage_attachment_commit', {
      sessionId,
      uploadId,
    })) as {
      attachment?: { id: string; sha256: string };
    };
    if (!attachment?.id) throw new Error('Missing attachment');
    return attachment;
  } catch (error) {
    if (canAbort())
      void relay.request('stage_attachment_abort', { sessionId, uploadId }).catch(() => {});
    throw error;
  }
}
