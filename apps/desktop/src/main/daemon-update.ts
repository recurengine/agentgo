import { create } from '@bufbuild/protobuf';
import { createClient } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';
import {
  buildForcedUpdateRequest,
  buildUpdateRequest,
  mapForcedCheckResponse,
  mapUpdateCheckResponse,
  type ForcedUpdateCheck,
  type UpdateCheck,
  type UpdateRequestOptions,
} from '@agentgo/client/updates';
import { daemonBaseUrl } from '@agentgo/config/endpoint';
import {
  CheckForcedUpdateRequestSchema,
  CheckUpdateRequestSchema,
  CloudService,
} from '@agentgo/proto/daemon';
import type { DaemonEndpoint } from './daemon-bootstrap.js';

function createCloudClient(endpoint: DaemonEndpoint, fetchImpl?: typeof fetch) {
  const transport = createConnectTransport({
    baseUrl: daemonBaseUrl(endpoint.port),
    useBinaryFormat: true,
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
    interceptors: [
      (next) => async (request) => {
        request.header.set('authorization', `Bearer ${endpoint.token}`);
        return next(request);
      },
    ],
  });
  return createClient(CloudService, transport);
}

/** 经本地 Daemon 调用服务器的强制升级检查。 */
export async function checkForcedUpdateViaDaemon(
  endpoint: DaemonEndpoint,
  options: UpdateRequestOptions,
  fetchImpl?: typeof fetch,
): Promise<ForcedUpdateCheck> {
  const client = createCloudClient(endpoint, fetchImpl);
  const message = await client.checkForcedUpdate(
    create(CheckForcedUpdateRequestSchema, {
      request: buildForcedUpdateRequest(options),
    }),
  );
  if (message.reply === undefined) throw new Error('forced update reply is missing');
  return mapForcedCheckResponse(message.reply);
}

/** 经本地 Daemon 调用服务器的检查更新。 */
export async function checkUpdateViaDaemon(
  endpoint: DaemonEndpoint,
  options: UpdateRequestOptions,
  fetchImpl?: typeof fetch,
): Promise<UpdateCheck> {
  const client = createCloudClient(endpoint, fetchImpl);
  const message = await client.checkUpdate(
    create(CheckUpdateRequestSchema, {
      request: buildUpdateRequest(options),
    }),
  );
  if (message.reply === undefined) throw new Error('update reply is missing');
  return mapUpdateCheckResponse(message.reply);
}
