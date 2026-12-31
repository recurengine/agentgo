import { useMemo, useState, type ReactElement } from 'react';
import type { Messages } from '@agentgo/i18n';
import {
  buildFileTree,
  formatFileSize,
  isHtmlPath,
  isMarkdownPath,
  workspaceMediaType,
  type FileTreeNode,
} from '@agentgo/core/files';
import type { ComposerController } from '../hooks/use-composer.js';
import { Icon } from '../shell/icons.js';
import { BinaryMediaPreview } from './BinaryMediaPreview.js';
import { MarkdownFilePreview } from './FileMarkdownPreview.js';
import type {
  SessionFilePreviewState,
  SessionFilesLayout,
  SessionFileView,
} from './types.js';
import { ErrorNotice } from '../shell/error-notice.js';
import { localizedErrorInfo } from '../lib/errors.js';

export interface SessionFilesPaneProps extends Pick<ComposerController, 'fileDragProps'> {
  t: Messages;
  files: readonly SessionFileView[];
  error: string | null;
  activePath: string | null;
  preview: SessionFilePreviewState | null;
  expandedFolders: ReadonlySet<string>;
  focusedFolder: string | null;
  treeCollapsed: boolean;
  layout: SessionFilesLayout;
  onLayoutChange(layout: SessionFilesLayout): void;
  onClose(): void;
  onToggleFolder(path: string): void;
  onToggleTree(): void;
  onSelectFile(path: string): void;
  onFileContextMenu(kind: 'file' | 'folder', path: string): void;
  onOpenInBrowser(path: string): void;
  onReveal(path: string): void;
  onShareFile(path: string): void;
  revealLabel: string;
  onRetryPreview(): void;
  loadMedia(path: string): Promise<string | null>;
  mediaUrl(path: string): string | null;
}

type DragProps = ComposerController['fileDragProps'] | undefined;

interface FileTreeRowsProps {
  fileDragProps: DragProps;
  nodes: ReadonlyArray<FileTreeNode<SessionFileView>>;
  depth: number;
  activePath: string | null;
  expandedFolders: ReadonlySet<string>;
  focusedFolder: string | null;
  onToggleFolder(path: string): void;
  onSelectFile(path: string): void;
  onFileContextMenu(kind: 'file' | 'folder', path: string): void;
}

type PreviewMode = 'preview' | 'source';

function indent(depth: number): { paddingLeft: string } {
  return { paddingLeft: `${8 + depth * 14}px` };
}

function FileTreeRows({
  fileDragProps,
  nodes,
  depth,
  activePath,
  expandedFolders,
  focusedFolder,
  onToggleFolder,
  onSelectFile,
  onFileContextMenu,
}: FileTreeRowsProps): ReactElement {
  return (
    <>
      {nodes.map((node) => {
        if (node.kind === 'folder') {
          const expanded = expandedFolders.has(node.path);
          return (
            <div key={`folder-${node.path}`}>
              <button
                type="button"
                className={
                  focusedFolder === node.path ? 'file-row is-focused' : 'file-row'
                }
                data-testid={`folder-${node.path}`}
                title={node.path}
                {...fileDragProps?.(node.path)}
                aria-expanded={expanded}
                style={indent(depth)}
                onClick={() => onToggleFolder(node.path)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  onFileContextMenu('folder', node.path);
                }}
              >
                <Icon
                  name={expanded ? 'chevron-down' : 'chevron-right'}
                  className="ic file-caret"
                />
                <Icon name="folder" className="ic file-type" />
                <span className="file-name">{node.name}</span>
              </button>
              {expanded && (
                <FileTreeRows
                  nodes={node.children}
                  fileDragProps={fileDragProps}
                  depth={depth + 1}
                  activePath={activePath}
                  expandedFolders={expandedFolders}
                  focusedFolder={focusedFolder}
                  onToggleFolder={onToggleFolder}
                  onSelectFile={onSelectFile}
                  onFileContextMenu={onFileContextMenu}
                />
              )}
            </div>
          );
        }
        return (
          <button
            key={`file-${node.path}`}
            type="button"
            className={activePath === node.path ? 'file-row is-active' : 'file-row'}
            data-testid={`file-${node.path}`}
            title={node.path}
            {...fileDragProps?.(node.path)}
            style={indent(depth)}
            onClick={() => onSelectFile(node.path)}
            onContextMenu={(event) => {
              event.preventDefault();
              onFileContextMenu('file', node.path);
            }}
          >
            <span className="file-caret" aria-hidden="true" />
            <Icon name="file" className="ic file-type" />
            <span className="file-name">{node.name}</span>
            <span className="file-status">
              {formatFileSize(node.file.size)}
            </span>
          </button>
        );
      })}
    </>
  );
}

