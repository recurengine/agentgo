import { useCallback, useEffect, useState } from 'react';
import {
  AppState,
  BackHandler,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useVideoPlayer, VideoView } from 'expo-video';
import type { MobileChange, MobileFile } from '@agentgo/core/mobile';
import { isMarkdownPath } from '@agentgo/core/files';
import { diffContent } from '@agentgo/core/transcript';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from '../../ui/i18n.js';
import type { Messages } from '@agentgo/i18n';
import { NavIcon, type IconName } from '../../ui/icons.js';
import { AppBar } from '../../ui/AppBar.js';
import { BACK_ACTION_PRIORITY, useRegisterBackAction } from '../../ui/back-actions.js';
import { ErrorNotice } from '../../ui/error-notice.js';
import { Toast } from '../../ui/toast.js';
import { formatFileSize } from '@agentgo/core/files';
import { useTheme } from '../../ui/theme.js';
import {
  isInAppImageName,
  isInAppVideoName,
  type PreviewCacheEntry,
} from '../../platform/preview-cache.js';
import { MarkdownView } from './Markdown.js';
import { WorkspaceMarkdownImage } from './WorkspaceMarkdownImage.js';
import { transferLabel, type TransferPhase } from './transfer-progress.js';
import { ZoomableImage } from './ZoomableImage.js';
import type { WorkspaceContentState, WorkspaceDiffState } from './use-workspace-lists.js';

export type WorkspacePreview =
  | { kind: 'change'; path: string }
  | { kind: 'file'; path: string };

export interface WorkspacePreviewScreenProps {
  change: MobileChange | null;
  file: MobileFile | null;
  filePath: string | null;
  onSendToSession: (() => void) | undefined;
  diffState: WorkspaceDiffState | undefined;
  contentState: WorkspaceContentState | undefined;
  onClose(): void;
  onRetryDiff(path: string): void;
  onRetryContent(path: string): void;
  onRetryDiffTransfer(path: string): void;
  onRetryFileTransfer(path: string): void;
  onOpenExternally(path: string): void;
  onShareFile(path: string): Promise<boolean>;
  onOpenDiffExternally(path: string): void;
  onOpenDirectory(path: string): void;
  onOpenLocalServiceUrl?: ((url: string) => void) | undefined;
  loadMarkdownImage(path: string): Promise<string | null>;
}

type MediaKind = 'image' | 'video';
type PreviewScopeName = 'file' | 'change';
type FilePreviewMode = 'preview' | 'source';

interface TransferState {
  cached: boolean;
  cacheEntry?: PreviewCacheEntry;
  transfer: boolean;
  transferLoading: boolean;
  transferError: string | null;
  progress?: number | undefined;
  total?: number | undefined;
  transferPhase?: TransferPhase | undefined;
  uploaded?: boolean | undefined;
  size?: number | undefined;
  transferMaxBytes?: number | undefined;
}

const CODE_FONT = Platform.select({
  ios: 'Menlo',
  android: 'monospace',
  default: undefined,
});

function mediaKindForName(path: string): MediaKind | null {
  if (isInAppImageName(path)) return 'image';
  if (isInAppVideoName(path)) return 'video';
  return null;
}

function mediaLabel(kind: MediaKind, m: Messages): string {
  return kind === 'image' ? m.mobile.preview.image : m.mobile.preview.video;
}

function binaryIconName(path: string): IconName {
  const extension = path.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
  if (['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi'].includes(extension)) return 'film';
  if (['mp3', 'm4a', 'wav', 'ogg', 'flac'].includes(extension)) return 'music';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'heic'].includes(extension)) return 'image';
  if (extension === 'pdf') return 'file-text';
  if (['zip', 'tar', 'gz', '7z', 'rar'].includes(extension)) return 'archive';
  return 'file';
}

function previewTestId(scope: PreviewScopeName, kind: MediaKind, path: string): string {
  return `${scope}-${kind}-preview-${path}`;
}

function loadingTestId(scope: PreviewScopeName, kind: MediaKind, path: string): string {
  return `${scope}-${kind}-loading-${path}`;
}

function mediaErrorTestId(scope: PreviewScopeName, path: string): string {
  return `${scope}-media-error-${path}`;
}

