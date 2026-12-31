import { useCallback, useEffect, useEffectEvent, useState, type ReactElement, type ReactNode } from 'react';
import { isHtmlPath, resolveChatLocalFileHref } from '@agentgo/core/files';
import { hasUserMessageForTurn } from '@agentgo/core/transcript';
import type { Messages } from '@agentgo/i18n';
import type { MarkdownImage } from '@agentgo/markdown';
import type { Project } from '@agentgo/client/daemon';
import type { FileContextMenuActionPayload } from '../../../shared/file-context-menu.js';
import type { ComposerController } from '../hooks/use-composer.js';
import { ChatMarkdownImage } from '../chat/ChatMarkdownImage.js';
import { RunningLine } from '../chat/TurnStatusLine.js';
import type { SessionFilesViewController } from '../hooks/use-session-files-view.js';
import { revealInFileManagerLabel } from '../lib/file-manager.js';
import { Icon } from '../shell/icons.js';
import { SessionChangesPane } from './SessionChangesPane.js';
import { SessionComposer, type SessionComposerProps } from './SessionComposer.js';
import { useFileShare } from './use-file-share.js';
import { SessionFilesPane } from './SessionFilesPane.js';
import { SessionTranscript, type SessionTranscriptProps } from './SessionTranscript.js';
import type { SessionChangeView, SessionFilesLayout, SessionFileView, SessionTab } from './types.js';

export interface SessionsPageProps extends Pick<ComposerController, 'insertFilePaths' | 'fileDragProps'> {
  t: Messages;
  projects: readonly Project[];
  selected: string | null;
  tab: SessionTab;
  transcript: SessionTranscriptProps;
  composer: SessionComposerProps;
  changes: readonly SessionChangeView[];
  sessionFiles: readonly SessionFileView[];
  filesView: SessionFilesViewController;
  tabError: string | null;
  projectPath?: string | undefined;
  showScrollToBottom: boolean;
  onScrollToBottom: () => void;
  onSelectTab: (tab: SessionTab) => void;
}

