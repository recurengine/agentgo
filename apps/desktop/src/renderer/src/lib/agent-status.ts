import type { Messages } from '@agentgo/i18n';

/** Human labels for the Agent CLI native login state reported by the Daemon. */
export function loginStatusLabel(status: string | undefined, m: Messages): string {
  switch (status) {
    case 'authenticated':
      return m.common.loginStatus.authenticated;
    case 'unauthenticated':
      return m.common.loginStatus.unauthenticated;
    default:
      return m.common.loginStatus.unknown;
  }
}
