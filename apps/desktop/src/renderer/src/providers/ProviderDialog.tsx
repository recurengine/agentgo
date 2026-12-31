import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CATEGORY_ORDER,
  findPreset,
  instantiatePreset,
  oauthProviderForPreset,
  presetRegion,
  searchPresets,
  suggestProviderName,
  type PresetCatalog,
  type ProviderCategory,
  type ProviderPreset,
} from '@agentgo/llm/presets';
import {
  authStyleFor,
  type Protocol as LlmProtocol,
  type ProviderModel,
} from '@agentgo/llm/model';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from '../lib/i18n.js';
import {
  EffortLevel,
  Protocol as ProtoProtocol,
  ProviderOauthStatus,
  type CustomProvider,
} from '@agentgo/proto/daemon';
import { ProviderMark } from '../shell/labels.js';
import type { CatalogSource } from './catalog.js';
import type {
  ProviderDialogValue,
  ProviderEndpointValue,
  ProviderModelValue,
  ProviderOAuthFlow,
  ProviderOAuthPollResult,
} from './types.js';
import { ErrorNotice } from '../shell/error-notice.js';
import { displayError, localizedErrorInfo, type ErrorInfo } from '../lib/errors.js';

const CUSTOM_PRESET_ID = '__custom__';

const PROTOCOL_TO_PROTO: Record<LlmProtocol, ProtoProtocol> = {
  anthropic_messages: ProtoProtocol.ANTHROPIC_MESSAGES,
  openai_chat: ProtoProtocol.OPENAI_CHAT,
  openai_responses: ProtoProtocol.OPENAI_RESPONSES,
  gemini_generate_content: ProtoProtocol.GEMINI_GENERATE_CONTENT,
};

const PROTO_TO_PROTOCOL: Record<number, LlmProtocol> = {
  [ProtoProtocol.ANTHROPIC_MESSAGES]: 'anthropic_messages',
  [ProtoProtocol.OPENAI_CHAT]: 'openai_chat',
  [ProtoProtocol.OPENAI_RESPONSES]: 'openai_responses',
  [ProtoProtocol.GEMINI_GENERATE_CONTENT]: 'gemini_generate_content',
};

const PROTOCOL_NAMES: Record<number, string> = {
  [ProtoProtocol.ANTHROPIC_MESSAGES]: 'Anthropic Messages',
  [ProtoProtocol.OPENAI_CHAT]: 'OpenAI Chat',
  [ProtoProtocol.OPENAI_RESPONSES]: 'OpenAI Responses',
  [ProtoProtocol.GEMINI_GENERATE_CONTENT]: 'Gemini generateContent',
};

const EFFORT_TO_PROTO: Record<string, EffortLevel> = {
  low: EffortLevel.LOW,
  medium: EffortLevel.MEDIUM,
  high: EffortLevel.HIGH,
  xhigh: EffortLevel.XHIGH,
  max: EffortLevel.MAX,
  ultra: EffortLevel.ULTRA,
  persistent: EffortLevel.PERSISTENT,
};

const DEFAULT_CAPABILITIES = {
  toolCalling: true,
  vision: false,
  reasoning: false,
  contextWindow: 128_000,
  effortLevels: ['low', 'medium', 'high'] as const,
};

export interface ProviderDialogProps {
  open: boolean;
  mode: 'create' | 'edit';
  catalog: PresetCatalog;
  source: CatalogSource;
  editing?: CustomProvider | null;
  onClose(): void;
  onSave(value: ProviderDialogValue): Promise<void>;
  onStartOAuth?: (presetId: string) => Promise<ProviderOAuthFlow>;
  onPollOAuth?: (loginId: string) => Promise<ProviderOAuthPollResult>;
}

interface EndpointForm {
  protocol: ProtoProtocol;
  baseUrl: string;
  authStyle?: string | undefined;
  authHeader?: string | undefined;
  headersText: string;
  queryText: string;
  extraBodyText: string;
  allowLoopback: boolean;
}

function formatHeaders(headers: Record<string, string> | undefined): string {
  return Object.entries(headers ?? {})
    .map(([name, value]) => `${name}: ${value}`)
    .join('\n');
}

function formatQuery(query: Record<string, string> | undefined): string {
  return Object.entries(query ?? {})
    .map(([name, value]) => `${name}=${value}`)
    .join('\n');
}

function formatExtraBody(extraBody: Record<string, unknown> | undefined): string {
  return extraBody === undefined ? '' : JSON.stringify(extraBody, null, 2);
}

function formatExtraBodyJson(json: string | undefined): string {
  if (json === undefined || json.trim().length === 0) return '';
  try {
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return JSON.stringify(parsed, null, 2);
    }
    return json;
  } catch {
    return json;
  }
}

function parseKeyValueLines(
  text: string,
  separator: ':' | '=',
): Record<string, string> | null {
  const values: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.length === 0) continue;
    const index = line.indexOf(separator);
    if (index <= 0) return null;
    const name = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim();
    if (name.length === 0) return null;
    values[name] = value;
  }
  return values;
}

function parseExtraBodyText(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return '';
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    return JSON.stringify(parsed);
  } catch {
    return null;
  }
}

function emptyEndpoint(protocol: ProtoProtocol): EndpointForm {
  return {
    protocol,
    baseUrl: '',
    headersText: '',
    queryText: '',
    extraBodyText: '',
    allowLoopback: false,
  };
}

function toProtoCapabilities(model: ProviderModel): NonNullable<ProviderModelValue['capabilities']> {
  return {
    toolCalling: model.capabilities.toolCalling,
    vision: model.capabilities.vision,
    reasoning: model.capabilities.reasoning,
    contextWindow: BigInt(model.capabilities.contextWindow),
    effortLevels: model.capabilities.effortLevels.map(
      (effort) => EFFORT_TO_PROTO[effort] ?? EffortLevel.MEDIUM,
    ),
  };
}

