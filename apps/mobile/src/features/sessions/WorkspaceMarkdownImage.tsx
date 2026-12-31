import { useEffect, useMemo, useState } from 'react';
import { Image, Text, useWindowDimensions } from 'react-native';
import { resolveWorkspaceImageSource } from '@agentgo/core/files';
import type { MarkdownImage } from '@agentgo/markdown';
import { useTheme } from '../../ui/theme.js';

export interface WorkspaceMarkdownImageProps {
  markdownPath: string;
  image: MarkdownImage;
  loadImage(path: string): Promise<string | null>;
}

export function WorkspaceMarkdownImage({
  markdownPath,
  image,
  loadImage,
}: WorkspaceMarkdownImageProps): React.ReactElement {
  const { styles } = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  const resolved = useMemo(
    () => resolveWorkspaceImageSource(markdownPath, image.src),
    [markdownPath, image.src],
  );
  const resolvedPath = resolved?.path ?? null;
  const [uri, setUri] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [ratio, setRatio] = useState<number | null>(null);
  const width = Math.min(Math.max(windowWidth - 48, 120), 560);

  useEffect(() => {
    let cancelled = false;
    setUri(null);
    setFailed(false);
    setRatio(null);
    if (resolvedPath === null) return undefined;
    void loadImage(resolvedPath).then((loaded) => {
      if (cancelled) return;
      if (loaded === null) setFailed(true);
      else setUri(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [loadImage, resolvedPath]);

  if (resolvedPath === null || failed || uri === null) {
    return <Text style={styles.mdImage}>[{image.alt}]</Text>;
  }

  return (
    <Image
      testID={`file-markdown-image-${resolvedPath}`}
      source={{ uri }}
      style={[
        styles.mdImageBlock,
        { width, height: ratio === null ? 180 : Math.min(width / ratio, width * 2) },
      ]}
      resizeMode="contain"
      accessibilityLabel={image.alt}
      onLoad={(event) => {
        const source = event.nativeEvent.source;
        if (source.width > 0 && source.height > 0) {
          setRatio(source.width / source.height);
        }
      }}
      onError={() => setFailed(true)}
    />
  );
}
