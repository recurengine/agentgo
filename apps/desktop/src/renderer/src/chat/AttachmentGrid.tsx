import { useEffect, useRef, useState } from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import { MAX_IMAGE_PREVIEW_BYTES, normalizeImageMime } from '@agentgo/core/attachments';
import { formatFileSize } from '@agentgo/core/files';
import type { TranscriptAttachment } from '@agentgo/core/transcript';
import { Icon } from '../shell/icons.js';

function canPreview(file: TranscriptAttachment): boolean {
  return file.size <= MAX_IMAGE_PREVIEW_BYTES && normalizeImageMime(file.mimeType) !== undefined;
}

export interface AttachmentGridLabels {
  viewImage: string;
  close: string;
  loadFailed: string;
}

export function AttachmentGrid({
  attachments,
  sessionId,
  client,
  previewUrls,
  labels,
}: {
  attachments: readonly TranscriptAttachment[];
  sessionId: string;
  client: DaemonClient | null;
  previewUrls: Record<string, string>;
  labels: AttachmentGridLabels;
}): React.ReactElement | null {
  const [urls, setUrls] = useState<Record<string, string>>(previewUrls);
  const [viewer, setViewer] = useState<{ url: string; name: string } | null>(null);
  const createdRef = useRef<string[]>([]);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const url of createdRef.current) URL.revokeObjectURL(url);
      createdRef.current = [];
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const next = { ...previewUrls };
    void (async () => {
      if (client === null || sessionId.length === 0) {
        if (!cancelled) setUrls(next);
        return;
      }
      for (const attachment of attachments) {
        if (!canPreview(attachment)) continue;
        if (next[attachment.id] !== undefined) continue;
        try {
          const parts: Uint8Array[] = [];
          for await (const reply of client.readAttachment({
            sessionId,
            attachmentId: attachment.id,
            offset: 0n,
          })) {
            if (cancelled) return;
            parts.push(reply.data);
          }
          if (!mountedRef.current) return;
          const url = URL.createObjectURL(
            new Blob(parts as BlobPart[], { type: attachment.mimeType }),
          );
          createdRef.current.push(url);
          next[attachment.id] = url;
        } catch {
          // Keep the placeholder tile; a missing preview must not break chat.
        }
      }
      if (!cancelled) setUrls(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [attachments, client, previewUrls, sessionId]);

  if (attachments.length === 0) return null;
  const imageCount = attachments.filter(canPreview).length;
  return (
    <>
      <div
        className={imageCount === 1 ? 'attachment-grid is-single' : 'attachment-grid'}
        data-testid="attachment-grid"
      >
        {attachments.map((attachment) => {
          if (!canPreview(attachment)) {
            return (
              <div
                key={attachment.id}
                className="attachment-document"
                title={attachment.name}
                data-testid={`attachment-${attachment.id}`}
              >
                <Icon name="file" />
                <span>{attachment.name}</span>
                <small>{formatFileSize(attachment.size)}</small>
              </div>
            );
          }
          const url = urls[attachment.id];
          if (url === undefined) {
            return (
              <div
                key={attachment.id}
                className="attachment-tile is-placeholder"
                data-testid={`attachment-${attachment.id}`}
                title={labels.loadFailed}
              >
                {attachment.name}
              </div>
            );
          }
          return (
            <button
              key={attachment.id}
              type="button"
              className="attachment-tile"
              data-testid={`attachment-${attachment.id}`}
              aria-label={`${labels.viewImage}: ${attachment.name}`}
              onClick={() => setViewer({ url, name: attachment.name })}
            >
              <img src={url} alt={attachment.name} />
            </button>
          );
        })}
      </div>
      {viewer !== null && (
        <div
          className="image-viewer"
          role="dialog"
          aria-label={labels.viewImage}
          data-testid="attachment-viewer"
          onClick={() => setViewer(null)}
        >
          <img src={viewer.url} alt={viewer.name} />
          <button
            type="button"
            className="image-viewer-close"
            aria-label={labels.close}
            onClick={() => setViewer(null)}
          >
            ×
          </button>
        </div>
      )}
    </>
  );
}
