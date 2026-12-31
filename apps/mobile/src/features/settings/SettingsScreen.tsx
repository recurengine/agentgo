import { useState } from 'react';
import { Image, Modal, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import appIcon from '../../../assets/icon.png';
import type { LanguagePreference } from '@agentgo/i18n';
import { useMessages } from '../../ui/i18n.js';
import { PREVIEW_CACHE_DEFAULT_MAX_BYTES } from '@agentgo/core/mobile';
import {
  aboutVersion,
  formatBuildTime,
  formatGitVersion,
  getBuildInfo,
  type BuildInfo,
} from '../../build-info.js';
import type { SettingsSection } from '../../navigation.js';
import type { MobileComputer } from '../../platform/storage.js';
import type { MobileRelayClient, MobileRelayOptions } from '../../platform/relay.js';
import { useTheme } from '../../ui/theme.js';
import type { ThemePreference } from '../../platform/preferences.js';
import { SettingRow, SettingsCard, Switch, Tag } from '../../ui/kit.js';
import { NavIcon } from '../../ui/icons.js';
import { ComputersPanel } from '../computers/ComputersPanel.js';
import { PullToRefreshScrollView } from '../../ui/pull-to-refresh.js';
import { HelpFeedbackSection } from './HelpFeedbackSection.js';
import type { RelayOptions } from '../../platform/use-relay.js';
import { PreviewCacheSettings } from './PreviewCacheSettings.js';
import { StorageSettings } from './StorageSettings.js';
import { AiSharingControls } from '../privacy/AiSharing.js';
import { PolicyLinks } from '../privacy/PolicyLinks.js';
import { UpdateSettingsSection } from '../updates/UpdateSettingsSection.js';

export interface SettingsScreenProps {
  section: SettingsSection;
  email: string | null;
  theme?: ThemePreference;
  onThemeChange?(theme: ThemePreference): void;
  language?: LanguagePreference;
  onLanguageChange?(language: LanguagePreference): void;
  onLogout(): void;
  computers?: MobileComputer[] | undefined;
  activeComputerId?: string | undefined;
  computersError?: string | null | undefined;
  computersRefreshing?: boolean | undefined;
  onSelectComputer?: ((computer: MobileComputer) => void) | undefined;
  onRefreshComputers?: (() => void) | undefined;
  relayOptions?: RelayOptions | null | undefined;
  createRelay?: ((options: MobileRelayOptions) => MobileRelayClient) | undefined;
  previewCacheMaxBytes?: number | undefined;
  onPreviewCacheMaxBytesChange?: ((maxBytes: number) => void) | undefined;
  showToolCallBlocks?: boolean | undefined;
  onShowToolCallBlocksChange?: ((value: boolean) => void) | undefined;
  /** 测试注入；缺省读取构建时内联的元数据。 */
  buildInfo?: BuildInfo | null;
}

export function SettingsScreen({
  section,
  email,
  theme = 'system',
  onThemeChange,
  language = 'system',
  onLanguageChange,
  onLogout,
  computers = [],
  activeComputerId,
  computersError = null,
  computersRefreshing = false,
  onSelectComputer,
  onRefreshComputers,
  relayOptions,
  createRelay,
  previewCacheMaxBytes = PREVIEW_CACHE_DEFAULT_MAX_BYTES,
  onPreviewCacheMaxBytesChange,
  showToolCallBlocks = false,
  onShowToolCallBlocksChange,
  buildInfo: injectedBuildInfo,
}: SettingsScreenProps): React.ReactElement {
  const { styles, colors } = useTheme();
  const m = useMessages();
  const sCopy = m.mobile.settings;
  const g = sCopy.general;
  const u = sCopy.user;
  const about = sCopy.about;
  const [logoutConfirming, setLogoutConfirming] = useState(false);
  const buildInfo = injectedBuildInfo === undefined ? getBuildInfo() : injectedBuildInfo;
  const version = aboutVersion(buildInfo);
  const activeComputerName = computers.find(
    (computer) => computer.id === activeComputerId,
  )?.name;

  const content = (
    <View testID={`settings-group-${section}`}>
      {section === 'general' && (
        <>
          <View style={styles.settingsBlock}>
            <Text style={styles.settingsSectionLabel}>{g.appearance}</Text>
            <SettingsCard>
              <View style={styles.settingRow}>
                <View style={styles.settingMain}>
                  <Text style={styles.settingLabel}>{g.theme}</Text>
                  <Text style={styles.settingDesc}>{g.themeDesc}</Text>
                </View>
                <View style={styles.inlineSegmented}>
                  {(
                    [
                      ['system', g.themeSystem],
                      ['light', g.themeLight],
                      ['dark', g.themeDark],
                    ] as const
                  ).map(([key, label]) => {
                    const active = theme === key;
                    return (
                      <Pressable
                        key={key}
                        testID={`theme-${key}`}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        style={[
                          styles.inlineSegment,
                          active ? styles.inlineSegmentActive : null,
                        ]}
                        onPress={() => onThemeChange?.(key)}
                      >
                        <Text
                          style={[
                            styles.inlineSegmentText,
                            active ? styles.inlineSegmentTextActive : null,
                          ]}
                        >
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
              <View style={[styles.settingRow, styles.settingRowLast]}>
                <View style={styles.settingMain}>
                  <Text style={styles.settingLabel}>{m.common.language}</Text>
                  <Text style={styles.settingDesc}>
                    {m.mobile.settings.general.languageDesc}
                  </Text>
                </View>
                <View style={styles.inlineSegmented}>
                  {(
                    [
                      ['system', m.common.languageSystem],
                      ['zh-CN', m.common.languageZh],
                      ['en', m.common.languageEn],
                    ] as const
                  ).map(([key, label]) => {
                    const active = language === key;
                    return (
                      <Pressable
                        key={key}
                        testID={`language-${key}`}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        style={[
                          styles.inlineSegment,
                          active ? styles.inlineSegmentActive : null,
                        ]}
                        onPress={() => onLanguageChange?.(key)}
                      >
                        <Text
                          style={[
                            styles.inlineSegmentText,
                            active ? styles.inlineSegmentTextActive : null,
                          ]}
                        >
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            </SettingsCard>
          </View>
          <View style={styles.settingsBlock}>
            <Text style={styles.settingsSectionLabel}>{g.sessionSection}</Text>
            <SettingsCard>
              <View style={[styles.settingRow, styles.settingRowLast]}>
                <View style={styles.settingMain}>
                  <Text style={styles.settingLabel}>{g.showToolCallBlocks}</Text>
                  <Text style={styles.settingDesc}>
                    {g.showToolCallBlocksDesc}
                  </Text>
                </View>
                <View style={styles.settingControl}>
                  <Switch
                    value={showToolCallBlocks}
                    onPress={() =>
                      onShowToolCallBlocksChange?.(!showToolCallBlocks)
                    }
                    testID="show-tool-call-blocks-toggle"
                  />
                </View>
              </View>
            </SettingsCard>
          </View>
        </>
      )}
      {section === 'privacy' && (
        <View style={styles.settingsBlock}>
          <PolicyLinks />
          <AiSharingControls />
        </View>
      )}
      {section === 'user' && (
        <View style={styles.settingsBlock}>
          <Text style={styles.settingsSectionLabel}>{u.accountSection}</Text>
          <SettingsCard>
            <View style={styles.settingRow}>
              <View style={styles.settingMain}>
                <Text style={styles.settingLabel}>{u.signedInAccount}</Text>
                <Text testID="settings-email" style={styles.settingDesc}>
                  {email ?? u.signedOut}
                </Text>
              </View>
              <View style={styles.settingControl}>
                <Tag tone={email === null ? 'default' : 'accent'}>
                  {email === null ? u.signedOut : u.signedIn}
                </Tag>
              </View>
            </View>
            <Pressable
              testID="logout"
              accessibilityRole="button"
              style={[styles.settingRow, styles.settingRowLast]}
              onPress={() => setLogoutConfirming(true)}
            >
              <View style={styles.settingMain}>
                <Text style={styles.settingLabel}>{u.logout}</Text>
                <Text style={styles.settingDesc}>{u.logoutDesc}</Text>
              </View>
              <NavIcon name="log-out" size={16} color={colors.muted} />
            </Pressable>
          </SettingsCard>
        </View>
      )}
      {section === 'computer' && (
        <View style={styles.settingsBlock}>
          <ComputersPanel
            computers={computers}
            error={computersError}
            activeComputerId={activeComputerId}
            onSelect={(computer) => onSelectComputer?.(computer)}
            onRefresh={() => onRefreshComputers?.()}
          />
        </View>
      )}
      {section === 'storage' && (
        <>
          <PreviewCacheSettings
            maxBytes={previewCacheMaxBytes}
            onChange={(maxBytes) => onPreviewCacheMaxBytesChange?.(maxBytes)}
          />
          <StorageSettings
            key={activeComputerId ?? 'none'}
            relayOptions={relayOptions ?? null}
            {...(createRelay === undefined ? {} : { createRelay })}
            {...(activeComputerName === undefined
              ? {}
              : { computerName: activeComputerName })}
          />
        </>
      )}
      {section === 'help' && <HelpFeedbackSection version={version} />}
      {section === 'about' && (
        <View style={styles.settingsBlock}>
          <Text style={styles.settingsSectionLabel}>{about.versionSection}</Text>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 11,
              padding: 14,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface,
            }}
          >
            <Image
              testID="settings-app-icon"
              source={appIcon}
              style={{ width: 38, height: 38, borderRadius: 10 }}
            />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 14, fontWeight: '700', color: colors.text }}>agentgo</Text>
              <Text style={{ fontSize: 10, color: colors.muted, marginTop: 1 }}>
                {about.versionTagline}
              </Text>
            </View>
            <Tag testID="settings-about-version">v{version}</Tag>
          </View>
          <Text style={styles.settingsSectionLabel}>{about.buildSection}</Text>
          <SettingsCard>
            <SettingRow
              label={about.version}
              desc={`agentgo ${version}`}
              testID="settings-about-version-row"
            >
              <Tag tone="ok">{about.stable}</Tag>
            </SettingRow>
            <SettingRow
              label={about.gitVersion}
              desc={formatGitVersion(buildInfo, m.common.buildInfo)}
              testID="settings-about-commit"
            >
              <Tag>Git</Tag>
            </SettingRow>
            <SettingRow
              label={about.buildTime}
              desc={formatBuildTime(buildInfo, m.common.buildInfo)}
              last
              testID="settings-about-build-time"
            >
              <Tag>{about.buildTag}</Tag>
            </SettingRow>
          </SettingsCard>
          {Platform.OS !== 'ios' && <UpdateSettingsSection />}
        </View>
      )}
    </View>
  );

  return (
    <View style={styles.screen} testID="settings-screen">
      {section === 'computer' ? (
        <PullToRefreshScrollView
          contentContainerStyle={styles.settingsWrap}
          refreshing={computersRefreshing}
          onRefresh={() => onRefreshComputers?.()}
          refreshTestID="computers-refresh"
        >
          {content}
        </PullToRefreshScrollView>
      ) : (
        <ScrollView contentContainerStyle={styles.settingsWrap}>{content}</ScrollView>
      )}
      <Modal
        visible={logoutConfirming}
        transparent
        animationType="fade"
        onRequestClose={() => setLogoutConfirming(false)}
      >
        <Pressable
          testID="logout-dialog-backdrop"
          style={styles.pickerBackdrop}
          onPress={() => setLogoutConfirming(false)}
        >
          <Pressable style={styles.pickerSheet} onPress={() => undefined}>
            <Text style={styles.pickerTitle}>{u.logoutConfirmTitle}</Text>
            <Text style={styles.settingDesc}>
              {u.logoutConfirmDesc}
            </Text>
            <Pressable
              testID="logout-confirm"
              accessibilityRole="button"
              style={styles.dangerButton}
              onPress={() => {
                setLogoutConfirming(false);
                onLogout();
              }}
            >
              <Text style={styles.dangerButtonText}>{u.logout}</Text>
            </Pressable>
            <Pressable
              testID="logout-cancel"
              accessibilityRole="button"
              style={styles.secondaryButton}
              onPress={() => setLogoutConfirming(false)}
            >
              <Text style={styles.secondaryText}>{m.common.cancel}</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}
