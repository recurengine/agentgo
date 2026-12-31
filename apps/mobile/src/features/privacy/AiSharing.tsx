import {
  createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode,
} from 'react';
import { Alert, Platform, Pressable, Text, View } from 'react-native';
import type { MobileAiAction, MobileAiRecipient } from '@agentgo/core/mobile';
import { clearAiConsent, loadAiConsent, saveAiConsent } from '../../platform/ai-consent.js';
import type { RelayPort } from '../../platform/relay-provider.js';
import { useMessages } from '../../ui/i18n.js';
import { useTheme } from '../../ui/theme.js';
import { SettingsCard } from '../../ui/kit.js';

export class SharingCancelled extends Error {}

type Guard = { aiRecipientId?: string };
interface Sharing {
  authorize(
    relay: Pick<RelayPort, 'request'>,
    sessionId: string,
    action: MobileAiAction,
    model?: { providerId: string; modelId: string },
  ): Promise<Guard>;
  acknowledged: boolean;
  revoke(): void;
}

const SharingContext = createContext<Sharing | null>(null);

function label(recipient: MobileAiRecipient): string {
  return [recipient.origin, recipient.provider + ' · ' + recipient.model].filter(Boolean).join('\n');
}

function validLabel(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 256 &&
    !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value);
}

function verified(value: unknown): value is MobileAiRecipient {
  const data = value as Partial<MobileAiRecipient> | null;
  return !!data && data.id !== 'idle' && data.id !== undefined && /^[a-f0-9]{64}$/.test(data.id) &&
    data.idle === false && validLabel(data.provider) && validLabel(data.model) &&
    (data.origin === '' || (validLabel(data.origin) && /^https?:\/\/[a-z0-9.:[\]-]+$/i.test(data.origin)));
}

/** Keep one install-wide, revocable acknowledgement in SecureStore. */
export function AiSharingProvider({ children }: { children: ReactNode }): React.ReactElement {
  const copy = useMessages().mobile.privacy;
  const scope = useMemo(() => ({
    active: true, pending: false, generation: 0, acknowledged: false,
    loaded: null as Promise<void> | null, write: null as Promise<void> | null,
  }), []);
  const [acknowledged, setAcknowledged] = useState(false);
  const persist = useCallback((operation: () => Promise<void>) => {
    scope.write = (scope.write ?? Promise.resolve()).then(operation, operation)
      .catch(() => undefined);
  }, [scope]);
  useLayoutEffect(() => {
    scope.active = true;
    const generation = scope.generation;
    scope.loaded = loadAiConsent()
      .then((value) => {
        if (scope.active && scope.generation === generation && value) {
          scope.acknowledged = true;
          setAcknowledged(true);
        }
      })
      .catch(() => undefined);
    return () => {
      scope.active = false;
      scope.generation++;
    };
  }, [scope]);

  const revoke = useCallback(() => {
    scope.generation++;
    scope.acknowledged = false;
    setAcknowledged(false);
    persist(() => clearAiConsent());
  }, [persist, scope]);

  const authorize = useCallback<Sharing['authorize']>(async (relay, sessionId, action, model) => {
    if (Platform.OS !== 'ios') return {};
    await scope.loaded;
    if (!scope.active || scope.pending) throw new SharingCancelled(copy.aiCancelled);
    const generation = scope.generation;
    const checkScope = (): void => {
      if (!scope.active || generation !== scope.generation) throw new SharingCancelled(copy.aiCancelled);
    };
    scope.pending = true;
    try {
      const switching = action === 'set_session_model' || action === 'set_session_mode';
      const recipient = await relay.request('get_ai_recipient', {
        sessionId, ...(switching ? { switching: true } : {}), ...(model ? { model } : {}),
      }).catch(() => null);
      checkScope();
      if (switching && (recipient as MobileAiRecipient | null)?.idle === true &&
          (recipient as MobileAiRecipient).id === 'idle') return { aiRecipientId: 'idle' };
      if (!verified(recipient)) throw new Error(copy.aiUnavailable);
      if (!scope.acknowledged) {
        const prompt = [
          label(recipient), copy.aiData, recipient.origin ? copy.aiGateway : copy.aiNative, copy.aiDuration,
        ].join('\n\n');
        const accepted = await new Promise<boolean>((resolve) => {
          Alert.alert(copy.aiTitle, prompt, [
            { text: copy.aiReject, style: 'cancel', onPress: () => resolve(false) },
            { text: copy.aiAllow, onPress: () => resolve(true) },
          ], { cancelable: true, onDismiss: () => resolve(false) });
        });
        checkScope();
        if (!accepted) throw new SharingCancelled(copy.aiCancelled);
        scope.acknowledged = true;
        setAcknowledged(true);
        persist(() => saveAiConsent());
      }
      return { aiRecipientId: recipient.id };
    } finally {
      scope.pending = false;
    }
  }, [copy, persist, scope]);

  return (
    <SharingContext.Provider value={{ authorize, acknowledged, revoke }}>
      {children}
    </SharingContext.Provider>
  );
}

export function useAiSharing(): Sharing {
  const sharing = useContext(SharingContext);
  const copy = useMessages().mobile.privacy;
  return sharing ?? {
    authorize: async () => { throw new Error(copy.aiUnavailable); },
    acknowledged: false, revoke: () => {},
  };
}

export function AiSharingControls(): React.ReactElement | null {
  const { styles, colors } = useTheme();
  const copy = useMessages().mobile.privacy;
  const { acknowledged, revoke } = useAiSharing();
  if (Platform.OS !== 'ios') return null;
  return (
    <SettingsCard>
      <View style={[styles.settingRow, styles.settingRowLast]}>
        <View style={styles.settingMain}>
          <Text style={styles.settingLabel}>{copy.aiGrant}</Text>
          <Text style={styles.settingDesc} testID="ai-consent-status">
            {acknowledged ? copy.aiGranted : copy.aiNone}
          </Text>
          {acknowledged && <>
            <Text style={styles.settingDesc}>{copy.aiRevokeHelp}</Text>
            <Pressable
              accessibilityRole="button" onPress={revoke} testID="ai-revoke"
              style={{ minHeight: 44, justifyContent: 'center' }}
            >
              <Text style={{ color: colors.accent }}>{copy.aiRevoke}</Text>
            </Pressable>
          </>}
        </View>
      </View>
    </SettingsCard>
  );
}
