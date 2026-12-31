import { useEffect, useState, type ReactElement } from 'react';
import { useMessages } from '../lib/i18n.js';

export interface BinaryMediaPreviewProps {
  scope: 'file' | 'change';
  path: string;
  kind: 'image' | 'video';
  cacheKey: string;
  loadMedia(path: string): Promise<string | null>;
  /** Streamed URL for videos; null falls back to the cached RPC loader. */
  videoUrl?: string | null;
}

function imageTestId(scope: 'file' | 'change', path: string): string {
  return scope === 'file' ? 'file-preview-image' : `change-preview-image-${path}`;
}

function videoTestId(scope: 'file' | 'change', path: string): string {
  return scope === 'file' ? 'file-preview-video' : `change-preview-video-${path}`;
}

function retryTestId(scope: 'file' | 'change', path: string): string {
  return scope === 'file'
    ? 'file-preview-media-retry'
    : `change-preview-media-retry-${path}`;
}

function loadingTestId(scope: 'file' | 'change', path: string): string {
  return scope === 'file'
    ? 'file-preview-media-loading'
    : `change-preview-media-loading-${path}`;
}

function errorTestId(scope: 'file' | 'change', path: string): string {
  return scope === 'file'
    ? 'file-preview-media-error'
    : `change-preview-media-error-${path}`;
}

/**
 * Renders a workspace image or video binary through the existing cached media
 * loader. Fetch failures are retryable; no text content is fabricated.
 */
export function BinaryMediaPreview({
  scope,
  path,
  kind,
  cacheKey,
  loadMedia,
  videoUrl = null,
}: BinaryMediaPreviewProps): ReactElement {
  const m = useMessages();
  const copy = m.desktop.sessions;
  const streamed = kind === 'video' && videoUrl !== null && videoUrl.length > 0;
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (streamed) return undefined;
    let cancelled = false;
    setUrl(null);
    setFailed(false);
    void loadMedia(path).then((next) => {
      if (cancelled) return;
      if (next === null || next.length === 0) setFailed(true);
      else setUrl(next);
    });
    return () => {
      cancelled = true;
    };
  }, [path, cacheKey, loadMedia, attempt, streamed]);

  if (failed) {
    return (
      <div className="file-preview-state">
        <p role="alert" className="file-preview-error" data-testid={errorTestId(scope, path)}>
          {kind === 'video'
            ? copy.videoFailed
            : copy.imageFailed}
        </p>
        <button
          type="button"
          className="file-preview-retry"
          data-testid={retryTestId(scope, path)}
          onClick={() => setAttempt((value) => value + 1)}
        >
          {m.common.retry}
        </button>
      </div>
    );
  }

  const videoSource = streamed ? videoUrl : url;
  if (videoSource === null) {
    return (
      <div className="file-preview-state" data-testid={loadingTestId(scope, path)}>
        {kind === 'video' ? copy.loadingVideo : copy.loadingImage}
      </div>
    );
  }

  if (kind === 'video') {
    return (
      <div className="file-preview-video-wrap">
        <video
          key={streamed ? `${videoSource}:${attempt}` : undefined}
          className="file-preview-video"
          data-testid={videoTestId(scope, path)}
          src={videoSource}
          controls
          playsInline
          onError={() => setFailed(true)}
        />
      </div>
    );
  }

  return (
    <div className="file-preview-image-wrap">
      <img
        className="file-preview-image"
        data-testid={imageTestId(scope, path)}
        src={videoSource}
        alt={path}
      />
    </div>
  );
}
