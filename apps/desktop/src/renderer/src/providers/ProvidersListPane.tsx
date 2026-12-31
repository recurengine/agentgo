import type { ReactElement } from 'react';
import { useLanguage, useMessages } from '../lib/i18n.js';
import type { CustomProvider, OfficialSubscription } from '@agentgo/proto/daemon';
import { Icon } from '../shell/icons.js';
import { AgentMark, ProviderMark } from '../shell/labels.js';
import { formatUsageSummary } from './usage/usage-format.js';
import { loginStatusLabel } from '../lib/agent-status.js';
import type { ProvidersViewState, ProviderUsageView } from './types.js';

export interface ProvidersListPaneProps extends ProvidersViewState {
  usage: ProviderUsageView;
  onSelectProvider: (id: string) => void;
  onSelectOfficial: (agentId: string) => void;
  onAddProvider: () => void;
}

export function ProvidersListPane({
  providers,
  officialSubscriptions,
  providerId,
  officialAgentId,
  usage,
  onSelectProvider,
  onSelectOfficial,
  onAddProvider,
}: ProvidersListPaneProps): ReactElement {
  const m = useMessages();
  const language = useLanguage();
  const copy = m.desktop.providers.list;
  const providerUsageSummary = (item: CustomProvider): string | null =>
    formatUsageSummary(usage.providerUsages[item.providerId], language, m);

  const officialUsageSummary = (item: OfficialSubscription): string => {
    const summary = formatUsageSummary(usage.officialUsages[item.agentId], language, m);
    if (summary !== null) {
      return usage.officialUsages[item.agentId]?.stale === true
        ? `${summary} · ${copy.last}`
        : summary;
    }
    if (item.loginStatus === 'unauthenticated') return copy.unauthenticated;
    return loginStatusLabel(item.loginStatus, m);
  };

  return (
          <div className="pane-scroll">
            {officialSubscriptions.length > 0 && (
              <div data-testid="provider-group-official">
                <div className="pane-group-title">{copy.officialGroup}</div>
                {officialSubscriptions.map((item) => (
                  <div
                    key={item.agentId}
                    className={
                      officialAgentId === item.agentId
                        ? 'list-item provider-list-item is-active'
                        : 'list-item provider-list-item'
                    }
                  >
                    <button
                      type="button"
                      className="provider-list-select"
                      data-testid={`official-subscription-${item.agentId}`}
                      onClick={() => onSelectOfficial(item.agentId)}
                    >
                      <AgentMark agentId={item.agentId} />
                      <div className="li-main">
                        <div className="li-title truncate">{item.agentName}</div>
                        <div className="li-sub">
                          <span className="truncate">{officialUsageSummary(item)}</span>
                        </div>
                      </div>
                      {item.loginStatus === 'unauthenticated' && (
                        <span className="li-status">
                          <span className="tag">{copy.unauthenticated}</span>
                        </span>
                      )}
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div data-testid="provider-group-added">
              <div className="pane-group-title">
                <span>{copy.addedGroup}</span>
                <button
                  type="button"
                  className="pane-group-add"
                  data-testid="add-provider"
                  aria-label={copy.addModelAria}
                  title={copy.addModelAria}
                  onClick={onAddProvider}
                >
                  <Icon name="plus" className="ic ic-sm" />
                </button>
              </div>
              {providers.map((item) => {
                const summary = providerUsageSummary(item);
                return (
                  <div
                    key={item.providerId}
                    className={
                      officialAgentId === null && providerId === item.providerId
                        ? 'list-item provider-list-item is-active'
                        : 'list-item provider-list-item'
                    }
                  >
                    <button
                      type="button"
                      className="provider-list-select"
                      onClick={() => onSelectProvider(item.providerId)}
                    >
                      <ProviderMark
                        providerId={item.providerId}
                        presetId={item.presetId}
                        name={item.name}
                      />
                      <div className="li-main">
                        <div className="li-title truncate">{item.name}</div>
                        {summary !== null && (
                          <div className="li-sub">
                            <span className="truncate">{summary}</span>
                          </div>
                        )}
                      </div>
                    </button>
                  </div>
                );
              })}
            </div>
            {providers.length === 0 && officialSubscriptions.length === 0 && (
              <div className="empty-state">
                <div className="empty-icon">
                  <Icon name="providers" />
                </div>
                <div className="empty-title">{copy.emptyTitle}</div>
                <div className="empty-desc">{copy.emptyDesc}</div>
              </div>
            )}
          </div>
  );
}
