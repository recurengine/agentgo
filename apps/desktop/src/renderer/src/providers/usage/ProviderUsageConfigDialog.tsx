import { useEffect, useState } from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from '../../lib/i18n.js';
import type { ProviderUsageConfig } from '@agentgo/proto/daemon';
import { ErrorNotice } from '../../shell/error-notice.js';
import { displayError, type ErrorInfo } from '../../lib/errors.js';

export interface ProviderUsageConfigDialogProps {
  open: boolean;
  providerId: string | null;
  providerName: string;
  client: DaemonClient | null;
  onClose(): void;
  onSaved(): void;
}

interface FormState {
  enabled: boolean;
  adapter: string;
  baseUrl: string;
  variant: string;
  organizationId: string;
  projectId: string;
  accessKeyId: string;
  secretAccessKey: string;
  clearExtraCredentials: boolean;
  template: string;
  customRecipeJson: string;
}

// Mirrors CUSTOM_USAGE_ADAPTER_ID in @agentgo/llm/usage; clearing the template
// removes the custom recipe, so this adapter must fall back to auto-detect.
const CUSTOM_USAGE_ADAPTER_ID = 'custom-usage';

const EMPTY_FORM: FormState = {
  enabled: true,
  adapter: '',
  baseUrl: '',
  variant: '',
  organizationId: '',
  projectId: '',
  accessKeyId: '',
  secretAccessKey: '',
  clearExtraCredentials: false,
  template: '',
  customRecipeJson: '',
};

