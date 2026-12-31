import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { resolveChatImageSource } from '@agentgo/core/files';
import type { MarkdownImage } from '@agentgo/markdown';

export interface ChatMarkdownImageProps {
  image: MarkdownImage;
  projectPath: string | undefined;
  loadImage(path: string): Promise<string | null>;
  onOpenPath(path: string): void;
  previewLabel: string;
}

/**
 * Assistant-message image: resolve the source inside the session workspace,
 * load it through the files view, and fall back to the alt text when the path
 * is unsafe or the contents cannot be read.
 */
export function ChatMarkdownImage({
  image,
  projectPath,
  loadImage,
  onOpenPath,
  previewLabel,
}: ChatMarkdownImageProps): ReactElement {
  const resolved = useMemo(
    () => resolveChatImageSource(projectPath, image.src),
    [projectPath, image.src],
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

  if (resolvedPath === null) {
    return (
      <span className="md-image" title={image.src}>
        [{image.alt}]
      </span>
    );
  }
  if (failed) {
    return (
      <button
        type="button"
        className="md-image md-image-failed"
        title={`${previewLabel} ${resolvedPath}`}
        onClick={() => onOpenPath(resolvedPath)}
      >
        [{image.alt}]
      </button>
    );
  }
  if (url === null) {
    return <span className="md-image">[{image.alt}]</span>;
  }
  return (
    <button
      type="button"
      className="md-image-button"
      title={`${previewLabel} ${resolvedPath}`}
      onClick={() => onOpenPath(resolvedPath)}
    >
      <img
        className="md-image-workspace"
        src={url}
        alt={image.alt}
        loading="lazy"
        data-testid={`chat-markdown-image-${resolvedPath}`}
        onError={() => setFailed(true)}
      />
    </button>
  );
}
