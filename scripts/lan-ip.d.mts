export interface LanInterfaceInfo {
  address: string;
  family: string | number;
  internal: boolean;
}

export function isIPv4(value: unknown): boolean;

export function pickLanIPv4(
  interfaces: Record<string, ReadonlyArray<LanInterfaceInfo> | undefined> | undefined,
): string;

export function resolveLanIp(options?: {
  env?: Record<string, string | undefined>;
  interfaces?: Record<string, ReadonlyArray<LanInterfaceInfo> | undefined>;
}): string;