function PreviewBody({
  t,
  fileDragProps,
  onFileContextMenu,
  preview,
  onRetry,
  onOpenInBrowser,
  onReveal,
  onShareFile,
  revealLabel,
  loadMedia,
  mediaUrl,
}: {
  t: Messages;
  fileDragProps: DragProps;
  onFileContextMenu: SessionFilesPaneProps['onFileContextMenu'];
  preview: SessionFilePreviewState | null;
  onRetry(): void;
  onOpenInBrowser(path: string): void;
  onReveal(path: string): void;
  onShareFile(path: string): void;
  revealLabel: string;
  loadMedia(path: string): Promise<string | null>;
  mediaUrl(path: string): string | null;
}): ReactElement {
  const copy = t.desktop.sessions;
  const [modeState, setModeState] = useState<{ path: string; mode: PreviewMode }>({
    path: '',
    mode: 'preview',
  });

  if (preview === null) {
    return (
      <div className="empty-state file-preview-empty" data-testid="file-preview-empty">
        <div className="empty-icon">
          <Icon name="file" />
        </div>
        <div className="empty-title">{copy.selectFile}</div>
        <div className="empty-desc">{copy.selectFileDesc}</div>
      </div>
    );
  }

  const markdown = isMarkdownPath(preview.path);
  const previewMedia =
    preview.status === 'ready' && preview.binary
      ? workspaceMediaType(preview.path)
      : null;
  const canToggle =
    markdown && preview.status === 'ready' && !preview.binary && preview.content.length > 0;
  const mode = modeState.path === preview.path ? modeState.mode : 'preview';
  const setMode = (next: PreviewMode): void => {
    setModeState({ path: preview.path, mode: next });
  };

  return (
    <div className="file-preview-body">
      <div className="file-preview-head">
        <span
          className="file-preview-path"
          title={preview.path}
          {...fileDragProps?.(preview.path)}
          onContextMenu={(event) => {
            event.preventDefault();
            onFileContextMenu('file', preview.path);
          }}
        >
          {preview.path}
        </span>
        {preview.status === 'ready' && (
          <span className="file-preview-meta">
            {formatFileSize(preview.size)}
          </span>
        )}
        <button
          type="button"
          className="file-preview-mode-btn"
          data-testid="file-preview-reveal"
          onClick={() => onReveal(preview.path)}
        >
          {revealLabel}
        </button>
        {preview.status === 'ready' && (
          <button
            type="button"
            className="file-preview-mode-btn file-preview-share"
            data-testid="file-preview-share"
            title={copy.shareExternal}
            aria-label={copy.shareExternal}
            onClick={() => onShareFile(preview.path)}
          >
            <Icon name="share" />
          </button>
        )}
        {isHtmlPath(preview.path) && (
          <button
            type="button"
            className="file-preview-mode-btn"
            data-testid="file-preview-open-browser"
            onClick={() => onOpenInBrowser(preview.path)}
          >
            {copy.openInBrowser}
          </button>
        )}
        {canToggle && (
          <div className="file-preview-mode" role="group" aria-label={copy.markdownMode}>
            <button
              type="button"
              className={mode === 'preview' ? 'file-preview-mode-btn is-active' : 'file-preview-mode-btn'}
              data-testid="file-preview-mode-preview"
              aria-pressed={mode === 'preview'}
              onClick={() => setMode('preview')}
            >
              {t.chat.filePreview.preview}
            </button>
            <button
              type="button"
              className={mode === 'source' ? 'file-preview-mode-btn is-active' : 'file-preview-mode-btn'}
              data-testid="file-preview-mode-source"
              aria-pressed={mode === 'source'}
              onClick={() => setMode('source')}
            >
              {t.chat.filePreview.source}
            </button>
          </div>
        )}
      </div>
      {preview.status === 'loading' && (
        <div className="file-preview-state" data-testid="file-preview-loading">
          {t.common.loading}
        </div>
      )}
      {preview.status === 'error' && (
        <div className="file-preview-state">
          <ErrorNotice
            error={preview.error ?? localizedErrorInfo(copy.previewFailed)}
            testID="file-preview-error"
            variant="compact"
          />
          <button
            type="button"
            className="file-preview-retry"
            data-testid="file-preview-retry"
            onClick={onRetry}
          >
            {t.common.retry}
          </button>
        </div>
      )}
      {preview.status === 'ready' && preview.binary &&
        (previewMedia !== null ? (
          <BinaryMediaPreview
            scope="file"
            path={preview.path}
            kind={previewMedia.kind}
            cacheKey={preview.key}
            loadMedia={loadMedia}
            videoUrl={previewMedia.kind === 'video' ? mediaUrl(preview.path) : null}
          />
        ) : (
          <div className="file-preview-state" data-testid="file-preview-binary">
            {copy.binaryFile}
          </div>
        ))}
      {preview.status === 'ready' && !preview.binary && preview.content.length === 0 && (
        <div className="file-preview-state" data-testid="file-preview-empty-content">
          {copy.fileEmpty}
        </div>
      )}
      {preview.status === 'ready' && !preview.binary && preview.content.length > 0 &&
        (markdown && mode === 'preview' ? (
          <MarkdownFilePreview
            path={preview.path}
            content={preview.content}
            loadImage={loadMedia}
          />
        ) : (
          <pre className="file-preview-content" data-testid="file-preview-content">
            {preview.content}
          </pre>
        ))}
      {preview.status === 'ready' && preview.truncated && previewMedia === null && (
        <div className="file-preview-note" data-testid="file-preview-truncated">
          {copy.fileTruncated}
        </div>
      )}
    </div>
  );
}

