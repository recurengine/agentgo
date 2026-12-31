import type { ReactElement } from 'react';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from '../lib/i18n.js';
import {
  ProviderUsageKind,
  ProviderUsageState,
  type CustomProvider,
  type ModelAvailability,
  type ProviderUsage,
} from '@agentgo/proto/daemon';
import { availabilityReasonLabel, modelKey } from '../lib/model-picker.js';
import { Icon } from '../shell/icons.js';
import { protocolName, ProviderMark, routeName, stateName } from '../shell/labels.js';
import { OfficialSubscriptionDetail } from './usage/OfficialSubscriptionDetail.js';
import { ProviderUsageSection } from './usage/ProviderUsageSection.js';
import { formatReason } from './usage/usage-format.js';
import type { ProvidersViewState, ProviderUsageView } from './types.js';

export interface ProvidersPageProps extends ProvidersViewState {
  models: readonly ModelAvailability[];
  usage: ProviderUsageView;
  onEditProvider: (provider: CustomProvider) => void;
  onDeleteProvider: (providerId: string) => void;
  onOpenUsageConfig: (providerId: string) => void;
  onAddProvider: () => void;
}

export function ProvidersPage({
  providers,
  officialSubscriptions,
  providerId,
  officialAgentId,
  models,
  usage,
  onEditProvider,
  onDeleteProvider,
  onOpenUsageConfig,
  onAddProvider,
}: ProvidersPageProps): ReactElement {
  const m = useMessages();
  const copy = m.desktop.providers;
  const provider =
    officialAgentId === null
      ? providers.find((item) => item.providerId === providerId) ?? null
      : null;
  const selectedOfficial =
    officialAgentId === null
      ? null
      : officialSubscriptions.find((item) => item.agentId === officialAgentId) ?? null;
  const selectedProviderUsage =
    provider === null ? undefined : usage.providerUsages[provider.providerId];
  const selectedOfficialUsage =
    selectedOfficial === null
      ? undefined
      : usage.officialUsages[selectedOfficial.agentId];
  const providerModels =
    provider === null
      ? []
      : models.filter((item) => item.model?.providerId === provider.providerId);
  const providerCategory =
    provider !== null && provider.category in m.common.providerCategories
      ? m.common.providerCategories[
          provider.category as keyof typeof m.common.providerCategories
        ]
      : null;
  const keyNotRequired =
    provider !== null &&
    provider.endpoints.length > 0 &&
    provider.endpoints.every((endpoint) => endpoint.authStyle === 'none');
  const keyConfigured =
    provider !== null &&
    (provider.keyRef.length > 0 ||
      provider.endpoints.some((endpoint) => (endpoint.keyRef ?? '').length > 0));

  const usageConfigStatus = (report: ProviderUsage | undefined): string => {
    if (report === undefined) {
      return usage.loading ? copy.usageQuerying : copy.page.usageNotQueried;
    }
    if (report.state === ProviderUsageState.UNSUPPORTED) {
      return report.reason === 'disabled' ? m.desktop.usage.reasons.disabled : copy.page.usageUnrecognized;
    }
    if (report.state === ProviderUsageState.UNAVAILABLE) {
      return formatReason(report.reason, m);
    }
    return copy.page.usageEnabled;
  };

  return (
          <section data-testid="providers-page" className="session-view">
            <div className="detail-scroll">
              <div className="settings-wrap">
                {selectedOfficial !== null ? (
                  <OfficialSubscriptionDetail
                    subscription={selectedOfficial}
                    usage={selectedOfficialUsage}
                    loading={usage.loading}
                    onRefresh={() => {
                      void usage.refreshOne({
                        kind: ProviderUsageKind.OFFICIAL_SUBSCRIPTION,
                        id: selectedOfficial.agentId,
                      });
                    }}
                  />
                ) : provider !== null ? (
                  <div data-testid="provider-detail">
                    <div
                      className="settings-group-head has-actions"
                      data-testid="provider-detail-head"
                    >
                      <div className="settings-group-head-main provider-detail-heading">
                        <ProviderMark
                          providerId={provider.providerId}
                          presetId={provider.presetId}
                          name={provider.name}
                        />
                        <div>
                          <h2 className="settings-group-title">{provider.name}</h2>
                          <p className="settings-group-desc">
                            {providerCategory !== null ? `${providerCategory} · ` : ''}
                            {provider.presetId.length > 0
                              ? provider.regionId.length > 0
                                ? fillTemplate(copy.page.presetSourceRegion, {
                                    preset: provider.presetId,
                                    region: provider.regionId,
                                  })
                                : fillTemplate(copy.page.presetSource, {
                                    preset: provider.presetId,
                                  })
                              : copy.page.customProvider}
                          </p>
                        </div>
                      </div>
                      <div className="head-actions">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          data-testid="edit-provider"
                          onClick={() => onEditProvider(provider)}
                        >
                          {copy.page.edit}
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          data-testid="delete-provider"
                          onClick={() => onDeleteProvider(provider.providerId)}
                        >
                          {copy.page.delete}
                        </button>
                      </div>
                    </div>
                    <div className="settings-block">
                      <div className="setting-card">
                        <div className="setting-row">
                          <div className="setting-main">
                            <div className="setting-label">{copy.page.status}</div>
                          </div>
                          <div className="setting-control">
                            <span
                              className={
                                keyNotRequired || keyConfigured ? 'tag tag-ok' : 'tag'
                              }
                            >
                              {keyNotRequired
                                ? copy.page.keyNotRequired
                                : keyConfigured
                                  ? copy.page.keyConfigured
                                  : copy.page.keyMissing}
                            </span>
                          </div>
                        </div>
                        <div className="setting-row">
                          <div className="setting-main">
                            <div className="setting-label">{copy.page.endpoints}</div>
                          </div>
                          <div className="setting-control">{fillTemplate(copy.page.endpointCount, { n: provider.endpoints.length })}</div>
                        </div>
                        <div className="setting-row">
                          <div className="setting-main">
                            <div className="setting-label">{copy.page.models}</div>
                          </div>
                          <div className="setting-control">{fillTemplate(copy.page.modelCount, { n: provider.models.length })}</div>
                        </div>
                        {provider.endpoints.map((endpoint) => (
                          <div
                            key={`${endpoint.protocol}-${endpoint.baseUrl}`}
                            className="setting-row"
                          >
                            <div className="setting-main">
                              <div className="setting-label">
                                {protocolName(endpoint.protocol)}
                              </div>
                            </div>
                            <div className="setting-control">
                              <code className="code-inline">{endpoint.baseUrl}</code>
                            </div>
                          </div>
                        ))}
                        <div className="setting-row" data-testid="provider-usage-config-row">
                          <div className="setting-main">
                            <div className="setting-label">{copy.page.usageQuery}</div>
                            <div className="setting-desc">
                              {usageConfigStatus(selectedProviderUsage)}
                            </div>
                          </div>
                          <div className="setting-control">
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              data-testid="provider-usage-config"
                              onClick={() => onOpenUsageConfig(provider.providerId)}
                            >
                              {copy.page.configure}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                    {selectedProviderUsage?.state !== ProviderUsageState.UNSUPPORTED && (
                      <div className="settings-block" data-testid="provider-usage-block">
                        <div className="settings-block-title">
                          {copy.page.balanceAndQuota}
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            data-testid="provider-usage-refresh"
                            onClick={() => {
                              void usage.refreshOne({
                                kind: ProviderUsageKind.ADDED_PROVIDER,
                                id: provider.providerId,
                              });
                            }}
                          >
                            {copy.page.refresh}
                          </button>
                        </div>
                        <ProviderUsageSection
                          usage={selectedProviderUsage}
                          loading={usage.loading}
                        />
                      </div>
                    )}
                    <div className="settings-block">
                      <div className="settings-block-title">{copy.page.models}</div>
                      <div className="setting-card">
                        {provider.models.map((item) => (
                          <div key={item.modelId} className="provider-row">
                            <span className="icon-tile">
                              <Icon name="providers" />
                            </span>
                            <div className="row-main">
                              <div className="row-title">{item.modelId}</div>
                              <div className="row-sub">
                                {item.bindings.map((binding) => protocolName(binding.protocol)).join(', ')}
                              </div>
                            </div>
                            <span className="tag">{item.bindings.length} bindings</span>
                          </div>
                        ))}
                        {provider.models.length === 0 && (
                          <div className="setting-row">
                            <span className="row-sub">{copy.page.noModels}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="empty-state" data-testid="providers-empty">
                    <div className="empty-icon">
                      <Icon name="providers" />
                    </div>
                    <div className="empty-title">{copy.page.emptyTitle}</div>
                    <div className="empty-desc">{copy.page.emptyDesc}</div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      data-testid="add-provider-empty"
                      onClick={onAddProvider}
                    >
                      {copy.page.addModel}
                    </button>
                  </div>
                )}
                {provider !== null && (
                  <div className="settings-block">
                  <div className="settings-block-title">{copy.page.availability}</div>
                  <div className="setting-card">
                    {providerModels.map((availability) => (
                      <div key={modelKey(availability.model)} className="provider-row">
                        <span className="icon-tile">
                          <Icon name="providers" />
                        </span>
                        <div className="row-main">
                          <div className="row-title">{modelKey(availability.model)}</div>
                          <div className="row-sub">
                            {stateName(availability.state)} · {routeName(availability.route)}
                            {availability.reasons.length > 0
                              ? ` · ${availability.reasons
                                  .map((reason) => availabilityReasonLabel(reason, m))
                                  .join(', ')}`
                              : ''}
                          </div>
                        </div>
                      </div>
                    ))}
                    {providerModels.length === 0 && (
                      <div className="setting-row">
                        <span className="row-sub">{copy.page.noModels}</span>
                      </div>
                    )}
                  </div>
                  </div>
                )}
              </div>
            </div>
          </section>
  );
}
