import { useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as MailComposer from 'expo-mail-composer';
import * as Sharing from 'expo-sharing';
import { fillTemplate } from '@agentgo/i18n';
import {
  appLog,
  deleteFeedbackLog,
  exportFeedbackLog,
  type ExportedLogBundle,
} from '../../platform/logging/index.js';
import { SUPPORT_EMAIL } from '../../platform/support.js';
import { useLanguage, useMessages } from '../../ui/i18n.js';
import { SettingsCard } from '../../ui/kit.js';
import { useTheme } from '../../ui/theme.js';

type FeedbackStatus =
  | 'idle'
  | 'opened'
  | 'unavailable'
  | 'failed'
  | 'shared'
  | 'shareFailed'
  | 'shareUnavailable';
type BusyAction = 'mail' | 'share' | null;

export interface HelpFeedbackSectionProps {
  version: string;
  isMailAvailable?: typeof MailComposer.isAvailableAsync;
  composeMail?: typeof MailComposer.composeAsync;
  exportLog?: () => Promise<ExportedLogBundle>;
  deleteLog?: (uri: string) => void;
  isShareAvailable?: typeof Sharing.isAvailableAsync;
  shareFile?: typeof Sharing.shareAsync;
}

export function HelpFeedbackSection({
  version,
  isMailAvailable = MailComposer.isAvailableAsync,
  composeMail = MailComposer.composeAsync,
  exportLog = exportFeedbackLog,
  deleteLog = deleteFeedbackLog,
  isShareAvailable = Sharing.isAvailableAsync,
  shareFile = Sharing.shareAsync,
}: HelpFeedbackSectionProps): React.ReactElement {
  const m = useMessages();
  const language = useLanguage();
  const copy = m.mobile.settings.help;
  const { styles } = useTheme();
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const busy = busyAction !== null;
  const [status, setStatus] = useState<FeedbackStatus>('idle');
  const [copied, setCopied] = useState(false);

  const copyEmail = async (): Promise<void> => {
    try {
      await Clipboard.setStringAsync(SUPPORT_EMAIL);
      setCopied(true);
    } catch {
      // Clipboard is best effort; the address is still visible on screen.
    }
  };

  const cleanupBundle = (uri: string): void => {
    // iOS resolves after the composer/share sheet closes; Android returns when
    // the intent is launched, so give the target app time to read the file.
    if (Platform.OS === 'ios') deleteLog(uri);
    else setTimeout(() => deleteLog(uri), 60_000);
  };

  const send = async (): Promise<void> => {
    if (busy) return;
    setBusyAction('mail');
    setStatus('idle');
    setCopied(false);
    let bundle: ExportedLogBundle | null = null;
    try {
      if (!(await isMailAvailable())) {
        setStatus('unavailable');
        return;
      }
      try {
        bundle = await exportLog();
      } catch {
        bundle = null;
      }
      const platform = `${Platform.OS} ${String(Platform.Version)}`;
      const result = await composeMail({
        recipients: [SUPPORT_EMAIL],
        subject: copy.subject,
        body: fillTemplate(copy.body, {
          version,
          platform,
          language,
        }),
        ...(bundle === null ? {} : { attachments: [bundle.uri] }),
      });
      if (result.status === MailComposer.MailComposerStatus.CANCELLED) {
        setStatus('idle');
      } else {
        appLog.info('feedback_mail_opened', { attached: bundle !== null });
        setStatus('opened');
      }
    } catch (error) {
      appLog.warn('feedback_mail_failed', { error });
      setStatus('failed');
    } finally {
      if (bundle !== null) cleanupBundle(bundle.uri);
      setBusyAction(null);
    }
  };

  const shareLogs = async (): Promise<void> => {
    if (busy) return;
    setBusyAction('share');
    setStatus('idle');
    setCopied(false);
    let bundle: ExportedLogBundle | null = null;
    try {
      if (!(await isShareAvailable())) {
        setStatus('shareUnavailable');
        return;
      }
      try {
        bundle = await exportLog();
      } catch {
        bundle = null;
      }
      if (bundle === null) {
        setStatus('shareFailed');
        return;
      }
      await shareFile(bundle.uri, {
        mimeType: 'text/plain',
        dialogTitle: copy.shareTitle,
        UTI: 'public.plain-text',
      });
      appLog.info('feedback_logs_shared');
      setStatus('shared');
    } catch (error) {
      appLog.warn('feedback_share_failed', { error });
      setStatus('shareFailed');
    } finally {
      if (bundle !== null) cleanupBundle(bundle.uri);
      setBusyAction(null);
    }
  };

  return (
    <View style={styles.settingsBlock} testID="help-feedback-section">
      <Text style={styles.settingsSectionLabel}>{m.mobile.settings.list.help.title}</Text>
      <SettingsCard>
        <View style={styles.settingRow}>
          <Text style={styles.settingDesc}>{copy.intro}</Text>
        </View>
        <View style={styles.detailRow}>
          <Text style={styles.detailLabel}>{copy.recipient}</Text>
          <View style={styles.detailControl}>
            <Text style={styles.detailValue}>{SUPPORT_EMAIL}</Text>
          </View>
        </View>
        <View style={[styles.settingRow, styles.settingRowLast]}>
          <Text style={styles.settingDesc}>{copy.privacy}</Text>
          <Text style={styles.settingDesc}>{copy.attachHint}</Text>
        </View>
      </SettingsCard>
      <View style={styles.helpActions}>
        <Pressable
          testID="help-send-mail"
          accessibilityRole="button"
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          style={[styles.button, busy ? styles.buttonDisabled : null]}
          onPress={() => void send()}
        >
          <Text style={styles.buttonText}>{busyAction === 'mail' ? copy.sending : copy.send}</Text>
        </Pressable>
        <Pressable
          testID="help-share-logs"
          accessibilityRole="button"
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          style={[styles.secondaryButton, busy ? styles.buttonDisabled : null]}
          onPress={() => void shareLogs()}
        >
          <Text style={styles.secondaryText}>
            {busyAction === 'share' ? copy.sharing : copy.share}
          </Text>
        </Pressable>
        {status === 'opened' && <Text style={styles.settingDesc}>{copy.opened}</Text>}
        {status === 'failed' && <Text style={styles.settingDesc}>{copy.failed}</Text>}
        {status === 'shared' && <Text style={styles.settingDesc}>{copy.shared}</Text>}
        {status === 'shareFailed' && <Text style={styles.settingDesc}>{copy.shareFailed}</Text>}
        {status === 'shareUnavailable' && (
          <Text style={styles.settingDesc}>{copy.shareUnavailable}</Text>
        )}
        {status === 'unavailable' && (
          <View>
            <Text style={styles.settingDesc}>
              {fillTemplate(copy.unavailable, { email: SUPPORT_EMAIL })}
            </Text>
            <Pressable
              testID="help-copy-email"
              accessibilityRole="button"
              style={styles.textButton}
              onPress={() => void copyEmail()}
            >
              <Text style={styles.textButtonLabel}>
                {copied ? copy.copied : copy.copyAddress}
              </Text>
            </Pressable>
          </View>
        )}
      </View>
    </View>
  );
}
