import { useEffect, useRef, useState } from 'react';
import { Image, Modal, Pressable, Text, View } from 'react-native';
import type { TranscriptAttachment } from '@agentgo/core/transcript';
import { useTheme } from '../../ui/theme.js';
import { NavIcon } from '../../ui/icons.js';
import { canPreviewImage, type MobilePendingImage } from './image-attachments.js';

export interface AttachmentViewLabels {
  retry: string;
  remove: string;
  viewImage: string;
  close: string;
  loadFailed: string;
}

function DocumentLabel({ name, compact }: { name: string; compact?: boolean }) {
  const { colors } = useTheme();
  return (
    <View style={{ gap: 4, maxWidth: 200, padding: 8, borderRadius: 10,
      backgroundColor: colors.surface2, alignItems: compact ? 'center' : 'flex-start' }}>
      <NavIcon name="file-text" size={18} color={colors.text2} />
      <Text numberOfLines={1} ellipsizeMode="middle" style={{ color: colors.text, fontSize: compact ? 11 : 14 }}>
        {name}
      </Text>
    </View>
  );
}

export function PendingImages({
  images,
  labels,
  onRemove,
  onRetry,
}: {
  images: readonly MobilePendingImage[];
  labels: Pick<AttachmentViewLabels, 'retry' | 'remove'>;
  onRemove(localId: string): void;
  onRetry(localId: string): void;
}): React.ReactElement | null {
  const { styles } = useTheme();
  if (images.length === 0) return null;
  return (
    <View style={styles.pendingImagesRow} testID="pending-images">
      {images.map((image) => (
        <View
          key={image.localId}
          style={[
            styles.pendingImage,
            image.status === 'error' ? styles.pendingImageError : null,
          ]}
          testID={`pending-image-${image.localId}`}
        >
          {canPreviewImage(image)
            ? <Image source={{ uri: image.uri }} style={styles.pendingImageImage} />
            : <DocumentLabel name={image.name} compact />}
          {image.status === 'uploading' && (
            <View style={styles.pendingImageOverlay}>
              <Text style={styles.pendingImageOverlayText}>{image.progress}%</Text>
            </View>
          )}
          {image.status === 'error' && (
            <Pressable
              style={styles.pendingImageRetry}
              testID={`pending-image-retry-${image.localId}`}
              onPress={() => onRetry(image.localId)}
            >
              <Text style={styles.pendingImageRetryText}>{labels.retry}</Text>
            </Pressable>
          )}
          <Pressable
            style={styles.pendingImageRemove}
            testID={`pending-image-remove-${image.localId}`}
            accessibilityRole="button"
            accessibilityLabel={labels.remove}
            onPress={() => onRemove(image.localId)}
          >
            <Text style={styles.pendingImageRemoveText}>×</Text>
          </Pressable>
        </View>
      ))}
    </View>
  );
}

export function AttachmentGrid({
  attachments,
  previewUrls,
  loadAttachment,
  labels,
}: {
  attachments: readonly TranscriptAttachment[];
  previewUrls: Record<string, string>;
  loadAttachment(attachmentId: string, mimeType: string): Promise<string | undefined>;
  labels: Pick<AttachmentViewLabels, 'viewImage' | 'close' | 'loadFailed'>;
}): React.ReactElement | null {
  const { styles } = useTheme();
  const [urls, setUrls] = useState<Record<string, string>>(previewUrls);
  const [viewer, setViewer] = useState<{ uri: string; name: string } | null>(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const next = { ...previewUrls };
      for (const attachment of attachments) {
        if (!canPreviewImage(attachment) || next[attachment.id] !== undefined) continue;
        try {
          const uri = await loadAttachment(attachment.id, attachment.mimeType);
          if (uri !== undefined) next[attachment.id] = uri;
        } catch {
          // Keep the placeholder tile; a missing preview must not break chat.
        }
      }
      if (!cancelled && aliveRef.current) setUrls(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [attachments, loadAttachment, previewUrls]);

  if (attachments.length === 0) return null;
  const single = attachments.length === 1;
  return (
    <>
      <View
        style={[
          styles.attachmentGrid,
          single ? styles.attachmentGridSingle : null,
        ]}
      >
        {attachments.map((attachment) => {
          if (!canPreviewImage(attachment)) {
            return <DocumentLabel key={attachment.id} name={attachment.name} />;
          }
          const uri = urls[attachment.id];
          if (uri === undefined) {
            return (
              <View key={attachment.id} style={styles.attachmentPlaceholder}>
                <Text style={styles.attachmentPlaceholderText}>
                  {labels.loadFailed}: {attachment.name}
                </Text>
              </View>
            );
          }
          return (
            <Pressable
              key={attachment.id}
              testID={`attachment-${attachment.id}`}
              accessibilityRole="button"
              accessibilityLabel={`${labels.viewImage}: ${attachment.name}`}
              style={[
                styles.attachmentTile,
                single ? styles.attachmentTileSingle : null,
              ]}
              onPress={() => setViewer({ uri, name: attachment.name })}
            >
              <Image
                source={{ uri }}
                style={styles.attachmentTileImage}
                resizeMode="cover"
              />
            </Pressable>
          );
        })}
      </View>
      <Modal
        visible={viewer !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setViewer(null)}
      >
        <Pressable
          style={styles.imageViewerBackdrop}
          testID="attachment-viewer"
          onPress={() => setViewer(null)}
        >
          {viewer !== null && (
            <Image
              source={{ uri: viewer.uri }}
              style={styles.imageViewerImage}
              resizeMode="contain"
              accessibilityLabel={viewer.name}
            />
          )}
          <View style={styles.imageViewerClose}>
            <Text style={styles.imageViewerCloseText}>×</Text>
          </View>
        </Pressable>
      </Modal>
    </>
  );
}
