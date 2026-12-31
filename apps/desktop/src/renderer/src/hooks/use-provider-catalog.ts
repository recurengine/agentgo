import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import { useMessages } from '../lib/i18n.js';
import { localizedError, localizedErrorInfo } from '../lib/errors.js';
import type {
  AgentInfo,
  CustomProvider,
  OfficialSubscription,
} from '@agentgo/proto/daemon';
import { loadProviderCatalog, type LoadedPresetCatalog } from '../providers/catalog.js';
import type {
  ProviderDialogValue,
  ProviderOAuthFlow,
  ProviderOAuthPollResult,
} from '../providers/types.js';
import type { CloudUi } from '../lib/cloud-ui.js';
import type { NavKey } from '../shell/nav.js';

export interface UseProviderCatalogOptions {
  client: DaemonClient | null;
  nav: NavKey;
  setAgents: Dispatch<SetStateAction<AgentInfo[]>>;
  reportError: (error: unknown) => void;
  cloudUi: CloudUi | null;
  serverUrl: string;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
}

export interface ProviderCatalogController {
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

/** Owns provider catalogs, provider CRUD, official subscriptions and agent detection. */
export function useProviderCatalog({
  client,
  nav,
  setAgents,
  reportError,
  cloudUi,
  serverUrl,
  storage,
}: UseProviderCatalogOptions): ProviderCatalogController {
  const m = useMessages();
  const copy = m.desktop.errors;
  const [providerRevision, setProviderRevision] = useState(0);
  const [providers, setProviders] = useState<CustomProvider[]>([]);
  const [providerId, setProviderId] = useState<string | null>(null);
  const [officialSubscriptions, setOfficialSubscriptions] = useState<OfficialSubscription[]>([]);
  const [officialAgentId, setOfficialAgentId] = useState<string | null>(null);
  const [officialLoaded, setOfficialLoaded] = useState(false);
  const [usageConfigProviderId, setUsageConfigProviderId] = useState<string | null>(null);
  const [presetCatalog, setPresetCatalog] = useState<LoadedPresetCatalog | null>(null);
  const [providerDialog, setProviderDialog] = useState<{
    mode: 'create' | 'edit';
    editing: CustomProvider | null;
  } | null>(null);
  const [providerDeleteTargetId, setProviderDeleteTargetId] = useState<string | null>(null);
  const agentsDetectedFor = useRef<DaemonClient | null>(null);

  const openAddProvider = (): void => {
    setProviderDialog({ mode: 'create', editing: null });
  };

  const selectProvider = (id: string): void => {
    setOfficialAgentId(null);
    setProviderId(id);
  };

  const selectOfficialSubscription = (agentId: string): void => {
    setProviderId(null);
    setOfficialAgentId(agentId);
  };

  const openEditProvider = (provider: CustomProvider): void => {
    setOfficialAgentId(null);
    setProviderId(provider.providerId);
    setProviderDialog({ mode: 'edit', editing: provider });
  };

  const refreshProviders = async (autoSelect = true): Promise<void> => {
    if (client === null) return;
    const response = await client.listProviders({});
    setProviders(response.providers);
    if (!autoSelect) {
      setProviderId((current) =>
        current !== null && response.providers.some((item) => item.providerId === current)
          ? current
          : null,
      );
      return;
    }
    setProviderId((current) => {
      if (
        current !== null &&
        response.providers.some((item) => item.providerId === current)
      ) {
        return current;
      }
      return response.providers[0]?.providerId ?? null;
    });
  };

  const startProviderOAuth = async (presetId: string): Promise<ProviderOAuthFlow> => {
    if (client === null) throw localizedError(copy.daemonDisconnected);
    const response = await client.startProviderOAuth({ presetId });
    return {
      loginId: response.loginId,
      userCode: response.userCode,
      verificationUri: response.verificationUri,
      expiresAt: Number(response.expiresAt),
      intervalSeconds: response.intervalSeconds,
    };
  };

  const pollProviderOAuth = async (loginId: string): Promise<ProviderOAuthPollResult> => {
    if (client === null) throw localizedError(copy.daemonDisconnected);
    const response = await client.pollProviderOAuth({ loginId });
    return {
      status: response.status,
      credentialRef: response.credentialRef,
      intervalSeconds: response.intervalSeconds,
    };
  };

  const saveProvider = async (value: ProviderDialogValue): Promise<void> => {
    if (client === null) return;
    const response = await client.upsertCustomProvider({
      ...(value.providerId === undefined ? {} : { providerId: value.providerId }),
      name: value.name,
      apiKey: value.apiKey,
      ...(value.credentialRef === undefined || value.credentialRef.length === 0
        ? {}
        : { credentialRef: value.credentialRef }),
      presetId: value.presetId,
      regionId: value.regionId,
      category: value.category,
      endpoints: value.endpoints,
      models: value.models,
      defaultModelId: value.defaultModelId,
      defaultEffort: value.defaultEffort,
    });
    await refreshProviders(false);
    const savedId = response.provider?.providerId ?? value.providerId ?? null;
    if (savedId !== null) {
      setOfficialAgentId(null);
      setProviderId(savedId);
    }
    setProviderRevision((previous) => previous + 1);
    setProviderDialog(null);
  };

  const deleteProvider = async (): Promise<void> => {
    if (client === null) throw localizedError(copy.daemonDisconnected);
    if (providerDeleteTargetId === null) throw localizedError(copy.providerMissing);
    const target = providers.find((item) => item.providerId === providerDeleteTargetId);
    if (target === undefined) throw localizedError(copy.providerMissing);
    const targetId = target.providerId;

    await client.deleteCustomProvider({ providerId: targetId });
    setProviderRevision((previous) => previous + 1);
    setProviderDialog(null);
    setProviderDeleteTargetId(null);

    const remaining = providers.filter((item) => item.providerId !== targetId);
    setProviders(remaining);
    setProviderId((current) =>
      current === targetId ? remaining[0]?.providerId ?? null : current,
    );
    if (remaining.length === 0 && officialAgentId === null) {
      setOfficialAgentId(officialSubscriptions[0]?.agentId ?? null);
    }

    try {
      await refreshProviders(false);
    } catch (error) {
      reportError(error instanceof Error ? error : localizedErrorInfo(copy.refreshProvidersFailed));
    }
  };

  const detectAgents = async (): Promise<void> => {
    if (client === null) return;
    try {
      const response = await client.detectAgents({});
      setAgents(response.agents);
      // Login state may have changed outside the app; refresh availability.
      setProviderRevision((previous) => previous + 1);
    } catch (error) {
      reportError(error instanceof Error ? error : 'detect agents failed');
    }
  };

  useEffect(() => {
    if (nav === 'providers') void refreshProviders(officialAgentId === null);
  }, [nav]);

  useEffect(() => {
    if (nav !== 'providers' || client === null) return;
    let cancelled = false;
    let attempted = false;
    const load = async (): Promise<void> => {
      if (!attempted) setOfficialLoaded(false);
      try {
        const response = await client.listOfficialSubscriptions({});
        if (cancelled) return;
        setOfficialSubscriptions(response.subscriptions);
        setOfficialLoaded(true);
        attempted = true;
      } catch {
        if (!cancelled && !attempted) {
          setOfficialSubscriptions([]);
          setOfficialLoaded(true);
          attempted = true;
        }
      }
    };
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [nav, client]);

  useEffect(() => {
    if (!officialLoaded || officialAgentId !== null) return;
    if (providerId !== null || providers.length > 0) return;
    const first = officialSubscriptions[0];
    if (first !== undefined) setOfficialAgentId(first.agentId);
  }, [officialLoaded, officialAgentId, providerId, providers.length, officialSubscriptions]);

  useEffect(() => {
    if (!officialLoaded || officialAgentId === null) return;
    if (officialSubscriptions.some((item) => item.agentId === officialAgentId)) return;
    setOfficialAgentId(null);
    setProviderId((current) => current ?? providers[0]?.providerId ?? null);
  }, [officialLoaded, officialAgentId, officialSubscriptions, providers]);

  useEffect(() => {
    if (
      providerDeleteTargetId !== null &&
      !providers.some((item) => item.providerId === providerDeleteTargetId)
    ) {
      setProviderDeleteTargetId(null);
    }
  }, [providers, providerDeleteTargetId]);

  useEffect(() => {
    if (nav !== 'providers' || cloudUi === null) return;
    let cancelled = false;
    void loadProviderCatalog({
      fetchCatalog: () => cloudUi.llm.getProviderPresets({}),
      storage,
      serverUrl,
    }).then((loaded) => {
      if (!cancelled) setPresetCatalog(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [cloudUi, nav, serverUrl, storage]);

  useEffect(() => {
    if (client === null || nav !== 'agents') return;
    if (agentsDetectedFor.current === client) return;
    agentsDetectedFor.current = client;
    void detectAgents();
  }, [nav, client]);

  return {
    providers,
    providerId,
    officialSubscriptions,
    officialAgentId,
    providerRevision,
    bumpProviderRevision: () => setProviderRevision((previous) => previous + 1),
    presetCatalog,
    providerDialog,
    providerDeleteTargetId,
    usageConfigProviderId,
    setProviderDialog,
    setProviderDeleteTargetId,
    setUsageConfigProviderId,
    openAddProvider,
    selectProvider,
    selectOfficialSubscription,
    openEditProvider,
    saveProvider,
    startProviderOAuth,
    pollProviderOAuth,
    deleteProvider,
    detectAgents,
    resetPresetCatalog: () => setPresetCatalog(null),
  };
}
