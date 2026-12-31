import { useEffect, useState, type ReactElement } from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import {
  AvailabilityState,
  EffortLevel,
  ProjectSessionPreferenceField,
  type AgentInfo,
  type ModelAvailability,
} from '@agentgo/proto/daemon';
import { useMessages } from '../lib/i18n.js';

export interface ProjectSessionSettingsPanelProps {
  projectId: string | null;
  isGit: boolean;
  agents: readonly AgentInfo[];
  client: DaemonClient | null;
}

interface SelectionView {
  agentId: string;
  mode: string;
  providerId: string;
  model?: { providerId: string; modelId: string } | undefined;
  effort: EffortLevel;
  syncWorktree?: boolean;
}

const EFFORTS: Array<{ value: EffortLevel; key: string }> = [
  { value: EffortLevel.LOW, key: 'low' },
  { value: EffortLevel.MEDIUM, key: 'medium' },
  { value: EffortLevel.HIGH, key: 'high' },
  { value: EffortLevel.XHIGH, key: 'xhigh' },
  { value: EffortLevel.MAX, key: 'max' },
  { value: EffortLevel.ULTRA, key: 'ultra' },
  { value: EffortLevel.PERSISTENT, key: 'persistent' },
];

const EMPTY_SELECTION: SelectionView = {
  agentId: '',
  mode: '',
  providerId: '',
  effort: EffortLevel.UNSPECIFIED,
};

function view(value: {
  agentId: string;
  mode: string;
  providerId: string;
  model?: { providerId: string; modelId: string } | undefined;
  effort: EffortLevel;
  syncWorktree?: boolean | undefined;
} | undefined): SelectionView {
  return value === undefined
    ? EMPTY_SELECTION
    : {
        agentId: value.agentId,
        mode: value.mode,
        providerId: value.providerId,
        ...(value.model === undefined ? {} : { model: value.model }),
        effort: value.effort,
        ...(value.syncWorktree === undefined ? {} : { syncWorktree: value.syncWorktree }),
      };
}

