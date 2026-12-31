import { Pressable, Text, View } from 'react-native';
import { useMessages } from '../../ui/i18n.js';
import type { MobileDirEntry } from '@agentgo/core/mobile';
import { formatFileSize } from '@agentgo/core/files';
import { ErrorNotice } from '../../ui/error-notice.js';
import { NavIcon } from '../../ui/icons.js';
import { useTheme } from '../../ui/theme.js';
import type { WorkspaceDirState } from './use-workspace-lists.js';

export interface FileTreeProps {
  entries: ReadonlyArray<MobileDirEntry>;
  dirStates: ReadonlyMap<string, WorkspaceDirState>;
  expandedFolders: ReadonlySet<string>;
  focusedFolder?: string | null | undefined;
  onToggleFolder(path: string): void;
  onLoadMore(path: string): void;
  onRetryFolder(path: string): void;
  onOpenFile(path: string): void;
  depth?: number;
}

export function FileTree({
  entries,
  dirStates,
  expandedFolders,
  focusedFolder,
  onToggleFolder,
  onLoadMore,
  onRetryFolder,
  onOpenFile,
  depth = 0,
}: FileTreeProps): React.ReactElement {
  const m = useMessages();
  const { styles, colors } = useTheme();

  return (
    <>
      {entries.map((entry) => {
        const indent = { paddingLeft: 11 + depth * 14 };
        if (entry.directory) {
          const expanded = expandedFolders.has(entry.path);
          const state = dirStates.get(entry.path);
          const loading = state === undefined || (state.status === 'loading' && state.entries.length === 0);
          return (
            <View key={`folder-${entry.path}`}>
              <Pressable
                testID={`folder-${entry.path}`}
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                style={[
                  styles.fileRow,
                  indent,
                  focusedFolder === entry.path ? styles.fileRowFocused : null,
                ]}
                onPress={() => onToggleFolder(entry.path)}
              >
                <NavIcon
                  name={expanded ? 'chevron-down' : 'chevron-right'}
                  size={14}
                  color={colors.muted}
                />
                <NavIcon name="folder" size={14} color={colors.muted} />
                <Text style={styles.fileFolderName} numberOfLines={1}>
                  {entry.name}
                </Text>
              </Pressable>
              {expanded && (
                <View>
                  {loading && (
                    <Text
                      testID={`folder-loading-${entry.path}`}
                      style={[styles.fileMeta, { paddingLeft: 39 + depth * 14 }]}
                    >
                      {m.common.loading}
                    </Text>
                  )}
                  {state !== undefined && state.entries.length > 0 && (
                    <FileTree
                      entries={state.entries}
                      dirStates={dirStates}
                      expandedFolders={expandedFolders}
                      focusedFolder={focusedFolder}
                      onToggleFolder={onToggleFolder}
                      onLoadMore={onLoadMore}
                      onRetryFolder={onRetryFolder}
                      onOpenFile={onOpenFile}
                      depth={depth + 1}
                    />
                  )}
                  {state?.status === 'error' && (
                    <View style={{ paddingLeft: 39 + depth * 14 }}>
                      <ErrorNotice
                        error={{
                          kind: 'unknown',
                          title: state.error ?? m.mobile.files.loadFailed,
                          retryable: true,
                        }}
                        variant="compact"
                        onRetry={() => onRetryFolder(entry.path)}
                        testID={`folder-error-${entry.path}`}
                      />
                    </View>
                  )}
                  {state?.status === 'ready' && state.entries.length === 0 && (
                    <Text
                      testID={`folder-empty-${entry.path}`}
                      style={[styles.fileMeta, { paddingLeft: 39 + depth * 14 }]}
                    >
                      {m.mobile.files.emptyDirectory}
                    </Text>
                  )}
                  {state?.loadingMore === true && (
                    <Text
                      testID={`folder-loading-more-${entry.path}`}
                      style={[styles.fileMeta, { paddingLeft: 39 + depth * 14 }]}
                    >
                      {m.common.loading}
                    </Text>
                  )}
                  {state?.hasMore === true && state.loadingMore !== true && (
                    <Pressable
                      testID={`folder-more-${entry.path}`}
                      accessibilityRole="button"
                      style={[styles.fileRow, { paddingLeft: 39 + depth * 14 }]}
                      onPress={() => onLoadMore(entry.path)}
                    >
                      <Text style={styles.filePath}>{m.mobile.files.loadMore}</Text>
                    </Pressable>
                  )}
                </View>
              )}
            </View>
          );
        }

        return (
          <Pressable
            key={`file-${entry.path}`}
            testID={`file-row-${entry.path}`}
            accessibilityRole="button"
            style={[styles.fileRow, indent]}
            onPress={() => onOpenFile(entry.path)}
          >
            <NavIcon name="file" size={14} color={colors.muted} />
            <Text style={styles.filePath} numberOfLines={1}>
              {entry.name}
            </Text>
            <Text style={styles.fileMeta}>{formatFileSize(entry.size)}</Text>
          </Pressable>
        );
      })}
    </>
  );
}
