import { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { fillTemplate } from '@agentgo/i18n';
import { useLanguage, useMessages } from './i18n.js';
import { describeError, errorLabels, isErrorInfo, type ErrorInfo } from '../platform/errors.js';
import { NavIcon } from './icons.js';
import { useTheme } from './theme.js';

export interface ErrorNoticeProps {
  /** string / Error / ErrorInfo / null; null renders nothing. */
  error: unknown;
  variant?: 'banner' | 'inline' | 'compact';
  onRetry?: () => void;
  retrying?: boolean;
  retryLabel?: string;
  serverUrl?: string;
  /** Attached to the summary Text to keep existing testIDs stable. */
  testID?: string;
  defaultExpanded?: boolean;
}

/**
 * Shared mobile error surface: readable summary, optional hint and retry, plus
 * an expandable/copyable diagnostic detail for specs' "可诊断错误" requirement.
 */
export function ErrorNotice({
  error,
  variant = 'inline',
  onRetry,
  retrying = false,
  retryLabel,
  serverUrl,
  testID,
  defaultExpanded = false,
}: ErrorNoticeProps): React.ReactElement | null {
  const { styles, colors } = useTheme();
  const m = useMessages();
  const language = useLanguage();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [copied, setCopied] = useState(false);

  const info = useMemo<ErrorInfo | null>(() => {
    if (error === null || error === undefined) return null;
    if (isErrorInfo(error)) return error;
    return describeError(
      error,
      serverUrl === undefined ? {} : { serverUrl },
      errorLabels(m, language),
    );
  }, [error, serverUrl, m, language]);

  if (info === null) return null;

  const warn =
    info.kind === 'connection' || info.kind === 'desktop' || info.kind === 'timeout';
  const tone = warn ? styles.errorNoticeWarn : styles.errorNoticeDanger;
  const titleTone = warn ? styles.errorNoticeTitleWarn : styles.errorNoticeTitleDanger;
  const linkTone = warn ? styles.errorNoticeLinkWarn : styles.errorNoticeLinkDanger;
  const hasDetail = info.detail !== undefined || info.code !== undefined;
  const detailText = info.detail ?? '';
  const showCodeLine =
    info.code !== undefined &&
    !detailText.includes(
      fillTemplate(m.errors.detail.code, { value: info.code ?? '' }),
    );
  const diagnostic = [
    `[${info.title}]`,
    fillTemplate(m.errors.detail.kind, { value: info.kind }),
    ...(info.code === undefined
      ? []
      : [fillTemplate(m.errors.detail.code, { value: info.code ?? '' })]),
    ...(info.detail === undefined ? [] : [info.detail]),
  ].join('\n');

  const copyDetail = (): void => {
    void Clipboard.setStringAsync(diagnostic)
      .then(() => setCopied(true))
      .catch(() => undefined);
  };

  const compact = variant === 'compact';

  return (
    <View
      {...(testID === undefined ? {} : { testID: `${testID}-notice` })}
      style={[
        styles.errorNotice,
        variant === 'banner'
          ? styles.errorNoticeBanner
          : compact
            ? styles.errorNoticeCompact
            : styles.errorNoticeInline,
        tone,
      ]}
      accessibilityRole="alert"
    >
      <View style={styles.errorNoticeHeader}>
        <NavIcon
          name={warn ? 'alert-triangle' : 'alert-circle'}
          size={15}
          color={warn ? colors.warn : colors.danger}
        />
        <Text
          {...(testID === undefined ? {} : { testID })}
          style={[styles.errorNoticeTitle, titleTone]}
          numberOfLines={compact ? 2 : undefined}
        >
          {info.title}
        </Text>
        {info.retryable && onRetry !== undefined && (
          <Pressable
            testID={testID === undefined ? undefined : `${testID}-retry`}
            accessibilityRole="button"
            accessibilityState={{ disabled: retrying }}
            disabled={retrying}
            hitSlop={6}
            style={retrying ? styles.errorNoticeRetryDisabled : undefined}
            onPress={onRetry}
          >
            <Text style={[styles.errorNoticeRetryText, linkTone]}>
              {retrying ? m.errors.retrying : (retryLabel ?? m.errors.retry)}
            </Text>
          </Pressable>
        )}
      </View>
      {!compact && info.hint !== undefined && (
        <Text style={styles.errorNoticeHint}>{info.hint}</Text>
      )}
      {hasDetail && (
        <View style={styles.errorNoticeActions}>
          <Pressable
            testID={testID === undefined ? undefined : `${testID}-details`}
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            hitSlop={6}
            onPress={() => setExpanded((value) => !value)}
          >
            <Text style={[styles.errorNoticeLink, linkTone]}>
              {expanded ? m.errors.hideDetails : m.errors.details}
            </Text>
          </Pressable>
        </View>
      )}
      {expanded && hasDetail && (
        <View style={styles.errorNoticeDetail}>
          {detailText.length > 0 && (
            <Text
              {...(testID === undefined ? {} : { testID: `${testID}-detail` })}
              style={styles.errorNoticeDetailText}
              selectable
            >
              {detailText}
            </Text>
          )}
          {showCodeLine && (
            <Text style={styles.errorNoticeDetailMeta}>{fillTemplate(m.errors.detail.code, { value: info.code ?? '' })}</Text>
          )}
          <Pressable
            testID={testID === undefined ? undefined : `${testID}-copy`}
            accessibilityRole="button"
            hitSlop={6}
            style={styles.errorNoticeCopy}
            onPress={copyDetail}
          >
            <Text style={[styles.errorNoticeLink, linkTone]}>
              {copied ? m.errors.copied : m.errors.copyDiagnostics}
            </Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}