function binaryTestId(scope: PreviewScopeName, path: string): string {
  return scope === 'file' ? `file-content-binary-${path}` : `change-diff-binary-${path}`;
}

function mediaBodyTestId(scope: PreviewScopeName, path: string): string {
  return scope === 'file' ? `file-media-preview-${path}` : `change-media-preview-${path}`;
}

function externalTestId(scope: PreviewScopeName, path: string): string {
  return scope === 'file' ? `file-open-external-${path}` : `change-open-external-${path}`;
}

function progressTestId(scope: PreviewScopeName, path: string): string {
  return scope === 'file' ? `file-transfer-${path}` : `change-diff-transfer-${path}`;
}

function transferErrorTestId(scope: PreviewScopeName, path: string): string {
  return scope === 'file'
    ? `file-transfer-error-${path}`
    : `change-diff-transfer-error-${path}`;
}

function retryTestId(scope: PreviewScopeName, path: string): string {
  return scope === 'file'
    ? `file-transfer-retry-${path}`
    : `change-diff-transfer-retry-${path}`;
}

function PreviewVideo({
  entry,
  path,
  scope,
  onError,
}: {
  entry: PreviewCacheEntry;
  path: string;
  scope: PreviewScopeName;
  onError(): void;
}): React.ReactElement {
  const { styles } = useTheme();
  const player = useVideoPlayer(entry.fileUri, (instance) => {
    instance.loop = false;
  });

  useEffect(() => {
    const subscription = player.addListener('statusChange', ({ status }) => {
      if (status === 'error') onError();
    });
    return () => subscription.remove();
  }, [onError, player]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') player.pause();
    });
    return () => subscription.remove();
  }, [player]);

  return (
    <VideoView
      testID={previewTestId(scope, 'video', path)}
      player={player}
      style={styles.previewVideo}
      contentFit="contain"
      nativeControls
      fullscreenOptions={{ enable: true }}
    />
  );
}

function MediaPreview({
  entry,
  path,
  kind,
  scope,
}: {
  entry: PreviewCacheEntry;
  path: string;
  kind: MediaKind;
  scope: PreviewScopeName;
}): React.ReactElement {
  const { styles, colors } = useTheme();
  const copy = useMessages().mobile.preview;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [entry.fileUri]);

  const handleError = useCallback(() => setFailed(true), []);

  return (
    <View
      testID={mediaBodyTestId(scope, path)}
      style={[
        styles.previewMediaStage,
        failed ? styles.previewMediaStageFallback : null,
      ]}
    >
      {failed ? (
        <View style={styles.previewMediaError}>
          <NavIcon name={kind === 'video' ? 'video-off' : 'image'} size={24} color={colors.danger} />
          <Text testID={mediaErrorTestId(scope, path)} style={styles.previewMediaErrorTitle}>
            {kind === 'video' ? copy.videoFailed : copy.imageFailed}
          </Text>
          <Text style={styles.previewMediaErrorHint}>
            {copy.trySystem}
          </Text>
        </View>
      ) : kind === 'image' ? (
        <ZoomableImage
          uri={entry.fileUri}
          path={path}
          testID={previewTestId(scope, kind, path)}
          onError={handleError}
        />
      ) : (
        <PreviewVideo
          key={entry.fileUri}
          entry={entry}
          path={path}
          scope={scope}
          onError={handleError}
        />
      )}
    </View>
  );
}

