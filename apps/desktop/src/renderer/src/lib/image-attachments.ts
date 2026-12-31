import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import {
  ATTACHMENT_CHUNK_BYTES,
  IMAGE_COMPRESSION_THRESHOLD_BYTES,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_TURN,
} from '@agentgo/core/attachments';

export { normalizeImageMime } from '@agentgo/core/attachments';

export const MAX_PENDING_IMAGES = MAX_ATTACHMENTS_PER_TURN;
export const MAX_IMAGE_BYTES = MAX_ATTACHMENT_BYTES;
export const IMAGE_UPLOAD_CHUNK_BYTES = ATTACHMENT_CHUNK_BYTES;

export type PendingImageStatus = 'uploading' | 'ready' | 'error';

export interface PendingImage {
  localId: string;
  clientTurnId: string;
  clientAttachmentId: string;
  file: File;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  previewUrl: string;
  status: PendingImageStatus;
  progress: number;
  attachmentId?: string;
  error?: string;
}

export async function* imageChunks(file: File): AsyncGenerator<Uint8Array> {
  for (let start = 0; start < file.size; start += IMAGE_UPLOAD_CHUNK_BYTES) {
    const part = file.size <= IMAGE_UPLOAD_CHUNK_BYTES
      ? file
      : file.slice(start, start + IMAGE_UPLOAD_CHUNK_BYTES);
    yield new Uint8Array(await part.arrayBuffer());
  }
}

export async function sha256Hex(file: File): Promise<string> {
  const hash = sha256.create();
  for await (const bytes of imageChunks(file)) hash.update(bytes);
  return bytesToHex(hash.digest());
}

export async function compressImageFile(file: File): Promise<File> {
  if (file.size <= IMAGE_COMPRESSION_THRESHOLD_BYTES) return file;
  if (
    typeof createImageBitmap !== 'function' ||
    typeof document === 'undefined'
  ) {
    return file;
  }
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(
      1,
      8000 / Math.max(bitmap.width, bitmap.height),
      Math.sqrt(IMAGE_COMPRESSION_THRESHOLD_BYTES / file.size),
    );
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (context === null) {
      bitmap.close();
      return file;
    }
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.85),
    );
    if (blob === null) return file;
    const base = file.name.replace(/\.[^./\\]+$/, '');
    return new File([blob], `${base.length > 0 ? base : 'image'}.jpg`, {
      type: 'image/jpeg',
    });
  } catch {
    return file;
  }
}

export function randomAttachmentId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `image-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
