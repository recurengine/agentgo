import { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useMessages } from '../../ui/i18n.js';
import type { MobileBrowseDir, MobileBrowseDirsResult, MobileProject } from '@agentgo/core/mobile';
import { useRelay, type RelayOptions } from '../../platform/use-relay.js';
import { ErrorNotice } from '../../ui/error-notice.js';
import { NavIcon } from '../../ui/icons.js';
import { LoadingState } from '../../ui/kit.js';
import { useTheme } from '../../ui/theme.js';

/** 打开一层目录时顺带预取下一层的目录数，点击时通常可直接命中缓存。 */
const PREFETCH_LIMIT = 8;

type Listing = MobileBrowseDirsResult;

export interface AddProjectSheetProps {
  visible: boolean;
  relayOptions: RelayOptions | null;
  onClose(): void;
  onAdded(project: MobileProject): void;
}

function cacheKey(path: string | undefined): string {
  return path ?? '';
}

export function AddProjectSheet({
  visible,
  relayOptions,
  onClose,
  onAdded,
}: AddProjectSheetProps): React.ReactElement {
  const m = useMessages();
  const copy = m.mobile.projects;
  const { styles, colors } = useTheme();
  const relay = useRelay(relayOptions);
  const [target, setTarget] = useState<string | undefined>(undefined);
  const [listing, setListing] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(false);
  const [requestError, setRequestError] = useState<unknown>(null);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<unknown>(null);
  const cache = useRef(new Map<string, Listing>());
  const prefetching = useRef(new Set<string>());
  const requestSeq = useRef(0);
  const loadRef = useRef<((path: string | undefined, force?: boolean) => Promise<void>) | null>(
    null,
  );

  const prefetch = useCallback(
    (dirs: MobileBrowseDir[]): void => {
      for (const dir of dirs.slice(0, PREFETCH_LIMIT)) {
        if (cache.current.has(dir.path) || prefetching.current.has(dir.path)) continue;
        prefetching.current.add(dir.path);
        void relay
          .request<MobileBrowseDirsResult>('browse_dirs', { path: dir.path })
          .then((result) => {
            cache.current.set(dir.path, result);
            cache.current.set(result.path, result);
          })
          .catch(() => undefined)
          .finally(() => {
            prefetching.current.delete(dir.path);
          });
      }
    },
    [relay],
  );

  const load = useCallback(
    async (path: string | undefined, force = false): Promise<void> => {
      const requestId = requestSeq.current + 1;
      requestSeq.current = requestId;
      setTarget(path);
      setAddError(null);
      const cached = force ? undefined : cache.current.get(cacheKey(path));
      if (cached !== undefined) {
        setListing(cached);
        setRequestError(null);
        setLoading(false);
        prefetch(cached.dirs);
        return;
      }
      setListing(null);
      setRequestError(null);
      setLoading(true);
      try {
        const result = await relay.request<MobileBrowseDirsResult>(
          'browse_dirs',
          path === undefined ? {} : { path },
        );
        if (requestSeq.current !== requestId) return;
        cache.current.set(cacheKey(path), result);
        cache.current.set(result.path, result);
        setListing(result);
        if (result.error === undefined) prefetch(result.dirs);
      } catch (caught) {
        if (requestSeq.current !== requestId) return;
        setRequestError(caught);
      } finally {
        if (requestSeq.current === requestId) setLoading(false);
      }
    },
    [prefetch, relay],
  );
  loadRef.current = load;

  useEffect(() => {
    if (!visible) return;
    cache.current.clear();
    prefetching.current.clear();
    setTarget(undefined);
    setListing(null);
    setRequestError(null);
    setAddError(null);
    setAdding(false);
    setLoading(false);
    if (relay.ready) {
      void loadRef.current?.(undefined);
    } else if (relay.error !== null) {
      setRequestError(relay.error);
    }
  }, [visible, relay.ready, relay.error]);

  const close = (): void => {
    if (!adding) onClose();
  };

  const retry = (): void => {
    if (target === undefined && listing === null) {
      void load(undefined, true);
    } else {
      void load(target, true);
    }
  };

  const confirm = async (): Promise<void> => {
    if (listing === null) return;
    setAddError(null);
    setAdding(true);
    try {
      const result = await relay.request<{ project: MobileProject }>('add_project', {
        path: listing.path,
      });
      onAdded(result.project);
    } catch (caught) {
      setAddError(caught);
    } finally {
      setAdding(false);
    }
  };

  const pathLabel = listing?.path ?? target ?? copy.home;
  const canConfirm = listing !== null && listing.error === undefined && !loading && !adding;
  const visibleDirs = listing?.dirs ?? [];
  const showEmpty =
    listing !== null && listing.error === undefined && !loading && visibleDirs.length === 0;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={close}>
      <Pressable testID="add-project-backdrop" style={styles.pickerBackdrop} onPress={close}>
        <Pressable
          style={[styles.pickerSheet, styles.dialogSheet, styles.dirPickerSheet]}
          accessibilityViewIsModal
          onPress={() => undefined}
        >
          <View style={styles.dialogHeadWrap}>
            <View style={styles.dialogGrabber} />
            <View style={styles.dialogHead}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.dialogTitle}>{copy.addTitle}</Text>
                <Text style={styles.dialogSubtitle}>
                  {copy.addDesc}
                </Text>
              </View>
              <Pressable
                testID="add-project-close"
                accessibilityRole="button"
                accessibilityLabel={m.common.close}
                hitSlop={6}
                disabled={adding}
                style={[styles.dialogCloseButton, adding ? styles.dialogCloseButtonDisabled : null]}
                onPress={close}
              >
                <NavIcon name="x" size={16} color={colors.text2} />
              </Pressable>
            </View>
          </View>
          <View style={styles.dirPickerPathWrap}>
            <NavIcon name="folder" size={14} color={colors.muted} />
            <Text
              testID="add-project-path"
              style={styles.dirPickerPath}
              numberOfLines={2}
              ellipsizeMode="middle"
            >
              {pathLabel}
            </Text>
          </View>
          <ScrollView
            testID="add-project-list"
            style={styles.dialogBody}
            contentContainerStyle={styles.dirPickerList}
            keyboardShouldPersistTaps="handled"
          >
            {listing !== null && listing.parent.length > 0 && (
              <Pressable
                testID="add-project-up"
                accessibilityRole="button"
                style={styles.dirPickerRow}
                onPress={() => void load(listing.parent)}
              >
                <NavIcon name="corner-left-up" size={16} color={colors.text2} />
                <Text style={styles.dirPickerUpText} numberOfLines={1}>
                  {copy.goUp}
                </Text>
              </Pressable>
            )}
            {loading && <LoadingState testID="add-project-loading" label={copy.readingDirectory} />}
            {requestError !== null && (
              <ErrorNotice
                error={requestError}
                testID="add-project-request-error"
                variant="compact"
                onRetry={retry}
              />
            )}
            {listing?.error !== undefined && (
              <ErrorNotice
                error={listing.error}
                testID="add-project-list-error"
                variant="compact"
                onRetry={() => void load(listing.path, true)}
              />
            )}
            {showEmpty && (
              <Text style={styles.dirPickerEmpty}>{copy.noSubdirectories}</Text>
            )}
            {!loading &&
              visibleDirs.map((dir) => (
                <Pressable
                  key={dir.path}
                  testID={`add-project-dir-${dir.name}`}
                  accessibilityRole="button"
                  style={styles.dirPickerRow}
                  onPress={() => void load(dir.path)}
                >
                  <NavIcon name="folder" size={16} color={colors.accent} />
                  <Text style={styles.dirPickerName} numberOfLines={1}>
                    {dir.name}
                  </Text>
                  <NavIcon name="chevron-right" size={16} color={colors.muted} />
                </Pressable>
              ))}
          </ScrollView>
          {addError !== null && (
            <View style={styles.dirPickerErrorWrap}>
              <ErrorNotice error={addError} testID="add-project-error" variant="compact" />
            </View>
          )}
          <View style={styles.dialogFooter}>
            <Pressable
              testID="add-project-cancel"
              accessibilityRole="button"
              disabled={adding}
              style={[
                styles.secondaryButton,
                styles.dialogActionButton,
                adding ? styles.buttonDisabled : null,
              ]}
              onPress={close}
            >
              <Text style={[styles.secondaryText, styles.dialogSecondaryText]}>{m.common.cancel}</Text>
            </Pressable>
            <Pressable
              testID="add-project-confirm"
              accessibilityRole="button"
              disabled={!canConfirm}
              style={[
                styles.button,
                styles.dialogActionButton,
                canConfirm ? null : styles.dialogPrimaryDisabled,
              ]}
              onPress={() => void confirm()}
            >
              <Text
                style={[
                  styles.buttonText,
                  styles.dialogActionText,
                  canConfirm ? null : styles.dialogPrimaryDisabledText,
                ]}
              >
                {adding ? copy.adding : copy.chooseDirectory}
              </Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
