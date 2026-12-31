import { useEffect, useRef } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useMessages } from '../../ui/i18n.js';
import { ErrorNotice } from '../../ui/error-notice.js';
import { useTheme } from '../../ui/theme.js';

export interface QrScanScreenProps {
  busy: boolean;
  error: string | null;
  title?: string;
  hint?: string;
  onScanned(text: string): void;
  onCancel(): void;
}

export function QrScanScreen({
  busy,
  error,
  title,
  hint,
  onScanned,
  onCancel,
}: QrScanScreenProps): React.ReactElement {
  const m = useMessages();
  const titleText = title ?? m.mobile.auth.scanTitle;
  const hintText = hint ?? m.mobile.auth.scanHint;
  const { styles } = useTheme();
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const requested = useRef(false);
  const handled = useRef(false);

  useEffect(() => {
    if (requested.current || permission === null) return;
    if (!permission.granted && permission.canAskAgain) {
      requested.current = true;
      void requestPermission();
    }
  }, [permission, requestPermission]);

  if (permission === null) {
    return (
      <View style={styles.scanPermission} testID="qr-scan-screen">
        <Text style={styles.scanPermissionText}>{m.mobile.auth.checkingCamera}</Text>
        <Pressable
          testID="qr-scan-cancel"
          accessibilityRole="button"
          style={styles.secondaryButton}
          onPress={onCancel}
        >
          <Text style={styles.secondaryText}>{m.common.back}</Text>
        </Pressable>
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <View style={styles.scanPermission} testID="qr-scan-screen">
        <Text style={styles.rowTitle}>{m.mobile.auth.needCamera}</Text>
        <Text style={styles.scanPermissionText}>
          {m.mobile.auth.needCameraDesc}
        </Text>
        {permission.canAskAgain && (
          <Pressable
            testID="qr-scan-request"
            accessibilityRole="button"
            style={styles.button}
            onPress={() => void requestPermission()}
          >
            <Text style={styles.buttonText}>{m.mobile.auth.grantCamera}</Text>
          </Pressable>
        )}
        <Pressable
          testID="qr-scan-settings"
          accessibilityRole="button"
          style={styles.secondaryButton}
          onPress={() => void Linking.openSettings()}
        >
          <Text style={styles.secondaryText}>{m.mobile.auth.openSettings}</Text>
        </Pressable>
        <Pressable
          testID="qr-scan-cancel"
          accessibilityRole="button"
          style={styles.textButton}
          onPress={onCancel}
        >
          <Text style={styles.textButtonLabel}>{m.common.back}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.scanScreen} testID="qr-scan-screen">
      <CameraView
        style={styles.scanCamera}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={({ data }) => {
          if (handled.current) return;
          handled.current = true;
          onScanned(data);
        }}
      />
      <View
        style={[
          styles.scanTop,
          {
            top: insets.top + 8,
            left: insets.left + 16,
            right: insets.right + 16,
          },
        ]}
      >
        <Text style={styles.scanTitle}>{titleText}</Text>
        <Text style={styles.scanHint}>{hintText}</Text>
      </View>
      <View style={styles.scanFrame} />
      <View
        style={[
          styles.scanBottom,
          {
            bottom: insets.bottom + 16,
            left: insets.left + 16,
            right: insets.right + 16,
          },
        ]}
      >
        {busy ? <Text style={styles.scanHint}>{m.mobile.auth.loggingIn}</Text> : null}
        {error !== null && <ErrorNotice error={error} testID="scan-error" />}
        <Pressable
          testID="qr-scan-cancel"
          accessibilityRole="button"
          style={styles.secondaryButton}
          onPress={onCancel}
        >
          <Text style={styles.secondaryText}>{m.common.cancel}</Text>
        </Pressable>
      </View>
    </View>
  );
}
