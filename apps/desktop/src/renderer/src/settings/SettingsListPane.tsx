import type { ReactElement } from 'react';
import { useMessages } from '../lib/i18n.js';
import { Icon } from '../shell/icons.js';
import type { SettingsGroup } from './types.js';

export interface SettingsListPaneProps {
  settingsGroup: SettingsGroup;
  setSettingsGroup: (group: SettingsGroup) => void;
}

const GROUP_ICONS: Record<SettingsGroup, string> = {
  general: 'sliders',
  user: 'user',
  server: 'globe',
  mobile: 'smartphone',
  storage: 'database',
  help: 'help',
  about: 'info',
};

const GROUP_ORDER: readonly SettingsGroup[] = [
  'general',
  'user',
  'server',
  'mobile',
  'storage',
  'help',
  'about',
];

export function SettingsListPane({
  settingsGroup,
  setSettingsGroup,
}: SettingsListPaneProps): ReactElement {
  const groups = useMessages().desktop.settings.groups;
  return (
          <div className="pane-scroll">
            {GROUP_ORDER.map((key) => {
              const { title, description } = groups[key];
              const iconName = GROUP_ICONS[key];
              return (
              <button
                key={key}
                type="button"
                data-testid={`settings-nav-${key}`}
                className={
                  settingsGroup === key ? 'settings-nav-item is-active' : 'settings-nav-item'
                }
                onClick={() => {
                  setSettingsGroup(key);
                  document
                    .getElementById(`settings-${key}`)
                    ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }}
              >
                <span className="sni-icon">
                  <Icon name={iconName} />
                </span>
                <span className="sni-main">
                  <span className="sni-title">{title}</span>
                  <span className="sni-desc">{description}</span>
                </span>
                <span className="sni-chevron">
                  <Icon name="chevron-right" />
                </span>
              </button>
              );
            })}
          </div>
  );
}
