import type { Dispatch, SetStateAction } from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import type { EffortLevel, AgentInfo, CustomProvider, ModelAvailability, OfficialSubscription } from '@agentgo/proto/daemon';
import type { Session } from '@agentgo/client/daemon';
import type { groupVisibleModelsByProvider, ModelRefValue } from '../lib/model-picker.js';
import type { LoadedPresetCatalog } from '../providers/catalog.js';
import type {
  ProviderDialogValue,
  ProviderOAuthFlow,
  ProviderOAuthPollResult,
} from '../providers/types.js';
import type { CloudUi } from '../lib/cloud-ui.js';
import type { NavKey } from '../shell/nav.js';
import type { SessionViewState } from '../lib/session-store.js';
import { useProviderCatalog } from './use-provider-catalog.js';
import { useModelCatalog } from './use-model-catalog.js';

export interface UseDaemonCatalogsOptions {
  client: DaemonClient | null;
  nav: NavKey;
  setAgents: Dispatch<SetStateAction<AgentInfo[]>>;
  agentId: string;
  sessions: Session[];
  selected: string | null;
  setChat: Dispatch<SetStateAction<SessionViewState>>;
  reportError: (error: unknown) => void;
  cloudUi: CloudUi | null;
  serverUrl: string;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
}

export interface UseDaemonCatalogsResult {
  models: ModelAvailability[];
  modelsAgentId: string | null;
  model: ModelRefValue | null;
  modelProviderId: string;
  effort: EffortLevel;
  setModel: Dispatch<SetStateAction<ModelRefValue | null>>;
  setModelProviderId: Dispatch<SetStateAction<string>>;
  setEffort: Dispatch<SetStateAction<EffortLevel>>;
  modelGroups: ReturnType<typeof groupVisibleModelsByProvider>;
  hiddenUnauthenticatedModels: number;
  sendBlockedReason: string | null;
  configuredDefaultKey: string;
  selectModel: (value: string) => Promise<void>;
  selectModelProvider: (providerId: string) => void;
  applyEffortToSession: (value: EffortLevel) => Promise<void>;
  updateDefaultModel: (value: string) => void;
  clearDefaultModel: () => void;
  providers: CustomProvider[];
  providerId: string | null;
  officialSubscriptions: OfficialSubscription[];
  officialAgentId: string | null;
  providerRevision: number;
  bumpProviderRevision: () => void;
  presetCatalog: LoadedPresetCatalog | null;
  providerDialog: { mode: 'create' | 'edit'; editing: CustomProvider | null } | null;
  providerDeleteTargetId: string | null;
  usageConfigProviderId: string | null;
  setProviderDialog: Dispatch<
    SetStateAction<{ mode: 'create' | 'edit'; editing: CustomProvider | null } | null>
  >;
  setProviderDeleteTargetId: Dispatch<SetStateAction<string | null>>;
  setUsageConfigProviderId: Dispatch<SetStateAction<string | null>>;
  openAddProvider: () => void;
  selectProvider: (id: string) => void;
  selectOfficialSubscription: (agentId: string) => void;
  openEditProvider: (provider: CustomProvider) => void;
  saveProvider: (value: ProviderDialogValue) => Promise<void>;
  startProviderOAuth: (presetId: string) => Promise<ProviderOAuthFlow>;
  pollProviderOAuth: (loginId: string) => Promise<ProviderOAuthPollResult>;
  deleteProvider: () => Promise<void>;
  detectAgents: () => Promise<void>;
  resetPresetCatalog: () => void;
}

/**
 * Composes model selection and provider/agent catalog hooks.
 */
export function useDaemonCatalogs({
  client,
  nav,
  setAgents,
  agentId,
  sessions,
  selected,
  setChat,
  reportError,
  cloudUi,
  serverUrl,
  storage,
}: UseDaemonCatalogsOptions): UseDaemonCatalogsResult {
  const providers = useProviderCatalog({
    client,
    nav,
    setAgents,
    reportError,
    cloudUi,
    serverUrl,
    storage,
  });
  const models = useModelCatalog({
    client,
    agentId,
    sessions,
    selected,
    setChat,
    reportError,
    providerRevision: providers.providerRevision,
  });
  return {
    ...models,
    ...providers,
  };
}
