export type SettingsGroup =
  | 'general'
  | 'user'
  | 'server'
  | 'mobile'
  | 'storage'
  | 'help'
  | 'about';

export interface LoginFlow {
  sessionId: string;
  userCode: string;
  verificationUri: string;
  intervalSeconds: number;
  expiresAt: number;
}

export interface MobileRelayState {
  enabled: boolean;
  connected: boolean;
  authLost: boolean;
  lastError: string;
}

export interface ServerHealthState {
  state: 'idle' | 'checking' | 'online' | 'offline';
  latency?: number;
}

export const OFFLINE_MOBILE_RELAY: MobileRelayState = {
  enabled: false,
  connected: false,
  authLost: false,
  lastError: '',
};
