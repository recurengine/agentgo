import { createClient, type Client } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';
import { withDomainIds, type DomainClient } from './id-codec.js';
import {
  AgentService,
  AttachmentService,
  CloudService,
  DaemonService,
  EventService,
  ImportService,
  MobileRelayService,
  ModelService,
  PowerService,
  ProjectService,
  SessionService,
  StatsService,
  StorageService,
  TurnService,
} from '@agentgo/proto/daemon';
import { createCloudClient, type DaemonCloudClient } from './cloud.js';
import type {
  Event as WireEvent,
  ImportProject as WireImportProject,
  ImportSessionSummary as WireImportSessionSummary,
  LiveEvent as WireLiveEvent,
  Project as WireProject,
  Session as WireSession,
  Turn as WireTurn,
  TurnSnapshot as WireTurnSnapshot,
} from '@agentgo/proto/daemon';
import type { ResponseShape } from './id-codec.js';

export type Session = ResponseShape<WireSession>;
export type Turn = ResponseShape<WireTurn>;
export type TurnSnapshot = ResponseShape<WireTurnSnapshot>;
export type Project = ResponseShape<WireProject>;
export type Event = ResponseShape<WireEvent>;
export type LiveEvent = ResponseShape<WireLiveEvent>;
export type ImportProject = ResponseShape<WireImportProject>;
export type ImportSessionSummary = ResponseShape<WireImportSessionSummary>;

export interface DaemonClientOptions {
  baseUrl: string;
  token: string;
  fetch?: typeof globalThis.fetch;
}

export interface DaemonMediaUrlOptions {
  sessionId: string;
  path: string;
  /** Cache-busting version such as `size:updatedAt`. */
  version?: string;
}

export type DaemonClient =
  DomainClient<Client<typeof DaemonService>> &
  DomainClient<Client<typeof SessionService>> &
  DomainClient<Client<typeof TurnService>> &
  DomainClient<Client<typeof AttachmentService>> &
  DomainClient<Client<typeof EventService>> &
  DomainClient<Client<typeof ModelService>> &
  DomainClient<Client<typeof AgentService>> &
  DomainClient<Client<typeof MobileRelayService>> &
  DomainClient<Client<typeof ProjectService>> &
  DomainClient<Client<typeof ImportService>> &
  DomainClient<Client<typeof StatsService>> &
  DomainClient<Client<typeof StorageService>> &
  DomainClient<Client<typeof PowerService>> & {
    cloud: DaemonCloudClient;
    /** Local HTTP URL for streaming workspace images/videos with range support. */
    sessionMediaUrl(options: DaemonMediaUrlOptions): string;
  };

export function createDaemonClient(options: DaemonClientOptions): DaemonClient {
  const transport = createConnectTransport({
    baseUrl: options.baseUrl,
    useBinaryFormat: true,
    interceptors: [
      (next) => async (request) => {
        request.header.set('authorization', `Bearer ${options.token}`);
        return next(request);
      },
    ],
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  return Object.assign(
    {},
    withDomainIds(DaemonService, createClient(DaemonService, transport)),
    withDomainIds(SessionService, createClient(SessionService, transport)),
    withDomainIds(TurnService, createClient(TurnService, transport)),
    withDomainIds(AttachmentService, createClient(AttachmentService, transport)),
    withDomainIds(EventService, createClient(EventService, transport)),
    withDomainIds(ModelService, createClient(ModelService, transport)),
    withDomainIds(AgentService, createClient(AgentService, transport)),
    withDomainIds(MobileRelayService, createClient(MobileRelayService, transport)),
    withDomainIds(ProjectService, createClient(ProjectService, transport)),
    withDomainIds(ImportService, createClient(ImportService, transport)),
    withDomainIds(StatsService, createClient(StatsService, transport)),
    withDomainIds(StorageService, createClient(StorageService, transport)),
    withDomainIds(PowerService, createClient(PowerService, transport)),
    {
      cloud: createCloudClient(createClient(CloudService, transport)),
      sessionMediaUrl: ({ sessionId, path, version }: DaemonMediaUrlOptions) => {
        const params = new URLSearchParams({
          sessionId,
          path,
          token: options.token,
        });
        if (version !== undefined && version.length > 0) params.set('v', version);
        return `${options.baseUrl.replace(/\/+$/, '')}/session-media?${params.toString()}`;
      },
    },
  ) as DaemonClient;
}

export {
  createCloudClient,
  type DaemonCloudClient,
  type DaemonCloudSession,
  type DaemonServerConfig,
} from './cloud.js';
