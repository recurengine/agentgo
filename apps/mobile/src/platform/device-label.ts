import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

/** expo-device 暴露的原生常量；原生模块不存在时为 null。 */
interface ExpoDeviceConstants {
  modelName?: string | null;
  deviceName?: string | null;
  osVersion?: string | null;
}

function nonEmpty(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed.length > 0 ? trimmed : null;
}

function platformName(): string {
  if (Platform.OS === 'ios') return 'iOS';
  if (Platform.OS === 'android') return 'Android';
  return Platform.OS;
}

function osVersionOf(device: ExpoDeviceConstants | null): string {
  return nonEmpty(device?.osVersion) ?? String(Platform.Version);
}

/** 操作系统版本：优先 expo-device 的 `osVersion`，缺失时回退 `Platform.Version`。 */
export function mobileOsVersion(): string {
  return osVersionOf(requireOptionalNativeModule<ExpoDeviceConstants>('ExpoDevice'));
}

/**
 * 上报给桌面端展示的设备名称：机型 + 系统版本，例如「iPhone 17 Pro · iOS 26.2」。
 *
 * 机型优先取 expo-device 的 `modelName`（iOS 上 `UIDevice.name` 未申请
 * entitlement 时只会返回通用「iPhone」，无法区分同型号设备）。使用
 * `requireOptionalNativeModule` 而不是直接导入 expo-device：旧安装包没有该
 * 原生模块时返回 null 并回退为平台信息，Metro 热更新不得让旧包崩溃。
 */
export function mobileDeviceLabel(): string {
  const nativeDevice = requireOptionalNativeModule<ExpoDeviceConstants>('ExpoDevice');
  const model =
    nonEmpty(nativeDevice?.modelName) ??
    nonEmpty(nativeDevice?.deviceName) ??
    (Platform.OS === 'ios' ? 'iPhone' : platformName());
  return `${model} · ${platformName()} ${osVersionOf(nativeDevice)}`;
}
