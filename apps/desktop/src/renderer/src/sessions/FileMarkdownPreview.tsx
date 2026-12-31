import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { resolveWorkspaceImageSource } from '@agentgo/core/files';
import type { MarkdownImage } from '@agentgo/markdown';
import { MarkdownView } from '../chat/Markdown.js';

export interface MarkdownFilePreviewProps {
  path: string;
  content: string;
  loadImage(path: string): Promise<string | null>;
}

function MarkdownPreviewImage({
  markdownPath,
  image,
  loadImage,
}: {
  markdownPath: string;
  image: MarkdownImage;
  loadImage(path: string): Promise<string | null>;
}): ReactElement {
  const resolved = useMemo(
    () => resolveWorkspaceImageSource(markdownPath, image.src),
    [markdownPath, image.src],
  );
  const resolvedPath = resolved?.path ?? null;
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setUrl(null);
    setFailed(false);
    if (resolvedPath === null) return undefined;
    void loadImage(resolvedPath).then((loaded) => {
      if (cancelled) return;
      if (loaded === null) setFailed(true);
      else setUrl(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [loadImage, resolvedPath]);

  if (resolvedPath === null || failed || url === null) {
    return (
      <span className="md-image" title={image.src}>
        [{image.alt}]
      </span>
    );
  }
  return (
    <img
      className="md-image-workspace"
      src={url}
      alt={image.alt}
      loading="lazy"
      data-testid={`file-markdown-image-${resolvedPath}`}
      onError={() => setFailed(true)}
    />
  );
}

export function MarkdownFilePreview({
  path,
  content,
  loadImage,
}: MarkdownFilePreviewProps): ReactElement {
  return (
    <div className="file-preview-markdown" data-testid="file-preview-markdown">
      <MarkdownView
        text={content}
        testId="file-preview-markdown-body"
        renderImage={(image) => (
          <MarkdownPreviewImage
            markdownPath={path}
            image={image}
            loadImage={loadImage}
          />
        )}
      />
    </div>
  );
}
