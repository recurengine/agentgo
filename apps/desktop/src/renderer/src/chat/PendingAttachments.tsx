import type { PendingImage } from '../lib/image-attachments.js';

export interface PendingAttachmentLabels {
  retry: string;
  remove: string;
}

export function PendingAttachments({
  images,
  labels,
  onRemove,
  onRetry,
}: {
  images: readonly PendingImage[];
  labels: PendingAttachmentLabels;
  onRemove(localId: string): void;
  onRetry(localId: string): void;
}): React.ReactElement | null {
  if (images.length === 0) return null;
  return (
    <div className="pending-attachments" data-testid="pending-attachments">
      {images.map((image) => (
        <div
          key={image.localId}
          className={`pending-image is-${image.status}`}
          data-testid={`pending-image-${image.localId}`}
        >
          <img src={image.previewUrl} alt={image.name} />
          {image.status === 'uploading' && (
            <div
              className="pending-image-progress"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={image.progress}
            >
              {image.progress}%
            </div>
          )}
          {image.status === 'error' && (
            <button
              type="button"
              className="pending-image-retry"
              data-testid={`pending-image-retry-${image.localId}`}
              onClick={() => onRetry(image.localId)}
            >
              {labels.retry}
            </button>
          )}
          <button
            type="button"
            className="pending-image-remove"
            data-testid={`pending-image-remove-${image.localId}`}
            aria-label={labels.remove}
            title={labels.remove}
            onClick={() => onRemove(image.localId)}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