function toModelValue(
  model: ProviderModel,
): ProviderModelValue | null {
  const bindings: ProviderModelValue['bindings'] = [];
  for (const binding of model.bindings) {
    const protocol = PROTOCOL_TO_PROTO[binding.protocol];
    if (protocol === undefined) continue;
    bindings.push({
      protocol,
      upstreamModelId: binding.upstreamModelId ?? model.upstreamModelId,
    });
  }
  if (bindings.length === 0) return null;
  return {
    modelId: model.modelId,
    upstreamModelId: model.upstreamModelId,
    capabilities: toProtoCapabilities(model),
    bindings,
  };
}

function fromExistingModel(
  model: CustomProvider['models'][number],
): ProviderModelValue | null {
  const bindings: ProviderModelValue['bindings'] = [];
  for (const binding of model.bindings) {
    const protocol = PROTO_TO_PROTOCOL[binding.protocol];
    if (protocol === undefined) continue;
    bindings.push({
      protocol: binding.protocol,
      upstreamModelId:
        binding.upstreamModelId.length === 0 ? model.modelId : binding.upstreamModelId,
    });
  }
  if (bindings.length === 0) return null;
  return {
    modelId: model.modelId,
    upstreamModelId:
      model.upstreamModelId.length === 0 ? model.modelId : model.upstreamModelId,
    capabilities: {
      toolCalling: model.capabilities?.toolCalling ?? DEFAULT_CAPABILITIES.toolCalling,
      vision: model.capabilities?.vision ?? DEFAULT_CAPABILITIES.vision,
      reasoning: model.capabilities?.reasoning ?? DEFAULT_CAPABILITIES.reasoning,
      contextWindow:
        model.capabilities === undefined
          ? BigInt(DEFAULT_CAPABILITIES.contextWindow)
          : model.capabilities.contextWindow,
      effortLevels:
        model.capabilities === undefined
          ? DEFAULT_CAPABILITIES.effortLevels.map((effort) => EFFORT_TO_PROTO[effort] ?? EffortLevel.MEDIUM)
          : [...model.capabilities.effortLevels],
    },
    bindings,
  };
}

function endpointsFromPreset(
  presetId: string | null,
  catalog: PresetCatalog,
  regionId: string,
): EndpointForm[] {
  if (presetId === null || presetId === CUSTOM_PRESET_ID) return [];
  const preset = findPreset(catalog.presets, presetId);
  if (preset === null) return [];
  const region = presetRegion(preset, regionId);
  if (region === null) return [];
  return region.endpoints.map((endpoint) => ({
    protocol: PROTOCOL_TO_PROTO[endpoint.protocol],
    baseUrl: endpoint.baseUrl,
    ...(endpoint.authStyle === undefined ? {} : { authStyle: endpoint.authStyle }),
    ...(endpoint.authHeader === undefined ? {} : { authHeader: endpoint.authHeader }),
    headersText: formatHeaders(endpoint.headers),
    queryText: formatQuery(endpoint.query),
    extraBodyText: formatExtraBody(endpoint.extraBody),
    allowLoopback: endpoint.allowLoopback === true,
  }));
}

interface PresetFamilyView {
  key: string;
  familyId: string | null;
  name: string;
  presets: ProviderPreset[];
  totalVariants: number;
}

function buildPresetFamilies(
  presets: readonly ProviderPreset[],
  catalogPresets: readonly ProviderPreset[],
): PresetFamilyView[] {
  const totalByFamily = new Map<string, number>();
  for (const preset of catalogPresets) {
    if (preset.familyId === undefined || preset.familyId.length === 0) continue;
    totalByFamily.set(preset.familyId, (totalByFamily.get(preset.familyId) ?? 0) + 1);
  }
  const families = new Map<string, PresetFamilyView>();
  for (const preset of presets) {
    const familyId = preset.familyId;
    const totalVariants =
      familyId === undefined ? 1 : (totalByFamily.get(familyId) ?? 1);
    const isFamily = familyId !== undefined && totalVariants > 1;
    const key = isFamily ? `family:${familyId}` : `preset:${preset.presetId}`;
    const existing = families.get(key);
    if (existing !== undefined) {
      existing.presets.push(preset);
    } else {
      families.set(key, {
        key,
        familyId: isFamily ? familyId : null,
        name: isFamily ? preset.familyName ?? preset.name : preset.name,
        presets: [preset],
        totalVariants,
      });
    }
  }
  return [...families.values()];
}

