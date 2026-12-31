import { describe, expect, it } from 'vitest';
import {
  emptySessionDraft,
  appendQueuedPrompt,
  removeQueuedPrompt,
  restoreFailedSubmission,
  sanitizeSessionDraft,
  sanitizeSessionQueue,
  sessionDraftKey,
  type SessionDraft,
} from './index.js';

const image = {
  id: 'img-1',
  name: 'photo.jpg',
  mimeType: 'image/jpeg',
  size: 12,
  sha256: 'abc',
  blobRef: 'draft/img-1',
};

describe('session draft', () => {
  it('keys scopes and session ids without collisions', () => {
    expect(sessionDraftKey('a|b', 'c')).not.toBe(sessionDraftKey('a', 'b|c'));
  });

  it('restores failed text and images independently', () => {
    const submitted: SessionDraft = { text: 'hello', images: [image] };
    expect(restoreFailedSubmission(emptySessionDraft(), submitted)).toEqual(submitted);
    expect(
      restoreFailedSubmission({ text: 'newer', images: [] }, submitted),
    ).toEqual({ text: 'newer', images: [image] });
    expect(
      restoreFailedSubmission({ text: '', images: [{ ...image, id: 'new' }] }, submitted),
    ).toEqual({ text: 'hello', images: [{ ...image, id: 'new' }] });
  });

  it('keeps raw whitespace and drops malformed images but not text', () => {
    expect(
      sanitizeSessionDraft({
        text: '  keep me \n',
        images: [{ id: 'broken' }, image],
      }),
    ).toEqual({ text: '  keep me \n', images: [image] });
  });
});

describe('session queue', () => {
  it('sanitizes malformed prompts and attachments but keeps valid text', () => {
    const valid = {
      id: 'q1',
      text: 'follow up',
      attachments: [
        { id: 'a1', name: 'a.jpg', mimeType: 'image/jpeg', size: 1, sha256: 's' },
        { id: 'broken' },
      ],
    };
    expect(
      sanitizeSessionQueue([
        { id: 'empty', text: '   ', attachments: [] },
        { id: '', text: 'no id', attachments: [] },
        { id: 'q2', text: 'text only', attachments: 'bad' },
        valid,
      ]),
    ).toEqual([
      { id: 'q2', text: 'text only', attachments: [] },
      {
        id: 'q1',
        text: 'follow up',
        attachments: [
          { id: 'a1', name: 'a.jpg', mimeType: 'image/jpeg', size: 1, sha256: 's' },
        ],
      },
    ]);
  });

  it('appends in order and removes by id', () => {
    const first = { id: 'q1', text: 'one', attachments: [] };
    const second = { id: 'q2', text: 'two', attachments: [] };
    const queue = appendQueuedPrompt(appendQueuedPrompt([], first), second);
    expect(queue.map((item) => item.id)).toEqual(['q1', 'q2']);
    expect(removeQueuedPrompt(queue, 'q1').map((item) => item.id)).toEqual(['q2']);
  });
});
