import type { Messages } from '@agentgo/i18n';

export function projectUnavailableLabel(reason: string, m: Messages): string {
  const reasons: Record<string, string> = m.desktop.projects.unavailableReasons;
  return reasons[reason] ?? m.desktop.projects.unavailableReasons.default;
}
