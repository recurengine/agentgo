/**
 * OAuth device-flow descriptors for provider presets that authenticate with a
 * subscription token instead of a static API key. Client IDs and endpoints are
 * public client metadata, not secrets.
 */
export type PresetOAuthProvider = 'github-copilot' | 'xai-oauth';

export interface PresetOAuthConfig {
  provider: PresetOAuthProvider;
  deviceAuthorizationUrl: string;
  tokenUrl: string;
  clientId: string;
  scopes: readonly string[];
  userAgent: string;
}

const OAUTH_CONFIGS: Record<PresetOAuthProvider, PresetOAuthConfig> = {
  'github-copilot': {
    provider: 'github-copilot',
    deviceAuthorizationUrl: 'https://github.com/login/device/code',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    clientId: 'Iv1.b507a08c87ecfe98',
    scopes: ['read:user'],
    userAgent: 'agentgo/1.0',
  },
  'xai-oauth': {
    provider: 'xai-oauth',
    deviceAuthorizationUrl: 'https://auth.x.ai/oauth2/device/code',
    tokenUrl: 'https://auth.x.ai/oauth2/token',
    clientId: 'b1a00492-073a-47ea-816f-4c329264a828',
    scopes: ['openid', 'profile', 'email', 'offline_access', 'grok-cli:access', 'api:access'],
    userAgent: 'agentgo/1.0',
  },
};

const OAUTH_PRESET_IDS = new Set<string>(Object.keys(OAUTH_CONFIGS));

export function isOAuthPreset(presetId: string): boolean {
  return OAUTH_PRESET_IDS.has(presetId);
}

export function oauthProviderForPreset(presetId: string): PresetOAuthConfig | null {
  if (!isOAuthPreset(presetId)) return null;
  return OAUTH_CONFIGS[presetId as PresetOAuthProvider];
}
