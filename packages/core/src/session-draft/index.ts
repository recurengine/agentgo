/** Device-local composer draft for one session. */
export interface SessionDraftImage {
  /** Stable client id while the image belongs to the draft. */
  id: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  /** Platform reference to the app-owned copy of the image bytes. */
  blobRef: string;
}

export interface SessionDraft {
  /** Raw text exactly as typed; whitespace is significant. */
  text: string;
  images: SessionDraftImage[];
}

/** Text and images captured when a turn is submitted. */
export interface SessionDraftSubmission {
  token: string;
  draft: SessionDraft;
}

export function emptySessionDraft(): SessionDraft {
  return { text: '', images: [] };
}

/** Namespace drafts by the account/connection that can access the session. */
export function sessionDraftKey(scope: string, sessionId: string): string {
  return `${encodeURIComponent(scope)}|${encodeURIComponent(sessionId)}`;
}

export function hasSessionDraftContent(draft: SessionDraft): boolean {
  return draft.text.length > 0 || draft.images.length > 0;
}

export function cloneSessionDraft(draft: SessionDraft): SessionDraft {
  return { text: draft.text, images: draft.images.map((image) => ({ ...image })) };
}

/**
 * Restore a failed submission without replacing content the user entered
 * while the request was in flight. Text and images are restored separately.
 */
export function restoreFailedSubmission(
  current: SessionDraft,
  submitted: SessionDraft,
): SessionDraft {
  return {
    text:
      current.text.length === 0 && submitted.text.length > 0
        ? submitted.text
        : current.text,
    images:
      current.images.length === 0 && submitted.images.length > 0
        ? submitted.images.map((image) => ({ ...image }))
        : current.images,
  };
}

/** Validate a persisted draft; malformed images are dropped, text survives. */
export function sanitizeSessionDraft(value: unknown): SessionDraft {
  if (value === null || typeof value !== 'object') return emptySessionDraft();
  const record = value as Record<string, unknown>;
  const text = typeof record.text === 'string' ? record.text : '';
  const images: SessionDraftImage[] = [];
  if (Array.isArray(record.images)) {
    for (const item of record.images) {
      if (item === null || typeof item !== 'object') continue;
      const image = item as Record<string, unknown>;
      if (
        typeof image.id !== 'string' ||
        typeof image.name !== 'string' ||
        typeof image.mimeType !== 'string' ||
        typeof image.size !== 'number' ||
        typeof image.sha256 !== 'string' ||
        typeof image.blobRef !== 'string' ||
        image.id.length === 0 ||
        image.blobRef.length === 0
      ) {
        continue;
      }
      images.push({
        id: image.id,
        name: image.name,
        mimeType: image.mimeType,
        size: image.size,
        sha256: image.sha256,
        blobRef: image.blobRef,
      });
    }
  }
  return { text, images };
}

export * from './queue.js';
