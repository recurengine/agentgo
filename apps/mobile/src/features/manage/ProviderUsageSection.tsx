import { Text, View } from 'react-native';
import { fillTemplate } from '@agentgo/i18n';
import {
  formatUsageAmount,
  formatUsageFetchedAt,
  formatUsageMoney,
  formatUsagePercent,
  formatUsageReason,
  formatUsageResetTime,
  usageRemainingPercent,
  usageWindowLabel,
} from '@agentgo/i18n';
import type { MobileProviderUsage } from '@agentgo/core/mobile';
import { useLanguage, useMessages } from '../../ui/i18n.js';
import { SettingsCard, Tag } from '../../ui/kit.js';
import { useTheme } from '../../ui/theme.js';

export interface ProviderUsageSectionProps {
  usage: MobileProviderUsage | undefined;
  loading: boolean;
}

/** 供应商详情的「余额与额度」内容；unsupported 由调用方隐藏整块。 */
export function ProviderUsageSection({
  usage,
  loading,
}: ProviderUsageSectionProps): React.ReactElement | null {
  const m = useMessages();
  const language = useLanguage();
  const copy = m.mobile.manage.usage;
  const { styles } = useTheme();

  if (usage === undefined) {
    return (
      <SettingsCard>
        <View style={styles.settingRow} testID="provider-usage-section">
          <Text style={styles.muted}>{loading ? copy.querying : copy.noUsage}</Text>
        </View>
      </SettingsCard>
    );
  }

  if (usage.state === 'unsupported') return null;

  if (usage.state === 'unavailable') {
    return (
      <SettingsCard>
        <View style={styles.settingRow} testID="provider-usage-section">
          <View style={styles.usageCallout}>
            <Text style={styles.usageCalloutText}>
              {fillTemplate(copy.unavailable, {
                reason: formatUsageReason(usage.reason, copy.reasons),
              })}
            </Text>
          </View>
        </View>
      </SettingsCard>
    );
  }

  return (
    <SettingsCard>
      <View testID="provider-usage-section">
        {usage.stale && (
          <View style={styles.settingRow}>
            <View style={styles.usageCallout}>
              <Text style={styles.usageCalloutText}>
                {fillTemplate(copy.stale, {
                  reason: formatUsageReason(usage.staleReason, copy.reasons),
                  time: formatUsageFetchedAt(usage.fetchedAt, language),
                })}
              </Text>
            </View>
          </View>
        )}
        {usage.planName.length > 0 && (
          <View style={styles.settingRow}>
            <View style={styles.usageRowHead}>
              <Text style={styles.settingLabel}>{copy.plan}</Text>
              <Tag>{usage.planName}</Tag>
            </View>
          </View>
        )}
        {usage.amounts.map((amount) => {
          const details = [
            amount.granted.length > 0
              ? fillTemplate(copy.granted, {
                  amount: formatUsageMoney(amount.granted, amount.unit, language),
                })
              : '',
            amount.toppedUp.length > 0
              ? fillTemplate(copy.toppedUp, {
                  amount: formatUsageMoney(amount.toppedUp, amount.unit, language),
                })
              : '',
            amount.used.length > 0
              ? fillTemplate(copy.used, {
                  amount: formatUsageMoney(amount.used, amount.unit, language),
                })
              : '',
          ].filter((item) => item.length > 0);
          return (
            <View
              key={amount.id}
              style={styles.settingRow}
              testID={`usage-amount-${amount.id}`}
            >
              <View style={styles.usageRowHead}>
                <Text style={styles.settingLabel}>{amount.label}</Text>
                <Text style={styles.usageAmount}>
                  {formatUsageAmount(amount, language)}
                </Text>
              </View>
              {details.length > 0 && (
                <Text style={styles.settingDesc}>{details.join(' · ')}</Text>
              )}
            </View>
          );
        })}
        {usage.windows.map((window) => {
          const remaining = usageRemainingPercent(window);
          const isEmpty = remaining <= 0;
          return (
            <View
              key={window.id}
              style={styles.settingRow}
              testID={`usage-window-${window.id}`}
            >
              <View style={styles.usageRowHead}>
                <View style={styles.usageLabelRow}>
                  <Text style={styles.settingLabel}>
                    {usageWindowLabel(window)}
                  </Text>
                  {window.status === 'rate_limited' && (
                    <Tag tone="warn">{copy.rateLimited}</Tag>
                  )}
                </View>
                <Text
                  style={[
                    styles.usagePercent,
                    isEmpty ? styles.usagePercentDanger : null,
                  ]}
                >
                  {isEmpty
                    ? copy.usedUp
                    : fillTemplate(copy.remainingPercent, {
                        percent: formatUsagePercent(remaining),
                      })}
                </Text>
              </View>
              <View style={styles.usageBar} accessible={false}>
                <View
                  style={[
                    styles.usageBarFill,
                    isEmpty
                      ? styles.usageBarFillDanger
                      : remaining <= 20
                        ? styles.usageBarFillWarn
                        : null,
                    { width: `${remaining}%` as `${number}%` },
                  ]}
                />
              </View>
              {window.resetsAt > 0 && (
                <Text style={styles.settingDesc}>
                  {formatUsageResetTime(window.resetsAt, language, copy)}
                </Text>
              )}
            </View>
          );
        })}
        {usage.amounts.length === 0 && usage.windows.length === 0 && (
          <View style={styles.settingRow}>
            <Text style={styles.muted}>{copy.noUsageData}</Text>
          </View>
        )}
        {usage.fetchedAt > 0 && (
          <View style={styles.usageFootnoteRow}>
            <Text style={styles.usageFootnote}>
              {fillTemplate(copy.updatedAt, {
                time: formatUsageFetchedAt(usage.fetchedAt, language),
              })}
            </Text>
          </View>
        )}
      </View>
    </SettingsCard>
  );
}
