import { Code, ConnectError, createClient, type Client, type Interceptor } from '@connectrpc/connect';
import { createGrpcWebTransport } from '@connectrpc/connect-web';
import {
  AuthService,
  ClientConfigService,
  FileService,
  LLMService,
  MobileService,
  ServerErrorCode,
} from '@agentgo/proto/server';
import type { ServerAuth } from './auth.js';
import { clientInfoInterceptor, type ServerClientInfo } from './client-info.js';
import { serverError } from '../errors/index.js';

export interface ServerClientOptions {
  baseUrl: string;
  token?: string;
  auth?: ServerAuth;
  fetch?: typeof globalThis.fetch;
  /** 客户端元数据；提供后每个 RPC 都携带 x-client / x-version / x-os / x-os-version。 */
  client?: ServerClientInfo;
}

export interface ServerClients {
  auth: Client<typeof AuthService>;
  config: Client<typeof ClientConfigService>;
  file: Client<typeof FileService>;
  mobile: Client<typeof MobileService>;
  llm: Client<typeof LLMService>;
}

function bearer(token: string | undefined): Interceptor | null {
  if (token === undefined || token.length === 0) return null;
  return (next) => async (request) => {
    request.header.set('authorization', `Bearer ${token}`);
    return next(request);
  };
}

function refreshable(auth: ServerAuth): Interceptor {
  return (next) => async (request) => {
    let retried = false;
    let access: string | null;
    try {
      access = await auth.getAccessToken();
    } catch (error) {
      throw unavailable(error);
    }
    if (access !== null && access.length > 0) {
      request.header.set('authorization', `Bearer ${access}`);
    }
    try {
      return await next(request);
    } catch (error) {
      if (
        retried ||
        serverError(error)?.code !== ServerErrorCode.UNAUTHENTICATED ||
        isAuthProcedure(request.method.name)
      ) {
        throw error;
      }
      retried = true;
      let refreshed: string | null;
      try {
        refreshed = await auth.refresh();
      } catch (refreshError) {
        throw unavailable(refreshError);
      }
      if (refreshed === null) throw error;
      request.header.set('authorization', `Bearer ${refreshed}`);
      return next(request);
    }
  };
}

function unavailable(error: unknown): ConnectError {
  return error instanceof ConnectError
    ? error
    : new ConnectError('credentials unavailable', Code.Unavailable);
}

function isAuthProcedure(method: string): boolean {
  return method === 'Login' || method === 'PollLogin' || method === 'Refresh' || method === 'Logout';
}

export function createServerClients(options: ServerClientOptions): ServerClients {
  const interceptors: Interceptor[] = [];
  if (options.client !== undefined) interceptors.push(clientInfoInterceptor(options.client));
  const authInterceptor =
    options.auth !== undefined ? refreshable(options.auth) : bearer(options.token);
  if (authInterceptor !== null) interceptors.push(authInterceptor);
  const transport = createGrpcWebTransport({
    baseUrl: options.baseUrl,
    ...(interceptors.length === 0 ? {} : { interceptors }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  return {
    auth: createClient(AuthService, transport),
    config: createClient(ClientConfigService, transport),
    file: createClient(FileService, transport),
    mobile: createClient(MobileService, transport),
    llm: createClient(LLMService, transport),
  };
}

export type { ServerClientInfo } from './client-info.js';

export {
  createServerAuth,
  type ServerAuth,
  type ServerAuthOptions,
  type ServerAuthStore,
  type ServerAuthTokens,
} from './auth.js';
