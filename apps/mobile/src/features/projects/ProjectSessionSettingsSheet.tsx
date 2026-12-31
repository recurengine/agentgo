import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type {
  MobileAgent,
  MobileModelAvailability,
  MobileProject,
  MobileProjectSessionPreferences,
} from '@agentgo/core/mobile';
import type { SessionPreferenceField } from '@agentgo/core/session-preferences';
import { useMessages } from '../../ui/i18n.js';
import { useTheme } from '../../ui/theme.js';

type Field = SessionPreferenceField;
type Option = {
  label: string;
  value: string | boolean | { providerId: string; modelId: string } | null;
};

interface Editing {
  field: Field;
  label: string;
  options: Option[];
}

export interface ProjectSessionSettingsPanelProps {
  project: MobileProject;
  agents: readonly MobileAgent[];
  loadPreferences(projectId: string): Promise<MobileProjectSessionPreferences>;
  loadModels(agentId: string): Promise<MobileModelAvailability[]>;
  saveDefault(projectId: string, field: Field, value: unknown): Promise<void>;
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 16,
    gap: 16,
  },
  label: { fontSize: 15 },
  value: { fontSize: 14, flexShrink: 1, textAlign: 'right' },
  title: { fontSize: 17, fontWeight: '600' },
  back: { fontSize: 15 },
  hint: { fontSize: 13, lineHeight: 19 },
  error: { fontSize: 13 },
});