export function SessionFilesPane({
  t,
  files,
  error,
  activePath,
  preview,
  expandedFolders,
  focusedFolder,
  treeCollapsed,
  layout,
  onLayoutChange,
  onClose,
  fileDragProps,
  onToggleFolder,
  onToggleTree,
  onSelectFile,
  onFileContextMenu,
  onOpenInBrowser,
  onReveal,
  onShareFile,
  revealLabel,
  onRetryPreview,
  loadMedia,
  mediaUrl,
}: SessionFilesPaneProps): ReactElement {
  const tree = useMemo(() => buildFileTree(files), [files]);
  const dragProps = layout === 'drawer' ? fileDragProps : undefined;
  const labels = t.chat.filePreview;
  const empty = files.length === 0 && preview === null;

  return (
    <div className="detail-body-scroll">
      <div className="files-view" data-testid="files-list">
        <div className="files-head">
          <div className="view-title">{t.chat.files}</div>
          <div className="file-preview-mode files-layout" role="group" aria-label={labels.layoutLabel}>
            {(['drawer', 'full'] as const).map((item) => (
              <button
                key={item}
                type="button"
                className={layout === item ? 'file-preview-mode-btn is-active' : 'file-preview-mode-btn'}
                data-testid={`files-layout-${item}`}
                aria-pressed={layout === item}
                title={item === 'drawer' && layout === 'drawer' ? labels.closePreview : undefined}
                onClick={item === 'drawer' && layout === 'drawer' ? onClose : () => onLayoutChange(item)}
              >
                {item === 'drawer' ? labels.layoutDrawer : labels.layoutFull}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="icon-btn"
            data-testid="files-preview-close"
            aria-label={labels.closePreview}
            title={labels.closePreview}
            onClick={onClose}
          >
            <Icon name="x" />
          </button>
        </div>
        {error !== null && <ErrorNotice error={error} />}
        {error === null && empty && (
          <div className="empty-state" data-testid="file-preview-empty">
            <div className="empty-icon">
              <Icon name="file" />
            </div>
            <div className="empty-title">{t.chat.noFiles}</div>
          </div>
        )}
        {!empty && (
          <div className={treeCollapsed ? 'file-browser is-tree-collapsed' : 'file-browser'}>
            <div className="file-tree-pane" data-testid="file-tree-pane">
              <div className="file-tree-head">
                <button
                  type="button"
                  className={
                    treeCollapsed ? 'files-tree-toggle is-icon-only' : 'files-tree-toggle'
                  }
                  data-testid="files-tree-toggle"
                  aria-expanded={!treeCollapsed}
                  aria-controls={treeCollapsed ? undefined : 'session-files-tree-rows'}
                  aria-label={treeCollapsed ? t.chat.filePreview.expandTree : undefined}
                  title={treeCollapsed ? t.chat.filePreview.expandTree : undefined}
                  onClick={onToggleTree}
                >
                  <Icon
                    name={treeCollapsed ? 'panel-left-open' : 'panel-left-close'}
                    className="ic files-tree-toggle-icon"
                  />
                  {!treeCollapsed && (
                    <span className="files-tree-toggle-label">
                      {t.chat.filePreview.collapseTree}
                    </span>
                  )}
                </button>
              </div>
              {!treeCollapsed && (
                <div className="file-tree-scroll" id="session-files-tree-rows">
                  <div className="file-tree">
                    <FileTreeRows
                      nodes={tree}
                      fileDragProps={dragProps}
                      depth={0}
                      activePath={activePath}
                      expandedFolders={expandedFolders}
                      focusedFolder={focusedFolder}
                      onToggleFolder={onToggleFolder}
                      onSelectFile={onSelectFile}
                      onFileContextMenu={onFileContextMenu}
                    />
                  </div>
                </div>
              )}
            </div>
            <div className="file-preview-pane">
              <PreviewBody
                t={t}
                fileDragProps={dragProps}
                onFileContextMenu={onFileContextMenu}
                preview={preview}
                onRetry={onRetryPreview}
                onOpenInBrowser={onOpenInBrowser}
                onReveal={onReveal}
                onShareFile={onShareFile}
                revealLabel={revealLabel}
                loadMedia={loadMedia}
                mediaUrl={mediaUrl}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
