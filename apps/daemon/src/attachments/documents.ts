import { createHash } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';
import {
  ATTACHMENT_CHUNK_BYTES,
  DOCUMENT_MIME_TYPES,
  isTextDocumentMime,
  type DocumentMimeType,
} from '@agentgo/core/attachments';
import { DaemonError } from '../errors.js';

async function readExactly(file: FileHandle, offset: number, buffer: Buffer): Promise<Buffer> {
  let read = 0;
  while (read < buffer.length) {
    const { bytesRead } = await file.read(buffer, read, buffer.length - read, offset + read);
    if (!bytesRead) throw new DaemonError('failed_precondition', 'attachment size mismatch');
    read += bytesRead;
  }
  return buffer;
}

/**
 * Inspect an Office ZIP without extracting content. The end record has at
 * most 65,535 bytes of comment. Walk directory and local headers on disk, so
 * even an archive full of large images never needs to fit in memory.
 */
async function isOfficePackage(
  file: FileHandle,
  size: number,
  mainPart: string,
): Promise<boolean> {
  const length = Math.min(size, 22 + 0xffff);
  const tail = await readExactly(file, size - length, Buffer.allocUnsafe(length));
  const end = tail.lastIndexOf('PK\x05\x06');
  const directoryEnd = size - length + end;
  if (
    end < 0 ||
    directoryEnd < 30 ||
    end + 22 > length ||
    end + 22 + tail.readUInt16LE(end + 20) !== length ||
    tail.readUInt32LE(end + 4) !== 0
  ) return false;

  const entries = tail.readUInt16LE(end + 10);
  const directory = tail.readUInt32LE(end + 16);
  if (
    entries !== tail.readUInt16LE(end + 8) ||
    directory + tail.readUInt32LE(end + 12) !== directoryEnd
  ) return false;
  const required = new Set(['[Content_Types].xml', mainPart]);
  const record = Buffer.allocUnsafe(46);
  const localHeader = Buffer.allocUnsafe(30 + 0xffff);
  const nameBuffer = Buffer.allocUnsafe(0xffff);
  let cursor = directory;
  for (let index = 0; index < entries; index++) {
    if (cursor + 46 > directoryEnd) return false;
    await readExactly(file, cursor, record);
    if (record.readUInt32LE(0) !== 0x02014b50) return false;
    const nameLength = record.readUInt16LE(28);
    const next = cursor + 46 + nameLength + record.readUInt16LE(30) + record.readUInt16LE(32);
    const local = record.readUInt32LE(42);
    const method = record.readUInt16LE(10);
    if (
      next > directoryEnd ||
      (method !== 0 && method !== 8) ||
      (record.readUInt16LE(8) & 1) !== 0 ||
      local + 30 + nameLength > directory
    ) return false;
    const header = await readExactly(file, local, localHeader.subarray(0, 30 + nameLength));
    const nameBytes = await readExactly(file, cursor + 46, nameBuffer.subarray(0, nameLength));
    const dataStart = local + 30 + nameLength + header.readUInt16LE(28);
    if (
      header.readUInt32LE(0) !== 0x04034b50 ||
      header.readUInt16LE(8) !== method ||
      header.readUInt16LE(26) !== nameLength ||
      !nameBytes.equals(header.subarray(30)) ||
      dataStart + record.readUInt32LE(20) > directory
    ) return false;
    const name = nameBytes.toString('utf8');
    if (
      name.startsWith('/') ||
      name.includes('\\') ||
      name.split('/').includes('..') ||
      /(^|\/)vbaProject\.bin$/i.test(name)
    ) return false;
    if (record.readUInt32LE(20) > 0 && record.readUInt32LE(24) > 0) required.delete(name);
    cursor = next;
  }
  return cursor === directoryEnd && required.size === 0;
}

const officeParts = new Map<DocumentMimeType, string>([
  [DOCUMENT_MIME_TYPES.docx, 'word/document.xml'],
  [DOCUMENT_MIME_TYPES.xlsx, 'xl/workbook.xml'],
  [DOCUMENT_MIME_TYPES.pptx, 'ppt/presentation.xml'],
]);

/** Feed the hash and UTF-8 validator from one fixed-size buffer. Keep just
 * the signature for image detection. No document body is rendered or run. */
export async function inspectAttachment(
  path: string,
  size: number,
  document?: DocumentMimeType,
): Promise<{ sha256: string; header: Buffer; valid: boolean }> {
  const file = await open(path, 'r');
  try {
    const hash = createHash('sha256');
    const decoder = document && isTextDocumentMime(document)
      ? new TextDecoder('utf-8', { fatal: true })
      : undefined;
    let valid = true;
    const header = Buffer.alloc(Math.min(12, size));
    const buffer = Buffer.allocUnsafe(Math.min(ATTACHMENT_CHUNK_BYTES, size));
    for (let offset = 0; offset < size; offset += buffer.length) {
      const chunk = await readExactly(file, offset, buffer.subarray(0, size - offset));
      hash.update(chunk);
      if (offset === 0) chunk.copy(header);
      if (decoder && valid) {
        try {
          // Flush the decoder on the last chunk to reject incomplete characters.
          decoder.decode(chunk, { stream: offset + chunk.length < size });
          valid = !chunk.includes(0);
        } catch {
          valid = false;
        }
      }
    }
    if (document) {
      const mainPart = officeParts.get(document);
      if (decoder) {
        valid = valid && header.toString('latin1', 0, 5) !== '%PDF-';
      } else if (document === DOCUMENT_MIME_TYPES.pdf) {
        const tail = Buffer.allocUnsafe(Math.min(1024, size));
        valid = /^%PDF-\d\.\d/.test(header.toString('latin1', 0, 8)) &&
          (await readExactly(file, size - tail.length, tail)).includes('%%EOF');
      } else {
        valid = mainPart !== undefined && header.length >= 4 &&
          header.readUInt32LE(0) === 0x04034b50 && await isOfficePackage(file, size, mainPart);
      }
    }
    return { sha256: hash.digest('hex'), header, valid };
  } finally {
    await file.close();
  }
}
