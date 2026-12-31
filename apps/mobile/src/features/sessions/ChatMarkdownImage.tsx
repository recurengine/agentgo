import { useEffect, useMemo, useState } from 'react';
import { Image, Pressable, Text, useWindowDimensions } from 'react-native';
import { resolveChatImageSource } from '@agentgo/core/files';
import type { MarkdownImage } from '@agentgo/markdown';
import { useTheme } from '../../ui/theme.js';
import type { ChatImageSource } from './use-workspace-lists.js';

export interface ChatMarkdownImageProps {
  image: MarkdownImage;
  projectPath: string | undefined;
  loadImage(path: string): Promise<ChatImageSource | null>;
  onOpenImage(view: { uri: string; alt: string }): void;
  onOpenPath(path: string): void;
}

/**
 * Chat image: resolve the source inside the session workspace, load it
 * through the relay-backed preview cache, and tap opens the original.
 */
export function ChatMarkdownImage({
  image,
  projectPath,
  loadImage,
  onOpenImage,
  onOpenPath,
}: ChatMarkdownImageProps): React.ReactElement {
  const { styles } = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  const resolved = useMemo(
    () => resolveChatImageSource(projectPath, image.src),
    [projectPath, image.src],
  );
  const resolvedPath = resolved?.path ?? null;
  const [source, setSource] = useState<ChatImageSource | null>(null);
  const [failed, setFailed] = useState(false);
  const [ratio, setRatio] = useState<number | null>(null);
  const width = Math.min(Math.max(windowWidth - 48, 120), 560);

  useEffect(() => {
    let cancelled = false;
    setSource(null);
    setFailed(false);
    setRatio(null);
    if (resolvedPath === null) return undefined;
    void loadImage(resolvedPath).then((loaded) => {
      if (cancelled) return;
      if (loaded === null) setFailed(true);
      else setSource(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [loadImage, resolvedPath]);

  if (resolvedPath === null) {
    return <Text style={styles.mdImage}>[{image.alt}]</Text>;
  }
  if (failed) {
    return (
      <Pressable
        testID={`chat-markdown-image-fallback-${resolvedPath}`}
        accessibilityRole="button"
        accessibilityLabel={image.alt}
        onPress={() => onOpenPath(resolvedPath)}
      >
        <Text style={styles.mdImage}>[{image.alt}]</Text>
      </Pressable>
    );
  }
  if (source === null) {
    return <Text style={styles.mdImage}>[{image.alt}]</Text>;
  }
  return (
    <Pressable
      testID={`chat-markdown-image-${resolvedPath}`}
      accessibilityRole="imagebutton"
      accessibilityLabel={image.alt}
      onPress={() => onOpenImage({ uri: source.originalUri, alt: image.alt })}
    >
      <Image
        testID={`chat-markdown-image-picture-${resolvedPath}`}
        source={{ uri: source.uri }}
        style={[
          styles.mdImageBlock,
          { width, height: ratio === null ? 180 : Math.min(width / ratio, width * 2) },
        ]}
        resizeMode="contain"
        accessibilityLabel={image.alt}
        onLoad={(event) => {
          const loaded = event.nativeEvent.source;
          if (loaded.width > 0 && loaded.height > 0) {
            setRatio(loaded.width / loaded.height);
          }
        }}
        onError={() => {
          if (source.uri !== source.originalUri) {
            setSource({ uri: source.originalUri, originalUri: source.originalUri });
          } else {
            setFailed(true);
          }
        }}
      />
    </Pressable>
  );
}