export function ProviderDialog({
  open,
  mode,
  catalog,
  source,
  editing = null,
  onClose,
  onSave,
  onStartOAuth,
  onPollOAuth,
}: ProviderDialogProps): React.ReactElement | null {
  const m = useMessages();
  const copy = m.desktop.providers.dialog;
  const [query, setQuery] = useState('');
  const [presetMenuOpen, setPresetMenuOpen] = useState(false);
  const [expandedFamilyId, setExpandedFamilyId] = useState<string | null>(null);
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [regionId, setRegionId] = useState('');
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [endpoints, setEndpoints] = useState<EndpointForm[]>([]);
  const [modelIds, setModelIds] = useState<string[]>([]);
  const [newModelId, setNewModelId] = useState('');
  const [error, setError] = useState<string | ErrorInfo | null>(null);
  const [saving, setSaving] = useState(false);
  const [credentialRef, setCredentialRef] = useState('');
  const [oauthFlow, setOauthFlow] = useState<ProviderOAuthFlow | null>(null);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [oauthError, setOauthError] = useState<string | ErrorInfo | null>(null);
  const oauthTimer = useRef<number | null>(null);
  const oauthGeneration = useRef(0);

  const selectedPreset = useMemo(
    () =>
      selectedPresetId === null || selectedPresetId === CUSTOM_PRESET_ID
        ? null
        : findPreset(catalog.presets, selectedPresetId),
    [catalog.presets, selectedPresetId],
  );
  const selectedPresetLabel =
    selectedPresetId === null
      ? ''
      : selectedPresetId === CUSTOM_PRESET_ID
        ? copy.customProvider
        : selectedPreset?.name ?? copy.selected;
  const oauthPresetId =
    mode === 'edit'
      ? editing?.presetId ?? ''
      : selectedPresetId === null || selectedPresetId === CUSTOM_PRESET_ID
        ? ''
        : selectedPresetId;
  const oauthConfig = oauthPresetId.length > 0 ? oauthProviderForPreset(oauthPresetId) : null;
  const isOAuth = oauthConfig !== null;

  function clearOauthTimer(): void {
    if (oauthTimer.current !== null) {
      window.clearTimeout(oauthTimer.current);
      oauthTimer.current = null;
    }
  }

  function resetOauthState(): void {
    oauthGeneration.current += 1;
    clearOauthTimer();
    setCredentialRef('');
    setOauthFlow(null);
    setOauthBusy(false);
    setOauthError(null);
  }

  function cancelOAuth(): void {
    oauthGeneration.current += 1;
    clearOauthTimer();
    setOauthFlow(null);
    setOauthBusy(false);
  }

  useEffect(() => {
    oauthGeneration.current += 1;
    clearOauthTimer();
    if (!open) {
      return;
    }
    setError(null);
    setQuery('');
    setNewModelId('');
    setPresetMenuOpen(false);
    setExpandedFamilyId(null);
    setCredentialRef('');
    setOauthFlow(null);
    setOauthBusy(false);
    setOauthError(null);
    if (mode === 'edit' && editing !== null) {
      setSelectedPresetId(null);
      setRegionId(editing.regionId);
      setName(editing.name);
      setNameTouched(true);
      setApiKey('');
      setEndpoints(
        editing.endpoints.map((endpoint) => ({
          protocol: endpoint.protocol,
          baseUrl: endpoint.baseUrl,
          ...(endpoint.authStyle.length === 0 ? {} : { authStyle: endpoint.authStyle }),
          ...((endpoint.authHeader ?? '').length === 0 ? {} : { authHeader: endpoint.authHeader }),
          headersText: formatHeaders(endpoint.headers),
          queryText: formatQuery(endpoint.query),
          extraBodyText: formatExtraBodyJson(endpoint.extraBodyJson),
          allowLoopback: endpoint.allowLoopback === true,
        })),
      );
      setModelIds(editing.models.map((model) => model.modelId));
      return;
    }
    setSelectedPresetId(null);
    setRegionId('');
    setName('');
    setNameTouched(false);
    setApiKey('');
    setEndpoints([]);
    setModelIds([]);
  }, [editing, mode, open]);

  useEffect(() => {
    return () => {
      oauthGeneration.current += 1;
      clearOauthTimer();
    };
  }, []);

  if (!open) return null;

  const choosePreset = (presetId: string): void => {
    setError(null);
    setQuery('');
    setPresetMenuOpen(false);
    setExpandedFamilyId(null);
    resetOauthState();
    if (presetId === CUSTOM_PRESET_ID) {
      setSelectedPresetId(CUSTOM_PRESET_ID);
      setRegionId('');
      setEndpoints([emptyEndpoint(ProtoProtocol.ANTHROPIC_MESSAGES)]);
      setModelIds([]);
      if (!nameTouched) setName('');
      return;
    }
    const preset = findPreset(catalog.presets, presetId);
    if (preset === null) return;
    const region = presetRegion(preset, undefined) ?? preset.regions[0];
    if (region === undefined) return;
    setSelectedPresetId(presetId);
    setRegionId(region.regionId);
    setEndpoints(endpointsFromPreset(presetId, catalog, region.regionId));
    setModelIds(preset.models.map((model) => model.modelId));
    if (!nameTouched) setName(suggestProviderName(preset, region));
  };

  const resetPresetSelection = (): void => {
    setSelectedPresetId(null);
    setRegionId('');
    setEndpoints([]);
    setModelIds([]);
    resetOauthState();
    if (!nameTouched) setName('');
  };

  const chooseRegion = (nextRegionId: string): void => {
    setRegionId(nextRegionId);
    setEndpoints(endpointsFromPreset(selectedPresetId, catalog, nextRegionId));
    if (!nameTouched && selectedPreset !== null) {
      const region = presetRegion(selectedPreset, nextRegionId);
      if (region !== null) setName(suggestProviderName(selectedPreset, region));
    }
  };

  const updateEndpoint = (index: number, patch: Partial<EndpointForm>): void => {
    setEndpoints((previous) =>
      previous.map((endpoint, current) =>
        current === index ? { ...endpoint, ...patch } : endpoint,
      ),
    );
  };

  const removeEndpoint = (index: number): void => {
    setEndpoints((previous) => previous.filter((_, current) => current !== index));
  };

  const addEndpoint = (): void => {
    const used = new Set(endpoints.map((endpoint) => endpoint.protocol));
    const protocol =
      [ProtoProtocol.ANTHROPIC_MESSAGES, ProtoProtocol.OPENAI_CHAT, ProtoProtocol.OPENAI_RESPONSES, ProtoProtocol.GEMINI_GENERATE_CONTENT].find(
        (candidate) => !used.has(candidate),
      ) ?? ProtoProtocol.OPENAI_CHAT;
    setEndpoints((previous) => [...previous, emptyEndpoint(protocol)]);
  };

  const addModel = (): void => {
    const modelId = newModelId.trim();
    if (modelId.length === 0) return;
    setModelIds((previous) =>
      previous.includes(modelId) ? previous : [...previous, modelId],
    );
    setNewModelId('');
  };

  const removeModel = (modelId: string): void => {
    setModelIds((previous) => previous.filter((candidate) => candidate !== modelId));
  };

  const buildModels = (): ProviderModelValue[] => {
    if (mode === 'edit' && editing !== null) {
      const existing = new Map(
        editing.models
          .map((model) => [model.modelId, fromExistingModel(model)] as const)
          .filter((entry): entry is readonly [string, ProviderModelValue] => entry[1] !== null),
      );
      return modelIds
        .map((modelId) => {
          const preserved = existing.get(modelId);
          if (preserved !== undefined) return preserved;
          return defaultModelValue(modelId);
        })
        .filter((model): model is ProviderModelValue => model !== null);
    }
    if (selectedPreset !== null && selectedPresetId !== CUSTOM_PRESET_ID) {
      const instance = instantiatePreset(selectedPreset, regionId, {
        name,
        models: modelIds,
      });
      return instance.models
        .map((model) => toModelValue(model))
        .filter((model): model is ProviderModelValue => model !== null);
    }
    return modelIds
      .map((modelId) => defaultModelValue(modelId))
      .filter((model): model is ProviderModelValue => model !== null);
  };

  const defaultModelValue = (modelId: string): ProviderModelValue | null => {
    const bindings = endpoints
      .map((endpoint) => ({
        protocol: endpoint.protocol,
        upstreamModelId: modelId,
      }));
    if (bindings.length === 0) return null;
    return {
      modelId,
      upstreamModelId: modelId,
      bindings,
    };
  };

  function scheduleOAuthPoll(flow: ProviderOAuthFlow, generation: number): void {
    if (generation !== oauthGeneration.current) return;
    clearOauthTimer();
    if (flow.expiresAt <= Date.now()) {
      setOauthFlow(null);
      setOauthBusy(false);
      setOauthError(localizedErrorInfo(copy.oauthExpired));
      return;
    }
    oauthTimer.current = window.setTimeout(
      () => void pollOAuth(flow, generation),
      Math.max(1, flow.intervalSeconds) * 1000,
    );
  }

  async function pollOAuth(flow: ProviderOAuthFlow, generation: number): Promise<void> {
    if (onPollOAuth === undefined) return;
    if (generation !== oauthGeneration.current) return;
    try {
      const response = await onPollOAuth(flow.loginId);
      if (generation !== oauthGeneration.current) return;
      if (
        response.status === ProviderOauthStatus.PENDING ||
        response.status === ProviderOauthStatus.SLOW_DOWN
      ) {
        const fallback =
          flow.intervalSeconds +
          (response.status === ProviderOauthStatus.SLOW_DOWN ? 5 : 0);
        const next = {
          ...flow,
          intervalSeconds: response.intervalSeconds > 0 ? response.intervalSeconds : fallback,
        };
        setOauthFlow(next);
        scheduleOAuthPoll(next, generation);
        return;
      }
      if (response.status === ProviderOauthStatus.AUTHORIZED) {
        if (response.credentialRef.length === 0) {
          clearOauthTimer();
          setOauthFlow(null);
          setOauthBusy(false);
          setOauthError(localizedErrorInfo(copy.oauthFailed));
          return;
        }
        clearOauthTimer();
        setCredentialRef(response.credentialRef);
        setOauthFlow(null);
        setOauthBusy(false);
        setOauthError(null);
        return;
      }
      clearOauthTimer();
      setOauthFlow(null);
      setOauthBusy(false);
      if (response.status === ProviderOauthStatus.EXPIRED) {
        setOauthError(localizedErrorInfo(copy.oauthExpired));
      } else if (response.status === ProviderOauthStatus.DENIED) {
        setOauthError(localizedErrorInfo(copy.oauthDenied));
      } else {
        setOauthError(localizedErrorInfo(copy.oauthFailed));
      }
    } catch (caught) {
      if (generation !== oauthGeneration.current) return;
      clearOauthTimer();
      setOauthFlow(null);
      setOauthBusy(false);
      setOauthError(displayError(caught, copy.oauthFailed));
    }
  }

  async function startOAuth(): Promise<void> {
    if (onStartOAuth === undefined || oauthPresetId.length === 0) return;
    const generation = oauthGeneration.current + 1;
    oauthGeneration.current = generation;
    clearOauthTimer();
    setOauthBusy(true);
    setOauthError(null);
    setOauthFlow(null);
    try {
      const flow = await onStartOAuth(oauthPresetId);
      if (generation !== oauthGeneration.current) return;
      const normalized: ProviderOAuthFlow = {
        ...flow,
        expiresAt: Number(flow.expiresAt),
        intervalSeconds: flow.intervalSeconds > 0 ? flow.intervalSeconds : 5,
      };
      setOauthFlow(normalized);
      setOauthBusy(false);
      if (normalized.verificationUri.length > 0) {
        window.open(normalized.verificationUri, '_blank', 'noopener,noreferrer');
      }
      scheduleOAuthPoll(normalized, generation);
    } catch (caught) {
      if (generation !== oauthGeneration.current) return;
      setOauthBusy(false);
      setOauthError(displayError(caught, copy.oauthFailed));
    }
  }

  const save = async (): Promise<void> => {
    setError(null);
    if (mode === 'create' && selectedPresetId === null) {
      setError(localizedErrorInfo(copy.selectProvider));
      return;
    }
    if (name.trim().length === 0) {
      setError(localizedErrorInfo(copy.fillName));
      return;
    }
    if (endpoints.length === 0 || endpoints.some((endpoint) => endpoint.baseUrl.trim().length === 0)) {
      setError(localizedErrorInfo(copy.needEndpoint));
      return;
    }
    if (modelIds.length === 0) {
      setError(localizedErrorInfo(copy.needModel));
      return;
    }
    const endpointValues: ProviderEndpointValue[] = [];
    for (const endpoint of endpoints) {
      const headers = parseKeyValueLines(endpoint.headersText, ':');
      if (headers === null) {
        setError(localizedErrorInfo(copy.invalidHeaders));
        return;
      }
      const query = parseKeyValueLines(endpoint.queryText, '=');
      if (query === null) {
        setError(localizedErrorInfo(copy.invalidQuery));
        return;
      }
      const extraBodyJson = parseExtraBodyText(endpoint.extraBodyText);
      if (extraBodyJson === null) {
        setError(localizedErrorInfo(copy.invalidExtraBody));
        return;
      }
      const authHeader = endpoint.authStyle === 'header' ? endpoint.authHeader?.trim() ?? '' : '';
      if (endpoint.authStyle === 'header' && authHeader.length === 0) {
        setError(localizedErrorInfo(copy.fillAuthHeader));
        return;
      }
      endpointValues.push({
        protocol: endpoint.protocol,
        baseUrl: endpoint.baseUrl.trim(),
        ...(endpoint.authStyle === undefined || endpoint.authStyle.length === 0
          ? {}
          : { authStyle: endpoint.authStyle }),
        ...(authHeader.length === 0 ? {} : { authHeader }),
        ...(Object.keys(headers).length === 0 ? {} : { headers }),
        ...(Object.keys(query).length === 0 ? {} : { query }),
        ...(extraBodyJson.length === 0 ? {} : { extraBodyJson }),
        ...(endpoint.allowLoopback ? { allowLoopback: true } : {}),
      });
    }
    const endpointUsesNoAuth = (endpoint: EndpointForm): boolean => {
      if (endpoint.authStyle !== undefined && endpoint.authStyle.length > 0) {
        return endpoint.authStyle === 'none';
      }
      const protocol = PROTO_TO_PROTOCOL[endpoint.protocol];
      return protocol === undefined ? false : authStyleFor(protocol) === 'none';
    };
    const hasExistingProviderKey = (editing?.keyRef ?? '').length > 0;
    const keyProvided = apiKey.trim().length > 0;
    const oauthSatisfied =
      !isOAuth ||
      credentialRef.length > 0 ||
      (mode === 'edit' && hasExistingProviderKey);
    if (!oauthSatisfied) {
      setError(localizedErrorInfo(copy.oauthLoginRequired));
      return;
    }
    const requiresNewKey = endpoints.some((endpoint) => {
      if (endpointUsesNoAuth(endpoint)) return false;
      if (mode === 'edit' && editing !== null) {
        const existingEndpoint = editing.endpoints.find(
          (candidate) => candidate.protocol === endpoint.protocol,
        );
        if ((existingEndpoint?.keyRef ?? '').length > 0) return false;
        if (hasExistingProviderKey && !keyProvided) return false;
      }
      return !keyProvided;
    });
    if (!isOAuth && requiresNewKey) {
      setError(localizedErrorInfo(copy.fillApiKey));
      return;
    }
    const models = buildModels();
    if (models.length === 0) {
      setError(localizedErrorInfo(copy.missingProtocol));
      return;
    }
    let defaultModelId = '';
    let defaultEffort = EffortLevel.UNSPECIFIED;
    if (mode === 'edit' && editing !== null) {
      defaultModelId = editing.defaultModelId;
      defaultEffort = editing.defaultEffort;
    } else if (selectedPreset !== null && selectedPresetId !== CUSTOM_PRESET_ID) {
      const instance = instantiatePreset(selectedPreset, regionId, {
        name,
        models: modelIds,
      });
      defaultModelId = instance.defaultModelId ?? '';
      defaultEffort =
        instance.defaultEffort === undefined
          ? EffortLevel.UNSPECIFIED
          : (EFFORT_TO_PROTO[instance.defaultEffort] ?? EffortLevel.UNSPECIFIED);
    }
    const value: ProviderDialogValue = {
      ...(editing === null ? {} : { providerId: editing.providerId }),
      name: name.trim(),
      apiKey: isOAuth ? '' : apiKey.trim(),
      ...(isOAuth && credentialRef.length > 0 ? { credentialRef } : {}),
      presetId:
        mode === 'edit'
          ? editing?.presetId ?? ''
          : selectedPresetId === CUSTOM_PRESET_ID
            ? ''
            : selectedPresetId ?? '',
      regionId: mode === 'edit' ? editing?.regionId ?? '' : regionId,
      category:
        mode === 'edit'
          ? editing?.category ?? ''
          : selectedPreset?.category ?? '',
      endpoints: endpointValues,
      models,
      defaultModelId,
      defaultEffort,
    };
    setSaving(true);
    try {
      await onSave(value);
    } catch (caught) {
      setError(displayError(caught, copy.saveFailed));
    } finally {
      setSaving(false);
    }
  };

  const visiblePresets = searchPresets(catalog.presets, query);
  const grouped = CATEGORY_ORDER.map((category: ProviderCategory) => ({
    category,
    families: buildPresetFamilies(
      visiblePresets.filter((preset) => preset.category === category),
      catalog.presets,
    ),
  })).filter((group) => group.families.length > 0);
  const editingPresetName =
    mode === 'edit' && editing !== null
      ? editing.presetId.length === 0
        ? copy.customProvider
        : findPreset(catalog.presets, editing.presetId)?.name ?? editing.presetId
      : '';
  const fieldsEnabled = mode === 'edit' || selectedPresetId !== null;
  const endpointsNeedKey = endpoints.some((endpoint) => {
    if (endpoint.authStyle !== undefined && endpoint.authStyle.length > 0) {
      return endpoint.authStyle !== 'none';
    }
    const protocol = PROTO_TO_PROTOCOL[endpoint.protocol];
    return protocol === undefined ? true : authStyleFor(protocol) !== 'none';
  });

  return (
    <div className="modal-layer is-open" data-testid="provider-dialog">
      <div className="modal" role="dialog" aria-modal="true" aria-label={copy.addTitle}>
        <div className="modal-head">
          <div>
            <div className="modal-title">{mode === 'edit' ? copy.editTitle : copy.addTitle}</div>
            {mode === 'edit' && (
              <div className="modal-sub">
                {copy.editHint}
              </div>
            )}
          </div>
          <button type="button" className="btn btn-ghost btn-sm" data-testid="close-provider" onClick={onClose}>
            {m.common.close}
          </button>
        </div>
        <div className="modal-body">
          {source !== 'server' && (
            <div className="callout" data-testid="catalog-source">
              <span>
                {source === 'cache'
                  ? copy.catalogCache
                  : copy.catalogBuiltin}
              </span>
            </div>
          )}
          <div className="form-grid">
            <div className="field">
              <label htmlFor="preset-search">{copy.providerLabel}</label>
              <div
                className="provider-combobox"
                onBlur={(event) => {
                  if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                  setPresetMenuOpen(false);
                }}
              >
                <input
                  id="preset-search"
                  className="input"
                  data-testid="preset-search"
                  placeholder={mode === 'edit' ? copy.presetSource : copy.searchPlaceholder}
                  value={
                    mode === 'edit'
                      ? editingPresetName
                      : selectedPresetId === null
                        ? query
                        : selectedPresetLabel
                  }
                  disabled={mode === 'edit'}
                  onFocus={(event) => {
                    if (mode !== 'create') return;
                    if (selectedPresetId !== null) event.currentTarget.select();
                    setPresetMenuOpen(true);
                  }}
                  onClick={() => {
                    if (mode === 'create') setPresetMenuOpen(true);
                  }}
                  onChange={(event) => {
                    const next = event.target.value;
                    if (selectedPresetId !== null) {
                      resetPresetSelection();
                      setQuery(
                        next.startsWith(selectedPresetLabel)
                          ? next.slice(selectedPresetLabel.length)
                          : next,
                      );
                    } else {
                      setQuery(next);
                    }
                    setPresetMenuOpen(true);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') setPresetMenuOpen(false);
                    if (
                      event.key === 'Enter' &&
                      mode === 'create' &&
                      visiblePresets.length === 1 &&
                      visiblePresets[0] !== undefined
                    ) {
                      event.preventDefault();
                      choosePreset(visiblePresets[0].presetId);
                    }
                  }}
                />
                {mode === 'create' && (
                  <button
                    type="button"
                    className="provider-combobox-toggle"
                    aria-label={presetMenuOpen ? copy.collapseList : copy.expandList}
                    onClick={() => setPresetMenuOpen((open) => !open)}
                  >
                    ▾
                  </button>
                )}
                {mode === 'create' && presetMenuOpen && (
                  <div className="provider-combobox-menu" data-testid="preset-menu">
                    <div className="provider-preset-list">
                      {grouped.map((group) => (
                        <div key={group.category} className="provider-preset-group">
                          <div className="field-label">{m.common.providerCategories[group.category]}</div>
                          {group.families.map((family) => {
                            if (family.familyId === null) {
                              const preset = family.presets[0];
                              if (preset === undefined) return null;
                              return (
                                <button
                                  key={family.key}
                                  type="button"
                                  className="provider-preset-item"
                                  data-testid={`preset-${preset.presetId}`}
                                  onMouseDown={(event) => event.preventDefault()}
                                  onClick={() => choosePreset(preset.presetId)}
                                >
                                  <ProviderMark
                                    providerId={preset.presetId}
                                    presetId={preset.presetId}
                                    name={preset.name}
                                    size="sm"
                                  />
                                  <span className="row-main">
                                    <span className="row-title">{preset.name}</span>
                                    <span className="row-sub">
                                      {preset.regions.length > 1
                                        ? fillTemplate(copy.regionCount, { n: preset.regions.length })
                                        : preset.regions[0]?.name ?? copy.defaultRegion}
                                      {' · '}
                                      {fillTemplate(copy.modelCount, { n: preset.models.length })}
                                    </span>
                                  </span>
                                </button>
                              );
                            }
                            const first = family.presets[0];
                            const showVariants =
                              expandedFamilyId === family.familyId || query.trim().length > 0;
                            return (
                              <div key={family.key} className="provider-preset-family">
                                <button
                                  type="button"
                                  className="provider-preset-item provider-preset-family-head"
                                  data-testid={`preset-family-${family.familyId}`}
                                  aria-expanded={showVariants}
                                  onMouseDown={(event) => event.preventDefault()}
                                  onClick={() =>
                                    setExpandedFamilyId(
                                      expandedFamilyId === family.familyId ? null : family.familyId,
                                    )
                                  }
                                >
                                  {first === undefined ? null : (
                                    <ProviderMark
                                      providerId={first.presetId}
                                      presetId={first.presetId}
                                      name={family.name}
                                      size="sm"
                                    />
                                  )}
                                  <span className="row-main">
                                    <span className="row-title">{family.name}</span>
                                    <span className="row-sub">
                                      {fillTemplate(copy.variantCount, {
                                        n: family.totalVariants,
                                      })}
                                    </span>
                                  </span>
                                  <span className="provider-preset-caret" aria-hidden="true" />
                                </button>
                                {showVariants && (
                                  <div className="provider-preset-family-children">
                                    {family.presets.map((preset) => (
                                      <button
                                        key={preset.presetId}
                                        type="button"
                                        className="provider-preset-item provider-preset-variant"
                                        data-testid={`preset-${preset.presetId}`}
                                        onMouseDown={(event) => event.preventDefault()}
                                        onClick={() => choosePreset(preset.presetId)}
                                      >
                                        <span className="row-main">
                                          <span className="row-title">
                                            {preset.variantLabel ?? preset.name}
                                          </span>
                                          <span className="row-sub">
                                            {preset.regions.length > 1
                                              ? fillTemplate(copy.regionCount, {
                                                  n: preset.regions.length,
                                                })
                                              : preset.regions[0]?.name ?? copy.defaultRegion}
                                            {' · '}
                                            {fillTemplate(copy.modelCount, {
                                              n: preset.models.length,
                                            })}
                                          </span>
                                        </span>
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      ))}
                      <button
                        type="button"
                        className="provider-preset-item"
                        data-testid="preset-custom"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => choosePreset(CUSTOM_PRESET_ID)}
                      >
                        <span className="row-main">
                          <span className="row-title">{copy.customProvider}</span>
                          <span className="row-sub">{copy.manualProvider}</span>
                        </span>
                      </button>
                      {visiblePresets.length === 0 && (
                        <div className="field-hint">{copy.noMatch}</div>
                      )}
                    </div>
                  </div>
                )}
              </div>
              {mode === 'edit' ? (
                <div className="field-hint">{fillTemplate(copy.presetHint, { name: editingPresetName })}</div>
              ) : selectedPresetId === null ? (
                <div className="field-hint">{copy.searchHint}</div>
              ) : null}
            </div>
            {(
              <>
                {selectedPreset !== null && selectedPreset.regions.length > 1 && (
                  <div className="field">
                    <span className="field-label">{copy.region}</span>
                    <div className="toolbar">
                      {selectedPreset.regions.map((region) => (
                        <button
                          key={region.regionId}
                          type="button"
                          className={region.regionId === regionId ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm'}
                          data-testid={`region-${region.regionId}`}
                          onClick={() => chooseRegion(region.regionId)}
                        >
                          {region.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="field">
                  <label htmlFor="provider-name">{copy.displayName}</label>
                  <input
                    id="provider-name"
                    className="input"
                    data-testid="provider-name"
                    placeholder={copy.namePlaceholder}
                    disabled={!fieldsEnabled}
                    value={name}
                    onChange={(event) => {
                      setName(event.target.value);
                      setNameTouched(true);
                    }}
                  />
                </div>
                {isOAuth ? (
                  <div className="field" data-testid="provider-oauth">
                    <span className="field-label">{copy.oauthLabel}</span>
                    {oauthFlow !== null ? (
                      <>
                        <div className="field-hint" data-testid="provider-oauth-wait">
                          {copy.oauthWaiting}
                        </div>
                        <div className="provider-oauth-row">
                          <span>{copy.oauthCode}</span>
                          <code className="code-inline" data-testid="provider-oauth-code">
                            {oauthFlow.userCode}
                          </code>
                        </div>
                        <div className="field-hint" data-testid="provider-oauth-uri">
                          {oauthFlow.verificationUri}
                        </div>
                        <div className="toolbar">
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            data-testid="provider-oauth-cancel"
                            onClick={cancelOAuth}
                          >
                            {copy.oauthCancel}
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        {credentialRef.length > 0 ||
                        (mode === 'edit' && (editing?.keyRef ?? '').length > 0) ? (
                          <div className="field-hint" data-testid="provider-oauth-status">
                            {copy.oauthLoggedIn}
                          </div>
                        ) : null}
                        <div className="toolbar">
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            data-testid="provider-oauth-start"
                            disabled={!fieldsEnabled || oauthBusy}
                            onClick={() => void startOAuth()}
                          >
                            {oauthBusy
                              ? m.common.loading
                              : credentialRef.length > 0 ||
                                  (mode === 'edit' && (editing?.keyRef ?? '').length > 0)
                                ? copy.oauthRelogin
                                : copy.oauthLogin}
                          </button>
                        </div>
                      </>
                    )}
                    {oauthError !== null && (
                      <ErrorNotice
                        error={oauthError}
                        testID="provider-oauth-error"
                        variant="compact"
                        className="field-error"
                      />
                    )}
                  </div>
                ) : (
                  <div className="field">
                    <label htmlFor="provider-api-key">API Key</label>
                    <input
                      id="provider-api-key"
                      className="input"
                      data-testid="provider-api-key"
                      type="password"
                      placeholder={mode === 'edit' ? copy.apiKeyPlaceholderEdit : 'sk-...'}
                      disabled={!fieldsEnabled}
                      value={apiKey}
                      onChange={(event) => setApiKey(event.target.value)}
                    />
                    {fieldsEnabled && endpoints.length > 0 && !endpointsNeedKey && (
                      <div className="field-hint" data-testid="provider-api-key-hint">
                        {copy.apiKeyOptional}
                      </div>
                    )}
                  </div>
                )}
                <div className="field">
                  <span className="field-label">{copy.endpointLabel}</span>
                  <div className="provider-endpoint-list">
                    {endpoints.map((endpoint, index) => (
                      <div key={`${endpoint.protocol}-${index}`} className="provider-endpoint-card">
                        <div className="provider-endpoint-row">
                          <select
                            className="select"
                            data-testid={`provider-endpoint-protocol-${index}`}
                            value={endpoint.protocol}
                            disabled={!fieldsEnabled || selectedPreset !== null}
                            onChange={(event) =>
                              updateEndpoint(index, {
                                protocol: Number(event.target.value) as ProtoProtocol,
                              })
                            }
                          >
                            {Object.entries(PROTOCOL_NAMES).map(([protocol, label]) => (
                              <option key={protocol} value={protocol}>
                                {label}
                              </option>
                            ))}
                          </select>
                          <input
                            className="input"
                            data-testid={`provider-endpoint-${index}`}
                            placeholder="Base URL"
                            disabled={!fieldsEnabled}
                            value={endpoint.baseUrl}
                            onChange={(event) =>
                              updateEndpoint(index, { baseUrl: event.target.value })
                            }
                          />
                          {fieldsEnabled && selectedPreset === null && endpoints.length > 1 && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              data-testid={`remove-endpoint-${index}`}
                              onClick={() => removeEndpoint(index)}
                            >
                              {copy.remove}
                            </button>
                          )}
                        </div>
                        {fieldsEnabled && (
                          <div className="provider-endpoint-auth-row">
                            <select
                              className="select"
                              aria-label={copy.authStyle}
                              data-testid={`provider-endpoint-auth-style-${index}`}
                              value={endpoint.authStyle ?? ''}
                              onChange={(event) => {
                                const value = event.target.value;
                                updateEndpoint(index, {
                                  authStyle: value.length === 0 ? undefined : value,
                                  ...(value === 'header' ? {} : { authHeader: undefined }),
                                });
                              }}
                            >
                              <option value="">{copy.authStyleDefault}</option>
                              <option value="bearer">{copy.authStyleBearer}</option>
                              <option value="x-api-key">{copy.authStyleXApiKey}</option>
                              <option value="x-goog-api-key">{copy.authStyleXGoogApiKey}</option>
                              <option value="header">{copy.authStyleHeader}</option>
                              <option value="none">{copy.authStyleNone}</option>
                            </select>
                            {endpoint.authStyle === 'header' && (
                              <input
                                className="input"
                                aria-label={copy.authHeaderLabel}
                                data-testid={`provider-endpoint-auth-header-${index}`}
                                placeholder={copy.authHeaderPlaceholder}
                                value={endpoint.authHeader ?? ''}
                                onChange={(event) =>
                                  updateEndpoint(index, { authHeader: event.target.value })
                                }
                              />
                            )}
                          </div>
                        )}
                        {fieldsEnabled && (
                          <details
                            className="provider-endpoint-advanced"
                            data-testid={`provider-endpoint-advanced-${index}`}
                          >
                            <summary>{copy.advanced}</summary>
                            <div className="provider-endpoint-advanced-grid">
                              <label className="field">
                                <span className="field-label">{copy.extraHeaders}</span>
                                <textarea
                                  className="input"
                                  data-testid={`provider-endpoint-headers-${index}`}
                                  placeholder={copy.extraHeadersPlaceholder}
                                  value={endpoint.headersText}
                                  onChange={(event) =>
                                    updateEndpoint(index, { headersText: event.target.value })
                                  }
                                />
                              </label>
                              <label className="field">
                                <span className="field-label">{copy.extraQuery}</span>
                                <textarea
                                  className="input"
                                  data-testid={`provider-endpoint-query-${index}`}
                                  placeholder={copy.extraQueryPlaceholder}
                                  value={endpoint.queryText}
                                  onChange={(event) =>
                                    updateEndpoint(index, { queryText: event.target.value })
                                  }
                                />
                              </label>
                              <label className="field">
                                <span className="field-label">{copy.extraBody}</span>
                                <textarea
                                  className="input"
                                  data-testid={`provider-endpoint-extra-body-${index}`}
                                  placeholder={copy.extraBodyPlaceholder}
                                  value={endpoint.extraBodyText}
                                  onChange={(event) =>
                                    updateEndpoint(index, { extraBodyText: event.target.value })
                                  }
                                />
                              </label>
                              <label className="provider-endpoint-checkbox">
                                <input
                                  type="checkbox"
                                  data-testid={`provider-endpoint-loopback-${index}`}
                                  checked={endpoint.allowLoopback}
                                  onChange={(event) =>
                                    updateEndpoint(index, {
                                      allowLoopback: event.target.checked,
                                    })
                                  }
                                />
                                <span>{copy.allowLoopback}</span>
                              </label>
                            </div>
                          </details>
                        )}
                      </div>
                    ))}
                    {fieldsEnabled && selectedPreset === null && (
                      <button type="button" className="btn btn-ghost btn-sm" data-testid="add-endpoint" onClick={addEndpoint}>
                        {copy.addEndpoint}
                      </button>
                    )}
                    {endpoints.length === 0 && (
                      <div className="field-hint">
                        {fieldsEnabled
                          ? copy.noEndpoints
                          : copy.endpointsAuto}
                      </div>
                    )}
                  </div>
                </div>
                <div className="field">
                  <span className="field-label">{copy.modelsLabel}</span>
                  <div className="provider-model-list">
                    {modelIds.map((modelId) => (
                      <span key={modelId} className="tag" data-testid={`provider-model-${modelId}`}>
                        {modelId}
                        <button
                          type="button"
                          className="model-remove"
                          aria-label={fillTemplate(copy.removeModel, { id: modelId })}
                          disabled={!fieldsEnabled}
                          onClick={() => removeModel(modelId)}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                  {modelIds.length === 0 && (
                    <div className="field-hint">
                      {fieldsEnabled
                        ? copy.noModels
                        : copy.modelsAuto}
                    </div>
                  )}
                  <div className="toolbar">
                    <input
                      className="input"
                      data-testid="provider-model-input"
                      placeholder={copy.modelPlaceholder}
                      disabled={!fieldsEnabled}
                      value={newModelId}
                      onChange={(event) => setNewModelId(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          addModel();
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      data-testid="add-provider-model"
                      disabled={!fieldsEnabled}
                      onClick={addModel}
                    >
                      {copy.addModelButton}
                    </button>
                  </div>
                </div>
                {error !== null && (
                  <ErrorNotice
                    error={error}
                    testID="provider-error"
                    variant="compact"
                    className="field-error"
                  />
                )}
              </>
            )}
          </div>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn btn-ghost" data-testid="cancel-provider" onClick={onClose}>
            {m.common.cancel}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="save-provider"
            disabled={saving}
            onClick={() => void save()}
          >
            {saving ? m.common.saving : m.common.save}
          </button>
        </div>
      </div>
    </div>
  );
}