export function ProviderUsageConfigDialog({
  open,
  providerId,
  providerName,
  client,
  onClose,
  onSaved,
}: ProviderUsageConfigDialogProps) {
  const m = useMessages();
  const copy = m.desktop.usageConfig;
  const [config, setConfig] = useState<ProviderUsageConfig | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | ErrorInfo | null>(null);

  useEffect(() => {
    if (!open || providerId === null || client === null) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setConfig(null);
    setForm(EMPTY_FORM);
    void client
      .getProviderUsageConfig({ providerId })
      .then((response) => {
        if (cancelled) return;
        const next = response.config;
        setConfig(next ?? null);
        if (next !== undefined) {
          setForm({
            enabled: next.enabled,
            adapter: next.adapter,
            baseUrl: next.baseUrl,
            variant: next.variant,
            organizationId: next.organizationId,
            projectId: next.projectId,
            accessKeyId: '',
            secretAccessKey: '',
            clearExtraCredentials: false,
            template: next.template ?? '',
            customRecipeJson: next.customRecipeJson ?? '',
          });
        }
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setError(displayError(caught, copy.readFailed));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, providerId, client]);

  useEffect(() => {
    if (!open) return;
    const handler = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, saving, onClose]);

  if (!open || providerId === null || client === null) return null;

  const update = <Key extends keyof FormState>(key: Key, value: FormState[Key]): void => {
    setForm((previous) => ({ ...previous, [key]: value }));
  };

  const detectedLabel = (() => {
    if (config === null || config.detectedAdapter.length === 0) return copy.unrecognized;
    return (
      config.adapters.find((item) => item.id === config.detectedAdapter)?.label ??
      config.detectedAdapter
    );
  })();
  const selectedAdapter = form.adapter.length > 0 ? form.adapter : config?.detectedAdapter ?? '';
  const needsVolcengineCredentials =
    selectedAdapter === 'volcengine-plan' || config?.hasExtraCredentials === true;
  const templates = config?.templates ?? [];

  const chooseTemplate = (value: string): void => {
    const selected = templates.find((item) => item.id === value);
    setForm((previous) => ({
      ...previous,
      template: value,
      customRecipeJson: selected === undefined ? '' : selected.recipeJson,
      adapter:
        value.length > 0
          ? ''
          : previous.adapter === CUSTOM_USAGE_ADAPTER_ID
            ? ''
            : previous.adapter,
    }));
  };

  const submit = async (): Promise<void> => {
    if (saving) return;
    if (form.template.length > 0) {
      try {
        const parsed: unknown = JSON.parse(form.customRecipeJson);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          throw new Error('not an object');
        }
      } catch {
        setError(copy.invalidCustomRecipe);
        return;
      }
    }
    setError(null);
    setSaving(true);
    try {
      await client.setProviderUsageConfig({
        providerId,
        enabled: form.enabled,
        adapter: form.adapter,
        baseUrl: form.baseUrl,
        variant: form.variant,
        organizationId: form.organizationId,
        projectId: form.projectId,
        accessKeyId: form.accessKeyId,
        secretAccessKey: form.secretAccessKey,
        clearExtraCredentials: form.clearExtraCredentials,
        customRecipeJson: form.template.length > 0 ? form.customRecipeJson : '',
        template: form.template,
      });
      onSaved();
      onClose();
    } catch (caught) {
      setError(displayError(caught, copy.saveFailed));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-layer is-open"
      data-testid="provider-usage-config-dialog"
      onClick={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-label={copy.title}>
        <div className="modal-head">
          <div>
            <div className="modal-title">{copy.title}</div>
            <div className="modal-sub">{providerName}</div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="close-usage-config"
            disabled={saving}
            onClick={onClose}
          >
            {m.common.close}
          </button>
        </div>
        <div className="modal-body">
          {loading && <p className="setting-desc">{copy.loading}</p>}
          {error !== null && (
            <ErrorNotice error={error} variant="compact" className="field-error" />
          )}
          {!loading && config !== null && (
            <>
              <div className="setting-row">
                <div className="setting-main">
                  <div className="setting-label">{copy.enable}</div>
                  <div className="setting-desc">
                    {fillTemplate(copy.autoDetect, { adapter: detectedLabel })}
                  </div>
                </div>
                <div className="setting-control">
                  <button
                    type="button"
                    className="switch"
                    role="switch"
                    aria-checked={form.enabled}
                    data-testid="usage-config-enabled"
                    onClick={() => update('enabled', !form.enabled)}
                  >
                    <span className="sr-only">{form.enabled ? copy.disableAria : copy.enableAria}</span>
                  </button>
                </div>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="usage-config-adapter">
                  {copy.queryMethod}
                </label>
                <select
                  id="usage-config-adapter"
                  className="select"
                  data-testid="usage-config-adapter"
                  value={form.adapter}
                  onChange={(event) => update('adapter', event.target.value)}
                >
                  <option value="">{copy.auto}</option>
                  {config.adapters.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="usage-config-template">
                  {copy.template}
                </label>
                <select
                  id="usage-config-template"
                  className="select"
                  data-testid="usage-config-template"
                  value={form.template}
                  onChange={(event) => chooseTemplate(event.target.value)}
                >
                  <option value="">{copy.noTemplate}</option>
                  {templates.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </div>
              {form.template.length > 0 && (
                <div className="field">
                  <label className="field-label" htmlFor="usage-config-custom-recipe">
                    {copy.customRecipe}
                  </label>
                  <textarea
                    id="usage-config-custom-recipe"
                    className="input"
                    data-testid="usage-config-custom-recipe"
                    rows={10}
                    value={form.customRecipeJson}
                    placeholder={copy.customRecipePlaceholder}
                    onChange={(event) => {
                      const value = event.target.value;
                      setForm((previous) => ({
                        ...previous,
                        customRecipeJson: value,
                        template:
                          previous.template === '' || previous.template === 'custom'
                            ? previous.template
                            : 'custom',
                      }));
                    }}
                  />
                </div>
              )}
              <div className="field">
                <label className="field-label" htmlFor="usage-config-base-url">
                  {copy.baseUrl}
                </label>
                <input
                  id="usage-config-base-url"
                  className="input"
                  data-testid="usage-config-base-url"
                  value={form.baseUrl}
                  placeholder={copy.baseUrlPlaceholder}
                  onChange={(event) => update('baseUrl', event.target.value)}
                />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="usage-config-variant">
                  {copy.variant}
                </label>
                <select
                  id="usage-config-variant"
                  className="select"
                  data-testid="usage-config-variant"
                  value={form.variant}
                  onChange={(event) => update('variant', event.target.value)}
                >
                  <option value="">{copy.defaultVariant}</option>
                  <option value="personal">{copy.zhipuPersonal}</option>
                  <option value="team">{copy.zhipuTeam}</option>
                </select>
              </div>
              {form.variant === 'team' && (
                <>
                  <div className="field">
                    <label className="field-label" htmlFor="usage-config-org">
                      {copy.organizationId}
                    </label>
                    <input
                      id="usage-config-org"
                      className="input"
                      data-testid="usage-config-org"
                      value={form.organizationId}
                      onChange={(event) => update('organizationId', event.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="usage-config-project">
                      {copy.projectId}
                    </label>
                    <input
                      id="usage-config-project"
                      className="input"
                      data-testid="usage-config-project"
                      value={form.projectId}
                      onChange={(event) => update('projectId', event.target.value)}
                    />
                  </div>
                </>
              )}
              {needsVolcengineCredentials && (
                <>
                  <div className="field">
                    <label className="field-label" htmlFor="usage-config-ak">
                      AccessKey ID
                    </label>
                    <input
                      id="usage-config-ak"
                      className="input"
                      data-testid="usage-config-ak"
                      value={form.accessKeyId}
                      placeholder={config.hasExtraCredentials ? copy.configuredKeep : ''}
                      onChange={(event) => update('accessKeyId', event.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="usage-config-sk">
                      Secret
                    </label>
                    <input
                      id="usage-config-sk"
                      className="input"
                      type="password"
                      data-testid="usage-config-sk"
                      value={form.secretAccessKey}
                      placeholder={config.hasExtraCredentials ? copy.configuredKeep : ''}
                      onChange={(event) => update('secretAccessKey', event.target.value)}
                    />
                  </div>
                  {config.hasExtraCredentials && (
                    <label className="field checkbox">
                      <input
                        type="checkbox"
                        data-testid="usage-config-clear"
                        checked={form.clearExtraCredentials}
                        onChange={(event) =>
                          update('clearExtraCredentials', event.target.checked)
                        }
                      />
                      <span>{copy.clearCredentials}</span>
                    </label>
                  )}
                </>
              )}
            </>
          )}
        </div>
        <div className="modal-foot">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="cancel-usage-config"
            disabled={saving}
            onClick={onClose}
          >
            {m.common.cancel}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="save-usage-config"
            disabled={saving || loading || config === null}
            onClick={() => void submit()}
          >
            {saving ? m.common.saving : m.common.save}
          </button>
        </div>
      </div>
    </div>
  );
}