export function WorkspacePreviewScreen({
  change,
  file,
  filePath,
  onSendToSession,
  diffState,
  contentState,
  onClose,
  onRetryDiff,
  onRetryContent,
  onRetryDiffTransfer,
  onRetryFileTransfer,
  onOpenExternally,
  onShareFile,
  onOpenDiffExternally,
  onOpenDirectory,
  onOpenLocalServiceUrl,
  loadMarkdownImage,
}: WorkspacePreviewScreenProps): React.ReactElement {
  const { styles, colors } = useTheme();
  const m = useMessages();
  const copy = m.mobile.preview;
  const path = change?.path ?? file?.path ?? '';
  const [sharing, setSharing] = useState(false);
  const [shareErrorPath, setShareErrorPath] = useState<string | null>(null);
  const [barHeight, setBarHeight] = useState(56);
  const [actionsPath, setActionsPath] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const showActions = change === null && file !== null && contentState?.status === 'ready';
  const actionsOpen = showActions && actionsPath === path;
  const closeActions = (): void => setActionsPath(null);
  useRegisterBackAction(closeActions, {
    enabled: actionsOpen,
    priority: BACK_ACTION_PRIORITY.preview + 1,
  });

  // The parent preview also listens for Android back. Close its menu first.
  useEffect(() => {
    if (!actionsOpen) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setActionsPath(null);
      return true;
    });
    return () => subscription.remove();
  }, [actionsOpen]);

  useEffect(() => {
    if (copyStatus === null) return;
    const timer = setTimeout(() => setCopyStatus(null), 3000);
    return () => clearTimeout(timer);
  }, [copyStatus]);

  const copyPath = async (): Promise<void> => {
    if (!filePath) return;
    try {
      const copied = await Clipboard.setStringAsync(filePath);
      setCopyStatus(copied ? copy.pathCopied : copy.copyPathFailed);
    } catch {
      setCopyStatus(copy.copyPathFailed);
    }
  };

  const shareBusy = sharing || contentState?.transferLoading || contentState?.cachePending;
  const share = async (): Promise<void> => {
    if (shareBusy || !showActions) return;
    setSharing(true);
    setShareErrorPath(null);
    try {
      if (!(await onShareFile(path))) setShareErrorPath(path);
    } catch {
      setShareErrorPath(path);
    } finally {
      setSharing(false);
    }
  };
  const [fileModeState, setFileModeState] = useState<{
    path: string;
    mode: FilePreviewMode;
  }>({ path: '', mode: 'preview' });
  const markdownFile = file !== null && isMarkdownPath(file.path);
  const markdownReady =
    markdownFile &&
    contentState !== undefined &&
    contentState.status === 'ready' &&
    !contentState.binary &&
    contentState.content.length > 0;
  const fileMode =
    markdownReady && fileModeState.path === path ? fileModeState.mode : 'preview';
  const setFileMode = (mode: FilePreviewMode): void => {
    if (file === null) return;
    setFileModeState({ path: file.path, mode });
  };
  const closePreview = (): void => {
    setFileModeState({ path: '', mode: 'preview' });
    onClose();
  };

  const cached =
    change !== null
      ? diffState?.status === 'ready' &&
        diffState.cached &&
        !(diffState.binary && change.status === 'D')
      : file !== null
        ? contentState?.status === 'ready' && contentState.cached
        : false;

  const changeMedia = change !== null ? mediaKindForName(change.path) : null;
  const fileMedia = file !== null ? mediaKindForName(file.path) : null;
  const externalOpen: (() => void) | null =
    change !== null
      ? diffState?.status === 'ready' &&
        diffState.binary &&
        change.status !== 'D' &&
        (changeMedia === null ||
          (diffState.cached && diffState.cacheEntry !== undefined))
        ? () => onOpenDiffExternally(change.path)
        : null
      : file !== null &&
          contentState?.status === 'ready' &&
          (contentState.binary
            ? fileMedia === null ||
              (contentState.cached && contentState.cacheEntry !== undefined)
            : contentState.cached ||
              (contentState.truncated && contentState.transfer))
        ? () => onOpenExternally(file.path)
        : null;
  const cachedBadge = cached ? (
    <View style={styles.previewMetaPill} testID="workspace-preview-cached">
      <Text style={styles.previewMetaPillText}>{copy.cached}</Text>
      <NavIcon name="check" size={10} color={colors.ok} />
    </View>
  ) : null;

  const readyMedia: React.ReactElement | null = (() => {
    if (
      change !== null &&
      diffState?.status === 'ready' &&
      diffState.binary &&
      change.status !== 'D'
    ) {
      const kind = mediaKindForName(change.path);
      if (kind !== null && diffState.cached && diffState.cacheEntry !== undefined) {
        return (
          <MediaPreview
            entry={diffState.cacheEntry}
            path={change.path}
            kind={kind}
            scope="change"
          />
        );
      }
      return null;
    }
    if (file !== null && contentState?.status === 'ready' && contentState.binary) {
      const kind = mediaKindForName(file.path);
      if (kind !== null && contentState.cached && contentState.cacheEntry !== undefined) {
        return (
          <MediaPreview
            entry={contentState.cacheEntry}
            path={file.path}
            kind={kind}
            scope="file"
          />
        );
      }
    }
    return null;
  })();

  const renderMediaLoading = (
    targetPath: string,
    scope: PreviewScopeName,
    kind: MediaKind,
    state: TransferState,
    onRetry: () => void,
  ): React.ReactElement => {
    const failed = state.transferError !== null;
    const unavailable = !state.transfer && !failed;
    const overLimitBytes =
      unavailable &&
      state.transferMaxBytes !== undefined &&
      state.size !== undefined &&
      state.size > state.transferMaxBytes
        ? state.transferMaxBytes
        : undefined;
    const title = failed
      ? fillTemplate(copy.loadFailed, { label: mediaLabel(kind, m) })
      : state.transferLoading
        ? fillTemplate(copy.loading, { label: mediaLabel(kind, m) })
        : unavailable
          ? copy.cannotPreview
          : fillTemplate(copy.notReady, { label: mediaLabel(kind, m) });
    return (
      <View style={styles.previewEmpty}>
        <View style={styles.previewEmptyIcon}>
          <NavIcon name={kind === 'video' ? 'film' : 'image'} size={26} color={colors.accent} />
        </View>
        <Text testID={loadingTestId(scope, kind, targetPath)} style={styles.previewEmptyTitle}>
          {title}
        </Text>
        <Text style={styles.previewEmptyHint}>
          {unavailable
            ? overLimitBytes !== undefined
              ? fillTemplate(copy.tooLarge, { size: formatFileSize(overLimitBytes) })
              : m.mobile.files.fileStorageUnavailable
            : `${mediaLabel(kind, m)}${
                state.size !== undefined && state.size > 0
                  ? ` · ${formatFileSize(state.size)}`
                  : ''
              }`}
        </Text>
        {state.transferLoading && (
          <Text testID={progressTestId(scope, targetPath)} style={styles.muted}>
            {transferLabel(state, m)}
          </Text>
        )}
        {state.transferError !== null && (
          <View style={styles.previewErrorBlock}>
            <ErrorNotice
              error={state.transferError}
              testID={transferErrorTestId(scope, targetPath)}
              variant="compact"
            />
            <Pressable
              testID={retryTestId(scope, targetPath)}
              accessibilityRole="button"
              onPress={onRetry}
            >
              <Text style={styles.previewInlineLink}>{copy.retryDownload}</Text>
            </Pressable>
          </View>
        )}
      </View>
    );
  };

  const renderBinaryPlaceholder = (
    targetPath: string,
    scope: PreviewScopeName,
    state: TransferState,
    size: number | undefined,
    onRetry: () => void,
  ): React.ReactElement => (
    <View style={styles.previewEmpty}>
      <View style={styles.previewEmptyIcon}>
        <NavIcon name={binaryIconName(targetPath)} size={26} color={colors.accent} />
      </View>
      <Text testID={binaryTestId(scope, targetPath)} style={styles.previewEmptyTitle}>
        {copy.cannotPreview}
      </Text>
      <Text style={styles.previewEmptyHint}>
        {copy.binaryFile}
        {size !== undefined && size > 0 ? ` · ${formatFileSize(size)}` : ''}
      </Text>
      {state.transferLoading && (
        <Text testID={progressTestId(scope, targetPath)} style={styles.muted}>
          {transferLabel(state, m)}
        </Text>
      )}
      {state.transferError !== null && (
        <View style={styles.previewErrorBlock}>
          <ErrorNotice
            error={state.transferError}
            testID={transferErrorTestId(scope, targetPath)}
            variant="compact"
          />
          <Pressable
            testID={retryTestId(scope, targetPath)}
            accessibilityRole="button"
            onPress={onRetry}
          >
            <Text style={styles.previewInlineLink}>{copy.retryDownload}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );

  const renderDiff = (target: MobileChange): React.ReactElement => {
    if (diffState === undefined || diffState.status === 'loading') {
      return (
        <Text testID={`change-diff-loading-${target.path}`} style={styles.diffLine}>
          {m.common.loading}
        </Text>
      );
    }
    if (diffState.status === 'error') {
      return (
        <View>
          <ErrorNotice
            error={diffState.error}
            testID={`change-diff-error-${target.path}`}
            variant="compact"
          />
          <Pressable
            testID={`change-diff-retry-${target.path}`}
            accessibilityRole="button"
            onPress={() => onRetryDiff(target.path)}
          >
            <Text style={styles.secondaryText}>{copy.retry}</Text>
          </Pressable>
        </View>
      );
    }
    if (diffState.binary) {
      if (target.status === 'D') {
        return (
          <View style={styles.previewEmpty}>
            <View style={styles.previewEmptyIcon}>
              <NavIcon name="trash-2" size={26} color={colors.muted} />
            </View>
            <Text testID={binaryTestId('change', target.path)} style={styles.previewEmptyTitle}>
              {copy.fileDeleted}
            </Text>
            <Text style={styles.previewEmptyHint}>{copy.deletedBinaryHint}</Text>
          </View>
        );
      }
      const media = mediaKindForName(target.path);
      if (media !== null) {
        return renderMediaLoading(
          target.path,
          'change',
          media,
          diffState,
          () => onRetryDiffTransfer(target.path),
        );
      }
      return renderBinaryPlaceholder(
        target.path,
        'change',
        diffState,
        diffState.size,
        () => onRetryDiffTransfer(target.path),
      );
    }
    const lines = diffContent(diffState.diff, target.path).lines;
    return (
      <>
        {lines.length === 0 && (
          <Text style={styles.diffLine}>{fillTemplate(copy.noDiff, { status: target.status })}</Text>
        )}
        {lines.map((line, index) => (
          <Text
            key={index}
            style={[
              styles.diffLine,
              line.kind === 'add'
                ? styles.diffLineAdd
                : line.kind === 'del'
                  ? styles.diffLineDel
                  : null,
              { fontFamily: CODE_FONT },
            ]}
          >
            {`${line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}${line.text}`}
          </Text>
        ))}
        {diffState.transferLoading && (
          <Text testID={`change-diff-transfer-${target.path}`} style={styles.muted}>
            {transferLabel(diffState, m)}
          </Text>
        )}
        {diffState.transferError !== null && (
          <View>
            <ErrorNotice
              error={diffState.transferError}
              testID={`change-diff-transfer-error-${target.path}`}
              variant="compact"
            />
            <Pressable
              testID={`change-diff-transfer-retry-${target.path}`}
              accessibilityRole="button"
              onPress={() => onRetryDiffTransfer(target.path)}
            >
              <Text style={styles.secondaryText}>{copy.retryFullDiff}</Text>
            </Pressable>
          </View>
        )}
        {diffState.truncated && !diffState.cached && (
          <Text style={styles.muted}>{copy.diffTruncated}</Text>
        )}
      </>
    );
  };

  const renderFile = (target: MobileFile): React.ReactElement => {
    if (contentState === undefined || contentState.status === 'loading') {
      return (
        <Text testID={`file-content-loading-${target.path}`} style={styles.diffLine}>
          {m.common.loading}
        </Text>
      );
    }
    if (contentState.status === 'error') {
      if (contentState.error === 'path is a directory') {
        return (
          <View>
            <Text
              style={styles.previewNoticeTitle}
              testID={`file-directory-title-${target.path}`}
            >
              {copy.directoryTitle}
            </Text>
            <Text style={styles.muted}>{copy.directoryHint}</Text>
            <Pressable
              testID={`file-open-directory-${target.path}`}
              accessibilityRole="button"
              onPress={() => onOpenDirectory(target.path)}
            >
              <Text style={styles.secondaryText}>{copy.openInFiles}</Text>
            </Pressable>
          </View>
        );
      }
      return (
        <View>
          <ErrorNotice
            error={contentState.error}
            testID={`file-content-error-${target.path}`}
            variant="compact"
          />
          <Pressable
            testID={`file-content-retry-${target.path}`}
            accessibilityRole="button"
            onPress={() => onRetryContent(target.path)}
          >
            <Text style={styles.secondaryText}>{copy.retry}</Text>
          </Pressable>
        </View>
      );
    }
    if (contentState.binary) {
      const media = mediaKindForName(target.path);
      if (media !== null) {
        return renderMediaLoading(
          target.path,
          'file',
          media,
          contentState,
          () => onRetryFileTransfer(target.path),
        );
      }
      return renderBinaryPlaceholder(
        target.path,
        'file',
        contentState,
        contentState.size,
        () => onRetryFileTransfer(target.path),
      );
    }
    const rendered =
      markdownReady && fileMode === 'preview' ? (
        <View testID={`file-content-markdown-${target.path}`}>
          <MarkdownView
            text={contentState.content}
            testID={`file-markdown-body-${target.path}`}
            onOpenLocalServiceUrl={onOpenLocalServiceUrl}
            renderImage={(image) => (
              <WorkspaceMarkdownImage
                markdownPath={target.path}
                image={image}
                loadImage={loadMarkdownImage}
              />
            )}
          />
        </View>
      ) : (
        <Text
          testID={`file-content-${target.path}`}
          style={[styles.diffLine, { fontFamily: CODE_FONT }]}
        >
          {contentState.content}
        </Text>
      );
    return (
      <>
        {rendered}
        {contentState.transferLoading && (
          <Text testID={`file-transfer-${target.path}`} style={styles.muted}>
            {transferLabel(contentState, m)}
          </Text>
        )}
        {contentState.transferError !== null && (
          <View>
            <ErrorNotice
              error={contentState.transferError}
              testID={`file-transfer-error-${target.path}`}
              variant="compact"
            />
            <Pressable
              testID={`file-transfer-retry-${target.path}`}
              accessibilityRole="button"
              onPress={() => onRetryFileTransfer(target.path)}
            >
              <Text style={styles.secondaryText}>{copy.retryDownload}</Text>
            </Pressable>
          </View>
        )}
        {contentState.truncated && !contentState.cached && (
          <Text style={styles.muted}>{copy.truncated}</Text>
        )}
      </>
    );
  };

  const meta =
    change !== null ? (
      <View style={styles.previewMeta} testID="workspace-preview-meta">
        <View style={styles.previewMetaPill}>
          <Text style={styles.previewMetaPillText}>{change.status}</Text>
        </View>
        {change.additions > 0 && (
          <Text style={[styles.previewMetaText, { color: colors.ok }]}>
            +{change.additions}
          </Text>
        )}
        {change.deletions > 0 && (
          <Text style={[styles.previewMetaText, { color: colors.danger }]}>
            -{change.deletions}
          </Text>
        )}
        {cachedBadge}
      </View>
    ) : file !== null ? (
      <View style={styles.previewMeta} testID="workspace-preview-meta">
        <Text style={styles.previewMetaText}>{formatFileSize(contentState?.size ?? file.size)}</Text>
        {cachedBadge}
      </View>
    ) : undefined;
  const actionItem = (
    testID: string,
    icon: IconName,
    label: string,
    action: (() => void) | undefined,
  ): React.ReactElement => (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !action }}
      disabled={!action}
      style={({ pressed }) => [
        styles.sessionViewMenuItem,
        styles.previewActionItem,
        pressed && styles.sessionViewMenuItemActive,
      ]}
      onPress={() => {
        closeActions();
        action?.();
      }}
    >
      <NavIcon name={icon} size={16} color={action ? colors.text2 : colors.muted} />
      <Text style={[styles.sessionViewMenuLabel, styles.previewActionLabel, !action && { color: colors.muted }]}>
        {label}
      </Text>
    </Pressable>
  );
  const appBarRight =
    markdownReady || externalOpen !== null || showActions ? (
      <>
        {markdownReady && (
          <View style={styles.previewModeRow}>
            <Pressable
              testID="file-preview-mode-preview"
              accessibilityRole="button"
              accessibilityState={{ selected: fileMode === 'preview' }}
              style={[
                styles.previewModeButton,
                fileMode === 'preview' ? styles.previewModeButtonActive : null,
              ]}
              onPress={() => setFileMode('preview')}
            >
              <Text
                style={[
                  styles.previewModeText,
                  fileMode === 'preview' ? styles.previewModeTextActive : null,
                ]}
              >
                {m.chat.filePreview.preview}
              </Text>
            </Pressable>
            <Pressable
              testID="file-preview-mode-source"
              accessibilityRole="button"
              accessibilityState={{ selected: fileMode === 'source' }}
              style={[
                styles.previewModeButton,
                fileMode === 'source' ? styles.previewModeButtonActive : null,
              ]}
              onPress={() => setFileMode('source')}
            >
              <Text
                style={[
                  styles.previewModeText,
                  fileMode === 'source' ? styles.previewModeTextActive : null,
                ]}
              >
                {m.chat.filePreview.source}
              </Text>
            </Pressable>
          </View>
        )}
        {externalOpen !== null && (
          <Pressable
            testID={externalTestId(change !== null ? 'change' : 'file', path)}
            accessibilityRole="button"
            accessibilityLabel={copy.openInSystem}
            style={({ pressed }) => [
              styles.mBarButton,
              pressed && styles.previewButtonPressed,
            ]}
            onPress={externalOpen}
          >
            <NavIcon name="external-link" size={19} color={colors.text2} />
          </Pressable>
        )}
        {showActions && (
          <Pressable
            testID={`file-actions-${path}`}
            accessibilityRole="button"
            accessibilityLabel={copy.more}
            accessibilityState={{ expanded: actionsOpen }}
            style={({ pressed }) => [
              styles.mBarButton,
              (pressed || actionsOpen) && styles.sessionViewTriggerActive,
            ]}
            onPress={() => {
              setCopyStatus(null);
              setActionsPath(actionsOpen ? null : path);
            }}
          >
            <NavIcon name="more-horizontal" size={20} color={colors.text2} />
          </Pressable>
        )}
      </>
    ) : undefined;
  return (
    <View style={styles.previewScreen} testID="workspace-preview-screen">
      <AppBar
        title={path}
        titleEllipsizeMode="middle"
        subtitle={meta}
        right={appBarRight}
        onBack={actionsOpen ? closeActions : closePreview}
        onLayout={(event) => setBarHeight(event.nativeEvent.layout.height)}
        testID="workspace-preview-app-bar"
      />
      {shareErrorPath === path && !contentState?.transferError && (
        <ErrorNotice
          testID={`file-share-error-${path}`}
          error={m.mobile.fileInbox.shareFailed}
          variant="compact"
        />
      )}
      {readyMedia !== null ? (
        readyMedia
      ) : (
        <ScrollView
          style={styles.previewScreenScroll}
          contentContainerStyle={styles.previewScreenBody}
          testID="workspace-preview-scroll"
        >
          {change !== null ? renderDiff(change) : file !== null ? renderFile(file) : null}
        </ScrollView>
      )}
      {actionsOpen && (
        <>
          <Pressable
            testID="file-actions-backdrop"
            accessible={false}
            style={[styles.sessionViewBackdrop, { top: 0 }]}
            onPress={closeActions}
          />
          <ScrollView
            testID="file-actions-menu"
            accessibilityRole="menu"
            accessibilityViewIsModal
            onAccessibilityEscape={closeActions}
            style={[styles.sessionViewMenu, styles.previewActions, { top: barHeight + 6 }]}
          >
            {filePath && (
              <>
                {actionItem(`file-copy-path-${path}`, 'copy', copy.copyPath, copyPath)}
                {actionItem(`file-send-to-session-${path}`, 'message-square', copy.sendToSession, onSendToSession)}
              </>
            )}
            {actionItem(
              `file-share-${path}`,
              Platform.OS === 'ios' ? 'share' : 'share-2',
              m.mobile.fileInbox.share,
              shareBusy ? undefined : share,
            )}
            {actionItem('file-actions-cancel', 'x', m.common.cancel, closeActions)}
          </ScrollView>
        </>
      )}
      {copyStatus !== null && <Toast message={copyStatus} testID="file-copy-status" />}
    </View>
  );
}