export function ProjectSessionSettingsPanel({
  project,
  agents,
  loadPreferences,
  loadModels,
  saveDefault,
}: ProjectSessionSettingsPanelProps): React.ReactElement {
  const { colors } = useTheme();
  const copy = useMessages().mobile.projects.config;
  const [preferences, setPreferences] = useState<MobileProjectSessionPreferences | null>(null);
  const [models, setModels] = useState<MobileModelAvailability[]>([]);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeq = useRef(0);

  const refresh = async (): Promise<void> => {
    const seq = requestSeq.current;
    const next = await loadPreferences(project.id);
    if (seq === requestSeq.current) setPreferences(next);
  };

  useEffect(() => {
    setEditing(null);
    setError(null);
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    void loadPreferences(project.id)
      .then((next) => {
        if (seq === requestSeq.current) setPreferences(next);
      })
      .catch(() => {
        if (seq === requestSeq.current) setError(copy.loadFailed);
      })
      .finally(() => {
        if (seq === requestSeq.current) setLoading(false);
      });
  }, [project.id]);

  const installedAgents = agents.filter((agent) => agent.installed);
  const configuredAgent = installedAgents.find(
    (agent) => agent.id === preferences?.defaults.agentId,
  );
  const resolvedAgent = installedAgents.find(
    (agent) => agent.id === preferences?.resolved.agentId,
  );
  const agent = configuredAgent ?? resolvedAgent ?? installedAgents[0];
  const agentId = agent?.id ?? '';

  useEffect(() => {
    if (agentId.length === 0) {
      setModels([]);
      return;
    }
    let active = true;
    void loadModels(agentId)
      .then((next) => {
        if (!active) return;
        setModels(next);
      })
      .catch(() => {
        if (active) {
          setModels([]);
        }
      });
    return () => {
      active = false;
    };
  }, [agentId, loadModels]);

  const available = models.filter((item) => item.state !== 'unavailable');
  const providerId =
    preferences?.defaults.providerId ??
    preferences?.defaults.model?.providerId ??
    preferences?.resolved.model?.providerId ??
    available[0]?.model.providerId ??
    '';
  const providerModels = available.filter((item) => item.model.providerId === providerId);
  const modelOption =
    providerModels.find(
      (item) =>
        item.model.providerId === preferences?.defaults.model?.providerId &&
        item.model.modelId === preferences?.defaults.model?.modelId,
    ) ??
    providerModels.find(
      (item) =>
        item.model.providerId === preferences?.resolved.model?.providerId &&
        item.model.modelId === preferences?.resolved.model?.modelId,
    ) ??
    providerModels[0];
  const efforts = modelOption?.effectiveEffortLevels ?? [];

  const followLabel = copy.follow;
  const display = (value: string | undefined, configured: boolean): string =>
    configured && value !== undefined && value.length > 0 ? value : followLabel;

  const openPicker = (field: Field, label: string, options: Option[]): void => {
    setEditing({ field, label, options: [{ label: followLabel, value: null }, ...options] });
  };

  const save = async (value: Option['value']): Promise<void> => {
    if (editing === null || saving) return;
    setSaving(true);
    setError(null);
    try {
      await saveDefault(project.id, editing.field, value);
      await refresh();
      setEditing(null);
    } catch {
      setError(copy.saveFailed);
    } finally {
      setSaving(false);
    }
  };

  const rows: Array<{
    field: Field;
    label: string;
    value: string;
    unavailable?: boolean;
    options: Option[];
  }> = [
    {
      field: 'agent',
      label: copy.agent,
      value: display(
        configuredAgent?.name ?? preferences?.defaults.agentId,
        preferences?.defaults.agentId !== undefined,
      ),
      unavailable:
        preferences?.defaults.agentId !== undefined && configuredAgent === undefined,
      options: installedAgents.map((item) => ({ label: item.name, value: item.id })),
    },
    {
      field: 'mode',
      label: copy.mode,
      value: display(preferences?.defaults.mode, preferences?.defaults.mode !== undefined),
      unavailable:
        preferences?.defaults.mode !== undefined &&
        !(agent?.modes ?? []).includes(preferences.defaults.mode),
      options: (agent?.modes ?? []).map((id) => ({ label: id, value: id })),
    },
    {
      field: 'provider',
      label: copy.provider,
      value:
        preferences?.defaults.providerId ??
        preferences?.defaults.model?.providerId ??
        followLabel,
      unavailable:
        preferences?.defaults.providerId !== undefined &&
        !available.some((item) => item.model.providerId === preferences.defaults.providerId),
      options: [
        ...new Map(
          available.map((item) => [
            item.model.providerId,
            {
              label: item.providerName ?? item.model.providerId,
              value: item.model.providerId,
            },
          ]),
        ).values(),
      ],
    },
    {
      field: 'model',
      label: copy.model,
      value: display(preferences?.defaults.model?.modelId, preferences?.defaults.model !== undefined),
      unavailable:
        preferences?.defaults.model !== undefined &&
        !providerModels.some(
          (item) =>
            item.model.providerId === preferences.defaults.model?.providerId &&
            item.model.modelId === preferences.defaults.model?.modelId,
        ),
      options: providerModels.map((item) => ({
        label: item.model.modelId,
        value: item.model,
      })),
    },
    {
      field: 'effort',
      label: copy.effort,
      value: display(preferences?.defaults.effort, preferences?.defaults.effort !== undefined),
      unavailable:
        preferences?.defaults.effort !== undefined &&
        !efforts.includes(preferences.defaults.effort),
      options: efforts.map((level) => ({ label: level, value: level })),
    },
    ...(project.isGit
      ? [
          {
            field: 'syncWorktree' as const,
            label: copy.syncWorktree,
            value:
              preferences?.defaults.syncWorktree === undefined
                ? followLabel
                : preferences.defaults.syncWorktree
                  ? copy.on
                  : copy.off,
            options: [
              { label: copy.on, value: true },
              { label: copy.off, value: false },
            ],
          },
        ]
      : []),
  ];

  return (
    <View testID="project-settings-panel" style={{ gap: 4 }}>
      {editing !== null && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 }}>
          <Pressable onPress={() => setEditing(null)} hitSlop={8}>
            <Text style={[styles.back, { color: colors.accent }]}>‹</Text>
          </Pressable>
          <Text testID="project-settings-title" style={[styles.title, { color: colors.text, flex: 1 }]}>
            {editing.label}
          </Text>
        </View>
      )}
      {error !== null && (
        <Text style={[styles.error, { color: colors.danger, paddingVertical: 6 }]}>{error}</Text>
      )}
      {loading ? (
        <ActivityIndicator style={{ paddingVertical: 40 }} color={colors.text2} />
      ) : editing !== null ? (
        <View>
          {editing.options.map((option, index) => {
            const configured =
              editing.field === 'agent'
                ? preferences?.defaults.agentId
                : editing.field === 'mode'
                  ? preferences?.defaults.mode
                  : editing.field === 'provider'
                    ? preferences?.defaults.providerId
                    : editing.field === 'effort'
                      ? preferences?.defaults.effort
                      : undefined;
            const selected =
              option.value === null
                ? configured === undefined
                : typeof option.value === 'string' || typeof option.value === 'boolean'
                  ? configured === option.value
                  : preferences?.defaults.model?.providerId === option.value.providerId &&
                    preferences?.defaults.model?.modelId === option.value.modelId;
            return (
              <Pressable
                testID={`project-settings-option-${editing.field}-${index}`}
                key={`${option.label}-${index}`}
                disabled={saving}
                onPress={() => void save(option.value)}
                style={[styles.row, { borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth }]}
              >
                <Text style={[styles.label, { color: colors.text }]}>{option.label}</Text>
                {selected && <Text style={{ color: colors.accent }}>✓</Text>}
              </Pressable>
            );
          })}
          {editing.options.length === 1 && (
            <Text style={[styles.hint, { color: colors.text2, paddingVertical: 16 }]}>
              {copy.noOptions}
            </Text>
          )}
        </View>
      ) : preferences === null ? null : (
        <View>
          <Text style={[styles.hint, { color: colors.text2, paddingBottom: 8 }]}>{copy.hint}</Text>
          {rows.map((row) => (
            <Pressable
              testID={`project-settings-${row.field}`}
              key={row.field}
              onPress={() => openPicker(row.field, row.label, row.options)}
              style={[styles.row, { borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth }]}
            >
              <View style={{ flex: 1 }}>
                <Text style={[styles.label, { color: colors.text }]}>{row.label}</Text>
                {row.unavailable === true && (
                  <Text style={{ color: colors.danger, fontSize: 12, marginTop: 3 }}>
                    {copy.unavailable}
                  </Text>
                )}
              </View>
              <Text style={[styles.value, { color: colors.text2 }]} numberOfLines={1}>
                {row.value}
              </Text>
              <Text style={{ color: colors.text2 }}>›</Text>
            </Pressable>
          ))}
          {saving && <ActivityIndicator style={{ paddingTop: 12 }} color={colors.text2} />}
        </View>
      )}
    </View>
  );
}