export function SessionsPage({
  t,
  projects,
  selected,
  tab,
  transcript,
  composer,
  changes,
  sessionFiles,
  filesView,
  tabError,
  projectPath,
  insertFilePaths,
  fileDragProps,
  showScrollToBottom,
  onScrollToBottom,
  onSelectTab,
}: SessionsPageProps): ReactElement {
  const [layout, setLayout] = useState<SessionFilesLayout>('drawer');
  const drawerOpen = tab === 'files' && layout === 'drawer';
  useEffect(() => setLayout('drawer'), [selected]);

  const { shareFile, shareFeedback } = useFileShare(t, selected, projectPath, tab);
  const handleFileAction = useEffectEvent((action: FileContextMenuActionPayload) => {
    if (
      tab !== 'files' ||
      action.sessionId !== selected ||
      action.projectPath !== projectPath
    ) return;
    if (action.action === 'share-file') {
      void shareFile(action.relativePath);
      return;
    }
    onSelectTab('chat');
    insertFilePaths([action.resolvedPath]);
  });
  useEffect(() => {
    if (tab !== 'files') return;
    return window.agentgo?.onFileContextMenuAction?.((action) => handleFileAction(action));
  }, [tab]);

  const [localPathNotice, setLocalPathNotice] = useState<string | null>(null);
  const openLocalPath = useCallback(
    (href: string): void => {
      const relative = resolveChatLocalFileHref(projectPath, href);
      if (relative === null) {
        setLocalPathNotice(t.desktop.sessions.pathOutsideNotice);
        return;
      }
      setLocalPathNotice(null);
      onSelectTab('files');
      const knownFile = sessionFiles.some((file) => file.path === relative);
      const knownFolder =
        !knownFile && sessionFiles.some((file) => file.path.startsWith(`${relative}/`));
      if (knownFolder) {
        filesView.revealFolder(relative);
        return;
      }
      filesView.openPath(relative);
    },
    [
      projectPath,
      onSelectTab,
      filesView.openPath,
      filesView.revealFolder,
      sessionFiles,
    ],
  );
  const revealLabel = revealInFileManagerLabel(t.desktop.sessions);
  const revealWorkspacePath = useCallback(
    (relativePath: string): void => {
      if (projectPath === undefined || projectPath.length === 0) return;
      window.agentgo?.revealWorkspaceFile?.(projectPath, relativePath);
    },
    [projectPath],
  );
  const openFileContextMenu = useCallback(
    (kind: 'file' | 'folder', relativePath: string): void => {
      if (!projectPath || selected === null) return;
      window.agentgo?.showFileContextMenu?.({
        sessionId: selected,
        projectPath,
        copyAddressLabel: t.desktop.sessions.copyAddress,
        sendToSessionLabel: t.desktop.sessions.sendToSession,
        ...(kind === 'file' ? { shareLabel: t.desktop.sessions.shareExternal } : {}),
        relativePath,
        kind,
        label: revealLabel,
        ...(kind === 'file' && isHtmlPath(relativePath)
          ? { openInBrowserLabel: t.desktop.sessions.openInBrowser }
          : {}),
      });
    },
    [selected, projectPath, revealLabel, t.desktop.sessions],
  );
  const openInBrowser = useCallback(
    (relativePath: string): void => {
      if (projectPath === undefined || projectPath.length === 0) return;
      window.agentgo?.openWorkspaceFile?.(projectPath, relativePath);
    },
    [projectPath],
  );
  const openWorkspaceRelativePath = useCallback(
    (path: string): void => {
      setLocalPathNotice(null);
      onSelectTab('files');
      filesView.openPath(path);
    },
    [onSelectTab, filesView.openPath],
  );
  const renderChatImage = useCallback(
    (image: MarkdownImage): ReactNode => (
      <ChatMarkdownImage
        image={image}
        projectPath={projectPath}
        loadImage={filesView.loadMedia}
        onOpenPath={openWorkspaceRelativePath}
        previewLabel={t.desktop.sessions.preview}
      />
    ),
    [
      projectPath,
      filesView.loadMedia,
      openWorkspaceRelativePath,
      t.desktop.sessions.preview,
    ],
  );
  const { chat, loading } = transcript;
  const showRunningLine =
    !loading &&
    chat.status === 'running' &&
    chat.permission === null &&
    (chat.planApproval === null || chat.planApproval.status !== 'pending') &&
    hasUserMessageForTurn(chat.items, chat.activeTurnId);
  return (
          <section className="session-view" data-testid="sessions-page">
            {selected === null ? (
              <div className="empty-detail">
                <div className="empty-state">
                  <div className="empty-icon">
                    <Icon name="sessions" />
                  </div>
                  <div className="empty-title">{t.desktop.sessions.noSessions}</div>
                  <div className="empty-desc">
                    {projects.length === 0
                      ? t.desktop.sessions.addProjectFirst
                      : t.desktop.sessions.selectSession}
                  </div>
                </div>
              </div>
            ) : (
              <>
                {shareFeedback}
                {localPathNotice !== null && (
                  <div
                    className="session-local-path-notice"
                    role="status"
                    data-testid="local-path-notice"
                  >
                    <span>{localPathNotice}</span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setLocalPathNotice(null)}
                    >
                      {t.common.close}
                    </button>
                  </div>
                )}
                <div className={drawerOpen ? 'session-body has-drawer' : 'session-body'}>
                  {/* 聊天区保持挂载：切换文件/变更页不卸载虚拟列表，避免
                      返回会话时虚拟列表重新挂载造成空白闪动或滚动跳变。 */}
                  <div
                    className="session-chat-pane"
                    data-testid="session-chat-pane"
                    inert={tab !== 'chat' && !drawerOpen}
                  >
                    <SessionTranscript
                      {...transcript}
                      renderImage={renderChatImage}
                      onOpenLocalPath={openLocalPath}
                    />
                    <div className="composer-stack">
                      {showRunningLine && (
                        <RunningLine
                          items={chat.items}
                          activeTurnId={chat.activeTurnId}
                          streamingId={chat.streamingId}
                          activeTurnStartedAt={chat.activeTurnStartedAt}
                          liveUsage={chat.liveUsage}
                          labels={t.chat}
                        />
                      )}
                      {showScrollToBottom && (
                        <button
                          type="button"
                          className="scroll-to-bottom"
                          data-testid="scroll-to-bottom"
                          aria-label={t.chat.scrollToBottom}
                          title={t.chat.scrollToBottom}
                          onClick={onScrollToBottom}
                        >
                          <Icon name="chevron-down" />
                        </button>
                      )}
                      <SessionComposer {...composer} />
                    </div>
                  </div>
                  {tab === 'changes' && (
                    <div className="session-pane-overlay">
                      <SessionChangesPane
                        t={t}
                        changes={changes}
                        error={tabError}
                        loadMedia={filesView.loadMedia}
                        mediaUrl={filesView.mediaUrl}
                        onReveal={revealWorkspacePath}
                        revealLabel={revealLabel}
                      />
                    </div>
                  )}
                  {tab === 'files' && (
                    <div className={drawerOpen ? 'session-pane-overlay is-drawer' : 'session-pane-overlay'}>
                      <SessionFilesPane
                        t={t}
                        layout={layout}
                        onLayoutChange={setLayout}
                        onClose={() => onSelectTab('chat')}
                        fileDragProps={fileDragProps}
                        files={sessionFiles}
                        error={tabError}
                        activePath={filesView.activePath}
                        preview={filesView.preview}
                        expandedFolders={filesView.expandedFolders}
                        focusedFolder={filesView.focusedFolder}
                        treeCollapsed={filesView.treeCollapsed}
                        onToggleFolder={filesView.toggleFolder}
                        onToggleTree={filesView.toggleTree}
                        onSelectFile={filesView.selectFile}
                        onFileContextMenu={openFileContextMenu}
                        onShareFile={shareFile}
                        onOpenInBrowser={openInBrowser}
                        onReveal={revealWorkspacePath}
                        revealLabel={revealLabel}
                        onRetryPreview={filesView.retryPreview}
                        loadMedia={filesView.loadMedia}
                        mediaUrl={filesView.mediaUrl}
                      />
                    </div>
                  )}
                </div>
              </>
            )}
          </section>
  );
}
