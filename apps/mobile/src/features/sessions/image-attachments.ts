import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import {
  ATTACHMENT_CHUNK_BYTES,
  IMAGE_COMPRESSION_THRESHOLD_BYTES,
  MAX_IMAGE_PREVIEW_BYTES,
  MAX_ATTACHMENTS_PER_TURN,
  normalizeImageMime,
} from '@agentgo/core/attachments';
import { Buffer } from 'buffer';
import { File, FileMode, Paths } from 'expo-file-system';
import type { RelayPort } from '../../platform/relay-provider.js';
import { readIncomingFile } from '../inbox/attachments.js';
import * as ImageManipulator from 'expo-image-manipulator';
import type { ImagePickerAsset } from 'expo-image-picker';

export { normalizeImageMime };

export const MAX_PENDING_IMAGES = MAX_ATTACHMENTS_PER_TURN;
export function canPreviewImage(file: { mimeType: string; size: number }): boolean {
  return normalizeImageMime(file.mimeType) !== undefined &&
    file.size > 0 && file.size <= MAX_IMAGE_PREVIEW_BYTES;
}

export type PendingImageStatus = 'uploading' | 'ready' | 'error';

export interface MobilePendingImage {
  localId: string;
  clientTurnId: string;
  clientAttachmentId: string;
  uri: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  status: PendingImageStatus;
  progress: number;
  attachmentId?: string;
  error?: string;
}

export function sha256HexBytes(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

export function randomImageId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `image-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function withJpegName(name: string): string {
  const base = name.replace(/\.[^./\\]+$/, '');
  return `${base.length > 0 ? base : 'image'}.jpg`;
}

export async function preparePickedImage(
  asset: ImagePickerAsset,
): ReturnType<typeof readIncomingFile> {
  const rawMime = (asset.mimeType ?? '').trim().toLowerCase();
  const isHeic =
    rawMime.includes('heic') ||
    rawMime.includes('heif') ||
    /\.(heic|heif)$/i.test(asset.fileName ?? '');
  let mimeType = normalizeImageMime(rawMime);
  if (mimeType === undefined && rawMime.length > 0 && !isHeic) {
    return { error: 'unsupported' };
  }

  let uri = asset.uri;
  let name = asset.fileName ?? 'image.jpg';
  try {
    if (isHeic || mimeType === undefined ||
        (asset.fileSize ?? new File(uri).size) > IMAGE_COMPRESSION_THRESHOLD_BYTES) {
      const converted = await ImageManipulator.manipulateAsync(uri, [], {
        compress: 0.85,
        format: ImageManipulator.SaveFormat.JPEG,
      });
      uri = converted.uri;
      name = withJpegName(name);
      mimeType = 'image/jpeg';
    }
    return readIncomingFile({ uri, name, mimeType, size: new File(uri).size });
  } catch {
    return { error: 'read_failed' };
  }
}

// Keep previews outside the JS heap. Only supported raster images below
// the preview limit are eligible, even if a remote peer reports a larger size.
export async function loadImagePreview(
  relay: Pick<RelayPort, 'request'>,
  sessionId: string,
  attachmentId: string,
  mimeType: string,
  active: () => boolean,
): Promise<File | undefined> {
  const image = normalizeImageMime(mimeType);
  if (!image) return undefined;
  const target = new File(Paths.cache, `agentgo-${randomImageId()}.${image.slice(6)}`);
  try {
    target.create();
    const handle = target.open(FileMode.WriteOnly);
    try {
      let offset = 0;
      let total: number | undefined;
      while (active()) {
        const reply = (await relay.request('read_attachment', {
          sessionId, attachmentId, offset, length: ATTACHMENT_CHUNK_BYTES,
        })) as { data: string; eof: boolean; totalSize: number };
        if (!active()) break;
        total ??= reply.totalSize;
        if (total !== reply.totalSize || !Number.isSafeInteger(total) ||
            total <= 0 || total > MAX_IMAGE_PREVIEW_BYTES) break;
        const bytes = Buffer.from(reply.data, 'base64');
        if (!bytes.length || bytes.length > ATTACHMENT_CHUNK_BYTES || offset + bytes.length > total) break;
        // Expo JSI identifies typed arrays by constructor name. A Buffer subclass
        // traps in Swift before the promise can reject. Expose only this chunk.
        await handle.writeBytes(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
        offset += bytes.length;
        if (reply.eof && offset === total) return target;
        if (reply.eof || offset === total) break;
      }
    } finally {
      handle.close();
    }
  } catch {
    // A missing remote preview must not break the conversation.
  }
  if (target.exists) target.delete();
  return undefined;
}
