import {
  MAX_ATTACHMENTS_PER_TURN,
  MAX_ATTACHMENT_BYTES,
  normalizeDocumentMime,
  normalizeImageMime,
} from '@agentgo/core/attachments';
import { requireOptionalNativeModule } from 'expo';
import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';

export interface IncomingFile {
  uri: string;
  name: string;
  mimeType: string;
  size: number;
}

interface FileIntake {
  pickFiles(): Promise<IncomingFile[]>;
  takeIncomingFiles(): Promise<IncomingFile[]>;
  addListener(event: 'onIncomingFiles', callback: () => void): { remove(): void };
}

const native = requireOptionalNativeModule<FileIntake>('FileIntake');

function fail(code: 'limit' | 'too_large' | 'unsupported' | 'read_failed'): never {
  throw Object.assign(new Error(code), { code });
}

// Only delete native copies. Display names and external content URLs are never paths.
function isOwned(uri: string): boolean {
  if (!FileSystem.documentDirectory) return false;
  const root = FileSystem.documentDirectory + 'AgentGoIntake/';
  return uri.startsWith(root) && /^[a-f\d-]{36}$/i.test(uri.slice(root.length));
}

// Container roots may change after an iOS app update. Rebuild the URI using
// only the identifier of a native copy, never a persisted absolute path.
export function restoredIntakeUri(uri: string): string | undefined {
  const id = /\/AgentGoIntake\/([a-f\d-]{36})$/i.exec(uri)?.[1];
  if (!id || !FileSystem.documentDirectory) return undefined;
  return FileSystem.documentDirectory + 'AgentGoIntake/' + id;
}

export async function discardIncomingFiles(files: readonly Pick<IncomingFile, 'uri'>[]): Promise<void> {
  for (const { uri } of files) {
    if (isOwned(uri)) await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
  }
}

async function normalize(file: IncomingFile): Promise<IncomingFile> {
  const { uri, size } = file;
  if (!isOwned(uri) || !Number.isSafeInteger(size) || size <= 0) fail('read_failed');
  if (size > MAX_ATTACHMENT_BYTES) fail('too_large');
  const name = file.name.trim();
  if (/[/\\\p{Cc}]/u.test(name) || !name) fail('unsupported');
  const mimeType = file.mimeType.trim().toLowerCase();
  const document = normalizeDocumentMime(mimeType, name);
  if (document) return { uri, size, name, mimeType: document };
  const extension = name.split('.').pop()?.toLowerCase();
  if (extension === 'heic' || extension === 'heif') {
    const converted = await ImageManipulator.manipulateAsync(uri, [], {
      compress: 0.85, format: ImageManipulator.SaveFormat.JPEG,
    });
    try {
      const info = await FileSystem.getInfoAsync(converted.uri);
      if (!info.exists || !info.size) fail('read_failed');
      if (info.size > MAX_ATTACHMENT_BYTES) fail('too_large');
      await FileSystem.copyAsync({ from: converted.uri, to: uri });
      return { uri, name: name.replace(/\.hei[cf]$/i, '.jpg'), size: info.size, mimeType: 'image/jpeg' };
    } finally {
      await FileSystem.deleteAsync(converted.uri, { idempotent: true }).catch(() => {});
    }
  }
  const image = normalizeImageMime('image/' + extension);
  if (!image || (mimeType && mimeType !== 'application/octet-stream' && normalizeImageMime(mimeType) !== image)) {
    fail('unsupported');
  }
  return { uri, size, name, mimeType: image };
}

async function accept(files: IncomingFile[]): Promise<IncomingFile[]> {
  try {
    if (files.length > MAX_ATTACHMENTS_PER_TURN) fail('limit');
    const result: IncomingFile[] = [];
    for (const file of files) result.push(await normalize(file));
    return result;
  } catch (error) {
    await discardIncomingFiles(files);
    throw error;
  }
}

export async function pickFiles(): Promise<IncomingFile[]> {
  if (!native) fail('read_failed');
  return accept(await native.pickFiles());
}

export async function takeIncomingFiles(): Promise<IncomingFile[]> {
  return native ? accept(await native.takeIncomingFiles()) : [];
}

export function subscribeIncomingFiles(onChange: () => void): () => void {
  const subscription = native?.addListener('onIncomingFiles', onChange);
  return () => subscription?.remove();
}