export function ProjectSessionSettingsPanel({
  projectId,
  isGit,
  agents,
  client,
}: ProjectSessionSettingsPanelProps): ReactElement | null {
  const copy = useMessages().desktop.projects.config;
  const [defaults, setDefaults] = useState<SelectionView>(EMPTY_SELECTION);
  const [resolved, setResolved] = useState<SelectionView>(EMPTY_SELECTION);
  const [models, setModels] = useState<ModelAvailability[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const installedAgents = agents.filter((agent) => agent.installed);
  const effectiveAgentId =
    installedAgents.find((agent) => agent.id === defaults.agentId)?.id ??
    installedAgents.find((agent) => agent.id === resolved.agentId)?.id ??
    installedAgents[0]?.id ??
    '';
  const effectiveAgent = installedAgents.find((agent) => agent.id === effectiveAgentId);

  const load = async (): Promise<void> => {
    if (projectId === null || client === null) return;
    const response = await client.getProjectSessionPreferences({ projectId, skipResolved: true });
    setDefaults(view(response.preferences?.defaults));
    setResolved(view(response.preferences?.resolved));
  };

  useEffect(() => {
    if (projectId === null || client === null) return;
    setError(null);
    setLoading(true);
    void load()
      .catch(() => setError(copy.loadFailed))
      .finally(() => setLoading(false));
  }, [projectId, client]);

  useEffect(() => {
    if (effectiveAgentId.length === 0 || client === null) {
      setModels([]);
      return;
    }
    let active = true;
    void client
      .listModels({ agentId: effectiveAgentId })
      .then((response) => {
        if (active) setModels(response.models);
      })
      .catch(() => {
        if (active) setModels([]);
      });
    return () => {
      active = false;
    };
  }, [effectiveAgentId, client]);

  if (projectId === null) return null;

  const available = models
    .filter((item) => item.state !== AvailabilityState.UNAVAILABLE && item.model !== undefined)
    .flatMap((item) => (item.model === undefined ? [] : [{ ...item, model: item.model }]));
  const providerId =
    defaults.providerId ||
    defaults.model?.providerId ||
    resolved.model?.providerId ||
    available[0]?.model?.providerId ||
    '';
  const providerModels = available.filter((item) => item.model?.providerId === providerId);
  const effortModel =
    providerModels.find(
      (item) =>
        defaults.model !== undefined &&
        item.model.providerId === defaults.model.providerId &&
        item.model.modelId === defaults.model.modelId,
    ) ??
    providerModels.find(
      (item) =>
        resolved.model !== undefined &&
        item.model.providerId === resolved.model.providerId &&
        item.model.modelId === resolved.model.modelId,
    ) ??
    providerModels[0];
  const effortLevels = effortModel?.effectiveEffortLevels ?? [];
  const providers = [
    ...new Map(
      available.map((item) => [
        item.model.providerId,
        { id: item.model.providerId, name: item.providerName || item.model.providerId },
      ]),
    ).values(),
  ].filter((provider) => provider.id.length > 0);

  const save = async (
    field: ProjectSessionPreferenceField,
    value: { agentId?: string; mode?: string; providerId?: string; model?: { providerId: string; modelId: string } | null; effort?: EffortLevel; syncWorktree?: boolean | null },
  ): Promise<void> => {
    if (projectId === null || client === null || saving) return;
    setSaving(true);
    setError(null);
    try {
      await client.setProjectSessionDefault({
        projectId,
        field,
        value: {
          agentId: value.agentId ?? '',
          mode: value.mode ?? '',
          providerId: value.providerId ?? '',
          ...(value.model === undefined || value.model === null ? {} : { model: value.model }),
          effort: value.effort ?? EffortLevel.UNSPECIFIED,
          ...(typeof value.syncWorktree === 'boolean'
            ? { syncWorktree: value.syncWorktree }
            : {}),
        },
      });
      await load();
    } catch {
      setError(copy.saveFailed);
    } finally {
      setSaving(false);
    }
  };

  const agentUnavailable =
    defaults.agentId.length > 0 && !installedAgents.some((agent) => agent.id === defaults.agentId);
  const modeUnavailable =
    defaults.mode.length > 0 && !(effectiveAgent?.modes ?? []).includes(defaults.mode);
  const providerUnavailable =
    defaults.providerId.length > 0 && !providers.some((provider) => provider.id === defaults.providerId);
  const modelUnavailable =
    defaults.model !== undefined &&
    !providerModels.some(
      (item) =>
        item.model.providerId === defaults.model?.providerId &&
        item.model.modelId === defaults.model?.modelId,
    );
  const effortUnavailable =
    defaults.effort !== EffortLevel.UNSPECIFIED && !effortLevels.includes(defaults.effort);

  const follow = copy.follow;
  return (
    <div
      className="project-tab-panel project-session-settings"
      data-testid="project-session-settings"
    >
      <section className="project-section">
        {error !== null && <div className="form-error">{error}</div>}
        {loading ? (
          <div className="muted">…</div>
        ) : (
            <div className="setting-card">
              <div className="setting-row">
                <div className="setting-main">
                  <div className="setting-label">{copy.agent}</div>
                  {agentUnavailable && <div className="setting-desc">{copy.unavailable}</div>}
                </div>
                <div className="setting-control">
                  <select
                    className="select"
                    disabled={saving}
                    value={defaults.agentId}
                    onChange={(event) =>
                      void save(ProjectSessionPreferenceField.AGENT, { agentId: event.target.value })
                    }
                  >
                    <option value="">{follow}</option>
                    {installedAgents.map((agent) => (
                      <option key={agent.id} value={agent.id}>{agent.name}</option>
                    ))}
                    {agentUnavailable && (
                      <option value={defaults.agentId}>{defaults.agentId}（{copy.unavailable}）</option>
                    )}
                  </select>
                </div>
              </div>
              <div className="setting-row">
                <div className="setting-main">
                  <div className="setting-label">{copy.mode}</div>
                  {modeUnavailable && <div className="setting-desc">{copy.unavailable}</div>}
                </div>
                <div className="setting-control">
                  <select
                    className="select"
                    disabled={saving}
                    value={defaults.mode}
                    onChange={(event) =>
                      void save(ProjectSessionPreferenceField.MODE, { mode: event.target.value })
                    }
                  >
                    <option value="">{follow}</option>
                    {(effectiveAgent?.modes ?? []).map((mode) => (
                      <option key={mode} value={mode}>{mode}</option>
                    ))}
                    {modeUnavailable && (
                      <option value={defaults.mode}>{defaults.mode}（{copy.unavailable}）</option>
                    )}
                  </select>
                </div>
              </div>
              <div className="setting-row">
                <div className="setting-main">
                  <div className="setting-label">{copy.provider}</div>
                  {providerUnavailable && <div className="setting-desc">{copy.unavailable}</div>}
                </div>
                <div className="setting-control">
                  <select
                    className="select"
                    disabled={saving}
                    value={defaults.providerId}
                    onChange={(event) =>
                      void save(ProjectSessionPreferenceField.PROVIDER, { providerId: event.target.value })
                    }
                  >
                    <option value="">{follow}</option>
                    {providers.map((provider) => (
                      <option key={provider.id} value={provider.id}>{provider.name}</option>
                    ))}
                    {providerUnavailable && (
                      <option value={defaults.providerId}>{defaults.providerId}（{copy.unavailable}）</option>
                    )}
                  </select>
                </div>
              </div>
              <div className="setting-row">
                <div className="setting-main">
                  <div className="setting-label">{copy.model}</div>
                  {modelUnavailable && <div className="setting-desc">{copy.unavailable}</div>}
                </div>
                <div className="setting-control">
                  <select
                    className="select"
                    disabled={saving}
                    value={
                      defaults.model === undefined
                        ? ''
                        : `${defaults.model.providerId}/${defaults.model.modelId}`
                    }
                    onChange={(event) => {
                      const next = providerModels.find(
                        (item) => `${item.model.providerId}/${item.model.modelId}` === event.target.value,
                      );
                      void save(ProjectSessionPreferenceField.MODEL, {
                        model: next?.model
                          ? { providerId: next.model.providerId, modelId: next.model.modelId }
                          : null,
                      });
                    }}
                  >
                    <option value="">{follow}</option>
                    {defaults.model !== undefined && modelUnavailable && (
                      <option value={`${defaults.model.providerId}/${defaults.model.modelId}`}>
                        {defaults.model.modelId}（{copy.unavailable}）
                      </option>
                    )}
                    {providerModels.map((item) => (
                      <option
                        key={`${item.model.providerId}/${item.model.modelId}`}
                        value={`${item.model.providerId}/${item.model.modelId}`}
                      >
                        {item.model.modelId}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="setting-row">
                <div className="setting-main">
                  <div className="setting-label">{copy.effort}</div>
                  {effortUnavailable && <div className="setting-desc">{copy.unavailable}</div>}
                </div>
                <div className="setting-control">
                  <select
                    className="select"
                    disabled={saving}
                    value={defaults.effort === EffortLevel.UNSPECIFIED ? '' : String(defaults.effort)}
                    onChange={(event) => {
                      const effort = EFFORTS.find((item) => String(item.value) === event.target.value);
                      void save(ProjectSessionPreferenceField.EFFORT, {
                        effort: effort?.value ?? EffortLevel.UNSPECIFIED,
                      });
                    }}
                  >
                    <option value="">{follow}</option>
                    {effortLevels.map((level) => (
                      <option key={level} value={String(level)}>
                        {EFFORTS.find((item) => item.value === level)?.key ?? String(level)}
                      </option>
                    ))}
                    {effortUnavailable && (
                      <option value={String(defaults.effort)}>
                        {EFFORTS.find((item) => item.value === defaults.effort)?.key ?? String(defaults.effort)}（{copy.unavailable}）
                      </option>
                    )}
                  </select>
                </div>
              </div>
              {isGit && (
                <div className="setting-row">
                  <div className="setting-main">
                    <div className="setting-label">{copy.syncWorktree}</div>
                  </div>
                  <div className="setting-control">
                    <select
                      className="select"
                      disabled={saving}
                      value={
                        defaults.syncWorktree === undefined
                          ? ''
                          : String(defaults.syncWorktree)
                      }
                      onChange={(event) => {
                        const next = event.target.value;
                        void save(ProjectSessionPreferenceField.SYNC_WORKTREE, {
                          syncWorktree: next === '' ? null : next === 'true',
                        });
                      }}
                    >
                      <option value="">{follow}</option>
                      <option value="true">{copy.on}</option>
                      <option value="false">{copy.off}</option>
                    </select>
                  </div>
                </div>
              )}
            </div>
        )}
      </section>
    </div>
  );
}
