import type { ReactElement } from 'react';
import { fillTemplate, type Messages } from '@agentgo/i18n';
import { useMessages } from '../lib/i18n.js';
import { Icon } from '../shell/icons.js';
import type { HostPowerStatusView } from '../hooks/use-host-power-status.js';

export interface HostPowerCardProps {
  status: HostPowerStatusView | null;
  keepAwake: boolean;
  updateKeepAwake(enabled: boolean): void;
  openPowerSettings(): void;
}

type PowerCopy = Messages['desktop']['settings']['power'];

function idleLabel(seconds: number, copy: PowerCopy): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return copy.idleAfter;
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return fillTemplate(copy.minutes, { n: minutes });
  const hours = Math.max(1, Math.round(minutes / 60));
  return fillTemplate(copy.hours, { n: hours });
}

function describe(status: HostPowerStatusView | null, copy: PowerCopy): string {
  if (status === null) return copy.reading;
  switch (status.policy) {
    case 'idle':
      return status.inhibited
        ? copy.blockedByOther
        : fillTemplate(copy.sleepsAfter, { idle: idleLabel(status.idleSleepSeconds, copy) });
    case 'never':
      return copy.neverSleeps;
    default:
      return copy.unknown;
  }
}

function chipClass(status: HostPowerStatusView | null, keepAwake: boolean): string {
  if (keepAwake) return 'tag tag-ok';
  if (status === null) return 'tag';
  if (status.policy === 'idle' && !status.inhibited) return 'tag tag-warn';
  if (status.policy === 'never' || status.policy === 'idle') return 'tag tag-ok';
  return 'tag';
}

function chipText(
  status: HostPowerStatusView | null,
  keepAwake: boolean,
  copy: PowerCopy,
): string {
  if (keepAwake) return copy.keepingAwake;
  if (status === null) return copy.statusReading;
  switch (status.policy) {
    case 'idle':
      return status.inhibited ? copy.inhibited : copy.idleWillSleep;
    case 'never':
      return copy.neverAutoSleep;
    default:
      return copy.unknownShort;
  }
}

function caveat(status: HostPowerStatusView | null, copy: PowerCopy): string {
  const battery = status?.onBattery === true ? copy.battery : '';
  const lid = status?.portable === true ? copy.lidPortable : copy.lidActive;
  return fillTemplate(copy.lidHint, { lid, battery });
}

/**
 * 移动端访问分组的「电脑休眠」卡片：展示 Daemon 检测状态、保持唤醒开关
 * 与系统电源设置入口。Linux 不展示打开设置入口。
 */
export function HostPowerCard({
  status,
  keepAwake,
  updateKeepAwake,
  openPowerSettings,
}: HostPowerCardProps): ReactElement {
  const copy = useMessages().desktop.settings.power;
  const showOpenSettings = status === null || status.platform !== 'linux';
  const warning =
    !keepAwake && status !== null && status.policy === 'idle' && !status.inhibited;
  return (
    <div className="settings-block">
      <div className="settings-block-head">
        <div className="settings-block-title">{copy.title}</div>
      </div>
      <div className="setting-card">
        <div className="setting-row">
          <div className="setting-main">
            <div className="setting-label">{copy.idleSleep}</div>
            <div className="setting-desc" data-testid="host-sleep-desc">
              {keepAwake ? copy.keepAwakeDesc : describe(status, copy)}
            </div>
          </div>
          <div className="setting-control">
            <span
              className={chipClass(status, keepAwake)}
              data-testid="host-sleep-status"
              aria-live="polite"
            >
              {chipText(status, keepAwake, copy)}
            </span>
          </div>
        </div>
        <div className="setting-row">
          <div className="setting-main">
            <div className="setting-label">{copy.keepAwake}</div>
            <div className="setting-desc">{copy.keepAwakeDescShort}</div>
          </div>
          <div className="setting-control">
            <input
              type="checkbox"
              role="switch"
              className="switch-input"
              aria-label={copy.keepAwakeAria}
              data-testid="keep-awake-toggle"
              checked={keepAwake}
              onChange={(event) => updateKeepAwake(event.target.checked)}
            />
          </div>
        </div>
        {showOpenSettings && (
          <div className="setting-row">
            <div className="setting-main">
              <div className="setting-label">{copy.systemSettings}</div>
              <div className="setting-desc">{copy.systemSettingsDesc}</div>
            </div>
            <div className="setting-control">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                data-testid="open-power-settings"
                onClick={openPowerSettings}
              >
                {copy.openSettings}
              </button>
            </div>
          </div>
        )}
        <div className="setting-row setting-row--stacked">
          <div className="setting-main">
            <div className="setting-desc" data-testid="host-sleep-caveat">
              {caveat(status, copy)}
            </div>
          </div>
        </div>
        {warning && (
          <div className="mobile-banner mobile-banner-warn" data-testid="host-sleep-warning">
            <Icon name="alert-triangle" />
            <div className="mobile-banner-body">
              <strong>{copy.cannotAccess}</strong>
              <span>{copy.cannotAccessHint}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
