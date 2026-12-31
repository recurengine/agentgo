import {
  ProviderUsageState,
  type OfficialSubscription,
  type ProviderUsage,
} from '@agentgo/proto/daemon';
import { useMessages } from '../../lib/i18n.js';
import { ProviderUsageSection } from './ProviderUsageSection.js';
import { loginStatusLabel } from '../../lib/agent-status.js';

export interface OfficialSubscriptionDetailProps {
  subscription: OfficialSubscription;
  usage: ProviderUsage | undefined;
  loading: boolean;
  onRefresh: () => void;
}

export function OfficialSubscriptionDetail({
  subscription,
  usage,
  loading,
  onRefresh,
}: OfficialSubscriptionDetailProps) {
  const m = useMessages();
  const copy = m.desktop.providers;
  const usageAvailable = usage !== undefined && usage.state === ProviderUsageState.AVAILABLE;
  const authenticated = subscription.authenticated || usageAvailable;
  const subscriptionLogin = subscription.subscriptionLogin || usageAvailable;
  const statusLabel = authenticated ? m.common.loginStatus.authenticated : loginStatusLabel(subscription.loginStatus, m);
  return (
    <div data-testid="official-subscription-detail">
      <div className="settings-group-head has-actions" data-testid="official-subscription-head">
        <div className="settings-group-head-main">
          <h2 className="settings-group-title">{subscription.agentName}</h2>
          <p className="settings-group-desc">{subscription.providerName} · {copy.officialSubscription}</p>
        </div>
        <div className="head-actions">
          <span className={authenticated ? 'tag tag-ok' : 'tag'}>{statusLabel}</span>
        </div>
      </div>
      <div className="settings-block">
        <div className="setting-card">
          <div className="setting-row">
            <div className="setting-main">
              <div className="setting-label">{m.desktop.settings.user.status}</div>
            </div>
            <div className="setting-control">
              <span className={authenticated ? 'tag tag-ok' : 'tag'}>{statusLabel}</span>
            </div>
          </div>
          <div className="setting-row">
            <div className="setting-main">
              <div className="setting-label">{copy.subscriptionLogin}</div>
              <div className="setting-desc">{copy.subscriptionLoginDesc}</div>
            </div>
            <div className="setting-control">
              <span className={subscriptionLogin ? 'tag tag-ok' : 'tag'}>
                {subscriptionLogin ? copy.detected : copy.notDetected}
              </span>
            </div>
          </div>
        </div>
      </div>
      <div className="settings-block" data-testid="official-usage-block">
        <div className="settings-block-title">
          {copy.usage}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="official-usage-refresh"
            onClick={onRefresh}
          >
            {copy.refresh}
          </button>
        </div>
        <ProviderUsageSection usage={usage} loading={loading} />
        {usage !== undefined && usage.state === ProviderUsageState.UNSUPPORTED && (
          <div className="setting-card">
            <div className="setting-row">
              <span className="row-sub">{copy.officialUsageUnavailable}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
