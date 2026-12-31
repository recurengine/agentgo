import * as FileSystem from 'expo-file-system/legacy';
import { requireOptionalNativeModule } from 'expo';
import {
  discardIncomingFiles, restoredIntakeUri, pickFiles, subscribeIncomingFiles, takeIncomingFiles, type IncomingFile,
} from '../file-intake';

jest.mock('expo', () => ({
  requireOptionalNativeModule: jest.fn(() => ({
    takeIncomingFiles: jest.fn(),
    pickFiles: jest.fn(),
    addListener: jest.fn(),
  })),
}));

jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///documents/',
  deleteAsync: jest.fn(async () => {}),
  copyAsync: jest.fn(async () => {}),
  getInfoAsync: jest.fn(async () => ({ exists: true, size: 456 })),
}));

const native = jest.mocked(requireOptionalNativeModule).mock.results[0]?.value;
const uri = 'file:///documents/AgentGoIntake/01d32cde-9e44-4ea7-abf3-fe7c688b4125';
const pdf: IncomingFile = { uri, name: '通知.pdf', size: 123, mimeType: 'application/pdf' };

describe('[file-inbox/intake] native file handoff', () => {
  beforeEach(() => jest.clearAllMocks());

  it('restores only native identifiers under the current document directory', () => {
    expect(restoredIntakeUri(uri.replace('/documents/', '/old-container/'))).toBe(uri);
    expect(restoredIntakeUri('file:///Documents/other.txt')).toBeUndefined();
    expect(restoredIntakeUri(uri + '/../other.txt')).toBeUndefined();
  });

  it('normalizes generic document types, consumes each batch once and releases listeners', async () => {
    native.takeIncomingFiles.mockResolvedValueOnce([{ ...pdf, mimeType: 'application/octet-stream' }])
      .mockResolvedValueOnce([]);
    const remove = jest.fn();
    native.addListener.mockReturnValue({ remove });
    const notify = jest.fn();
    const unsubscribe = subscribeIncomingFiles(notify);
    expect(native.addListener).toHaveBeenCalledWith('onIncomingFiles', notify);
    await expect(takeIncomingFiles()).resolves.toEqual([pdf]);
    await expect(takeIncomingFiles()).resolves.toEqual([]);
    expect(FileSystem.deleteAsync).not.toHaveBeenCalled();
    unsubscribe();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('accepts the full 100 MiB limit through both share and picker entry points', async () => {
    const full = { ...pdf, size: 100 * 1024 * 1024 };
    native.takeIncomingFiles.mockResolvedValueOnce([full]);
    native.pickFiles.mockResolvedValueOnce([full]);
    await expect(takeIncomingFiles()).resolves.toEqual([full]);
    await expect(pickFiles()).resolves.toEqual([full]);
  });

  it.each([
    ['页面.HTML', 'text/html; charset=utf-8', 'text/html'],
    ['网页.htm', 'application/octet-stream', 'text/html'],
    ['图.svg', 'image/svg+xml', 'image/svg+xml'],
    ['app.js', 'application/javascript', 'text/javascript'],
  ])('receives %s from another app without converting it', async (name, mimeType, expected) => {
    native.takeIncomingFiles.mockResolvedValueOnce([{ ...pdf, name, mimeType }]);
    await expect(takeIncomingFiles()).resolves.toEqual([{ ...pdf, name, mimeType: expected }]);
    expect(FileSystem.copyAsync).not.toHaveBeenCalled();
  });

  it('distinguishes picker cancellation from unsupported or oversized files', async () => {
    native.pickFiles.mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ ...pdf, name: 'binary.exe' }])
      .mockResolvedValueOnce([{ ...pdf, size: 100 * 1024 * 1024 + 1 }])
      .mockResolvedValueOnce(Array(5).fill(pdf));
    await expect(pickFiles()).resolves.toEqual([]);
    await expect(pickFiles()).rejects.toMatchObject({ code: 'unsupported' });
    await expect(pickFiles()).rejects.toMatchObject({ code: 'too_large' });
    await expect(pickFiles()).rejects.toMatchObject({ code: 'limit' });
  });

  it('cleans up the whole rejected batch and never deletes a provider or arbitrary file', async () => {
    const other = { ...pdf, uri: uri.replace('01d3', '361b'), name: '../outside.pdf' };
    native.takeIncomingFiles.mockResolvedValueOnce([pdf, other]);
    await expect(takeIncomingFiles()).rejects.toMatchObject({ code: 'unsupported' });
    await discardIncomingFiles([
      { uri: 'content://provider/path' },
      { uri: 'file:///documents/AgentGoIntake/../outside.pdf' },
      { uri: 'file:///documents/something-else' },
    ]);
    expect(jest.mocked(FileSystem.deleteAsync).mock.calls.map(([url]) => url)).toEqual([uri, other.uri]);
  });

  it('retains a JPEG in persistent storage when a picker supplies HEIC', async () => {
    native.pickFiles.mockResolvedValueOnce([{ ...pdf, name: 'camera.HEIC', mimeType: 'image/heic' }]);
    await expect(pickFiles()).resolves.toEqual([{ uri, name: 'camera.jpg', size: 456, mimeType: 'image/jpeg' }]);
    expect(FileSystem.copyAsync).toHaveBeenCalledWith({ from: uri + '-jpeg', to: uri });
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(uri + '-jpeg', { idempotent: true });
  });
});
