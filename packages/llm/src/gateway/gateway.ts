import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  effectiveAuthStyle,
  endpointForProtocol,
  endpointRequiresCredential,
  findModel,
  type AuthStyle,
  type CatalogProvider,
  type ModelRef,
  type Protocol,
} from '../model/index.js';
import { TokenRegistry } from './auth/token-registry.js';
import {
  collectCanonicalResponse,
  encodeInboundEvents,
  encodeNonStreamResponse,
  encodeOutboundRequest,
  parseInboundRequest,
  parseUpstreamEvents,
} from './protocols/codecs.js';
import { resolveEndpoint, upstreamUrlFor } from './routing/endpoint-resolver.js';
import { assertSafeEndpointUrl } from './security/ssrf.js';
import {
  GatewayError,
  type GatewayLogEntry,
  type GatewayTokenRecord,
  type ResolvedEndpoint,
  type ModelGateway,
  type ModelGatewayOptions,
} from './types.js';

const MAX_BODY_BYTES = 10 * 1024 * 1024;

function jsonResponse(response: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(data),
  });
  response.end(data);
}

function errorBody(protocol: Protocol, error: GatewayError): unknown {
  if (protocol === 'anthropic_messages') {
    return { type: 'error', error: { type: error.code, message: error.message } };
  }
  if (protocol === 'openai_chat') {
    return { error: { type: error.code, message: error.message } };
  }
  if (protocol === 'gemini_generate_content') {
    return { error: { code: error.status, status: error.code, message: error.message } };
  }
  return { error: { code: error.code, message: error.message } };
}

function sendGatewayError(
  response: ServerResponse,
  protocol: Protocol,
  error: GatewayError,
): void {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (error.retryAfter !== undefined) headers['retry-after'] = error.retryAfter;
  const data = JSON.stringify(errorBody(protocol, error));
  response.writeHead(error.status, { ...headers, 'content-length': Buffer.byteLength(data) });
  response.end(data);
}

function readBody(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new GatewayError('invalid_request', 'request body too large', 413));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text.length === 0 ? {} : JSON.parse(text));
      } catch {
        reject(new GatewayError('invalid_request', 'invalid JSON body', 400));
      }
    });
    request.on('error', reject);
  });
}

function inboundProtocol(path: string): Protocol | null {
  if (path === '/v1/messages' || path === '/v1/messages/count_tokens') {
    return 'anthropic_messages';
  }
  if (path === '/v1/responses') return 'openai_responses';
  if (path === '/v1/chat/completions') return 'openai_chat';
  if (/^\/v1beta\/models\/[^/:]+:(generateContent|streamGenerateContent)$/.test(path)) {
    return 'gemini_generate_content';
  }
  return null;
}

function authHeaderFor(
  authStyle: AuthStyle,
  authHeader: string | undefined,
  secret: string,
): Record<string, string> {
  if (authStyle === 'none') return {};
  if (authStyle === 'x-api-key') return { 'x-api-key': secret };
  if (authStyle === 'x-goog-api-key') return { 'x-goog-api-key': secret };
  if (authStyle === 'header') {
    const name = authHeader?.trim() ?? '';
    if (name.length === 0) {
      throw new GatewayError('invalid_request', 'endpoint auth header is missing', 400);
    }
    return { [name]: secret };
  }
  return { authorization: `Bearer ${secret}` };
}

function setHeader(headers: Record<string, string>, name: string, value: string): void {
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) delete headers[key];
  }
  headers[name] = value;
}

function mapUpstreamStatus(status: number, retryAfter: string | null): GatewayError {
  if (status === 401) return new GatewayError('auth_invalid', 'upstream authentication failed', 401);
  if (status === 403) return new GatewayError('permission_denied', 'upstream permission denied', 403);
  if (status === 404) return new GatewayError('model_not_found', 'upstream model not found', 404);
  if (status === 429) {
    return new GatewayError('rate_limited', 'upstream request throttled', 429, retryAfter ?? undefined);
  }
  if (status >= 500) return new GatewayError('upstream_error', 'upstream request failed', 502);
  return new GatewayError('upstream_error', `upstream returned ${status}`, 502);
}

function modelAlias(ref: ModelRef): string {
  return `agentgo/${ref.providerId}/${ref.modelId}`;
}

function modelAllowed(record: GatewayTokenRecord, ref: ModelRef): boolean {
  return record.allowedModelRefs.some(
    (allowed) => allowed.providerId === ref.providerId && allowed.modelId === ref.modelId,
  );
}

function hostValid(host: string | undefined, port: number): boolean {
  if (host === undefined) return false;
  return (
    host === `127.0.0.1:${port}` ||
    host === `localhost:${port}` ||
    host === `[::1]:${port}`
  );
}

/**
 * OpenCode Go requires a stable per-conversation session header. Treat both
 * the preset id and the canonical hosted path as OpenCode Go so custom
 * providers pointing at the same endpoints work too.
 */
function isOpencodeGo(provider: CatalogProvider, baseUrl: string): boolean {
  if (provider.presetId === 'opencode-go') return true;
  try {
    const url = new URL(baseUrl);
    return url.hostname === 'opencode.ai' && url.pathname.includes('/inference/go');
  } catch {
    return false;
  }
}

export async function createModelGateway(
  options: ModelGatewayOptions,
): Promise<ModelGateway> {
  const now = options.now ?? Date.now;
  const registry = new TokenRegistry(now);
  const fetchImpl = options.fetch ?? globalThis.fetch;
  let port = 0;

  const log = (entry: GatewayLogEntry): void => {
    options.logger?.(entry);
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const started = now();
    if (!hostValid(request.headers.host, port)) {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { code: 'invalid_request', message: 'invalid host' } }));
      return;
    }
    const path = new URL(request.url ?? '/', `http://127.0.0.1:${port}`).pathname;
    const isModels = request.method === 'GET' && path === '/v1/models';
    const protocol = inboundProtocol(path) ?? (isModels ? 'openai_chat' : null);
    if (protocol === null) {
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { code: 'invalid_request', message: 'not found' } }));
      return;
    }
    let token: string | null = null;
    const authorization = request.headers.authorization;
    if (typeof authorization === 'string' && authorization.startsWith('Bearer ')) {
      token = authorization.slice('Bearer '.length);
    } else if (typeof request.headers['x-api-key'] === 'string') {
      token = request.headers['x-api-key'];
    } else if (typeof request.headers['x-goog-api-key'] === 'string') {
      token = request.headers['x-goog-api-key'];
    }
    let record: GatewayTokenRecord;
    try {
      if (token === null) throw new GatewayError('auth_invalid', 'missing gateway token', 401);
      record = registry.authenticate(token);
    } catch (error) {
      sendGatewayError(response, protocol, error as GatewayError);
      return;
    }
    if (isModels) {
      jsonResponse(response, 200, {
        object: 'list',
        data: record.allowedModelRefs.map((ref) => ({
          id: modelAlias(ref),
          object: 'model',
        })),
      });
      return;
    }
    try {
      const provider = options.resolveProvider(record.snapshot.modelRef);
      if (provider === null) {
        throw new GatewayError('model_not_found', 'provider or model not found', 404);
      }
      const found = findModel([provider], record.snapshot.modelRef);
      if (found === null) {
        throw new GatewayError('model_not_found', 'provider or model not found', 404);
      }
      if (!modelAllowed(record, record.snapshot.modelRef)) {
        throw new GatewayError('permission_denied', 'model not allowed for this session', 403);
      }
      let resolved: ResolvedEndpoint;
      let secret = '';
      if (
        record.snapshot.resolvedProtocol !== undefined &&
        record.snapshot.resolvedUpstreamModelId !== undefined
      ) {
        const endpoint = endpointForProtocol(
          provider.endpoints,
          record.snapshot.resolvedProtocol,
        );
        if (endpoint === null) {
          throw new GatewayError(
            'provider_endpoint_missing',
            'snapshot protocol endpoint no longer exists',
            400,
          );
        }
        const requiresCredential = endpointRequiresCredential(endpoint);
        const keyRef = endpoint.keyRef ?? provider.keyRef ?? null;
        if (requiresCredential) {
          if (keyRef === null) {
            throw new GatewayError('credential_missing', 'endpoint credential missing', 401);
          }
          const endpointSecret = await options.getCredential(keyRef);
          if (endpointSecret === null) {
            throw new GatewayError('credential_missing', 'endpoint credential missing', 401);
          }
          secret = endpointSecret;
        }
        resolved = {
          endpointProtocol: record.snapshot.resolvedProtocol,
          outboundProtocol: record.snapshot.resolvedProtocol,
          mode:
            protocol === record.snapshot.resolvedProtocol ? 'passthrough' : 'translated',
          protocolPair: `${protocol}->${record.snapshot.resolvedProtocol}`,
          upstreamModelId: record.snapshot.resolvedUpstreamModelId,
          baseUrl: endpoint.baseUrl,
          authStyle: effectiveAuthStyle(endpoint),
          ...(endpoint.authHeader === undefined || endpoint.authHeader.length === 0
            ? {}
            : { authHeader: endpoint.authHeader }),
          ...(endpoint.headers === undefined ? {} : { headers: endpoint.headers }),
          ...(endpoint.query === undefined ? {} : { query: endpoint.query }),
          ...(endpoint.extraBody === undefined ? {} : { extraBody: endpoint.extraBody }),
          ...(endpoint.allowLoopback === true ? { allowLoopback: true } : {}),
          keyRef: requiresCredential ? keyRef : null,
        };
      } else {
        const refs = new Set<string>();
        if (provider.keyRef !== undefined) refs.add(provider.keyRef);
        for (const endpoint of provider.endpoints) {
          if (endpoint.keyRef !== undefined) refs.add(endpoint.keyRef);
        }
        const secrets = new Map<string, string | null>();
        await Promise.all(
          [...refs].map(async (ref) => {
            secrets.set(ref, await options.getCredential(ref));
          }),
        );
        resolved = resolveEndpoint({
          provider,
          model: found.model,
          inboundProtocol: protocol,
          hasCredential: (ref) => (secrets.get(ref) ?? null) !== null,
        });
        if (resolved.keyRef !== null) {
          const endpointSecret =
            secrets.get(resolved.keyRef) ?? (await options.getCredential(resolved.keyRef));
          if (endpointSecret === null) {
            throw new GatewayError('credential_missing', 'endpoint credential missing', 401);
          }
          secret = endpointSecret;
        }
      }
      const allowLoopback =
        resolved.allowLoopback === true || options.allowLoopback === true;
      assertSafeEndpointUrl(resolved.baseUrl, {
        ...(allowLoopback ? { allowLoopback: true } : {}),
      });
      const body = await readBody(request);
      const upstreamUrl = upstreamUrlFor(resolved, path);
      const controller = new AbortController();
      request.on('aborted', () => controller.abort());
      response.on('close', () => {
        if (!response.writableEnded) controller.abort();
      });
      const auth = authHeaderFor(resolved.authStyle, resolved.authHeader, secret);
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        ...(resolved.headers ?? {}),
      };
      for (const [name, value] of Object.entries(auth)) setHeader(headers, name, value);
      const hasStaticAnthropicVersion = Object.keys(resolved.headers ?? {}).some(
        (key) => key.toLowerCase() === 'anthropic-version',
      );
      if (
        protocol === 'anthropic_messages' &&
        request.headers['anthropic-version'] !== undefined &&
        !hasStaticAnthropicVersion
      ) {
        headers['anthropic-version'] = String(request.headers['anthropic-version']);
      }
      if (isOpencodeGo(provider, resolved.baseUrl)) {
        const inboundSession = request.headers['x-opencode-session'];
        headers['x-opencode-session'] =
          typeof inboundSession === 'string' && inboundSession.length > 0
            ? inboundSession
            : `ses_${record.sessionId}`;
        headers['user-agent'] = 'agentgo/0.1';
      }
      let upstreamBody: unknown;
      let inboundStream = true;
      if (resolved.mode === 'passthrough') {
        const recordBody =
          typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
        upstreamBody = { ...recordBody, model: resolved.upstreamModelId };
      } else {
        if (path === '/v1/messages/count_tokens') {
          throw new GatewayError(
            'unsupported_capability',
            'cross-protocol count_tokens requests are not supported',
            400,
          );
        }
        const canonical = parseInboundRequest(
          protocol,
          body,
          protocol === 'gemini_generate_content' && path.includes(':streamGenerateContent'),
        );
        inboundStream = canonical.stream;
        // Cross-protocol translation always asks the upstream for a stream;
        // non-streaming clients receive one aggregated JSON response below.
        upstreamBody = encodeOutboundRequest(
          resolved.outboundProtocol,
          inboundStream ? canonical : { ...canonical, stream: true },
          resolved.upstreamModelId,
        );
      }
      if (
        resolved.extraBody !== undefined &&
        typeof upstreamBody === 'object' &&
        upstreamBody !== null &&
        !Array.isArray(upstreamBody)
      ) {
        upstreamBody = {
          ...resolved.extraBody,
          ...(upstreamBody as Record<string, unknown>),
        };
      }
      // A phone can join a desktop turn while we read the body. Check immediately
      // before forwarding, and preserve the normal policy on desktop-only turns.
      const approvedBaseUrl = record.endpointConsent?.baseUrl;
      if (approvedBaseUrl !== undefined && approvedBaseUrl !== resolved.baseUrl) {
        throw new GatewayError('permission_denied', 'model endpoint changed', 403);
      }
      const upstream = await fetchImpl(upstreamUrl, {
        method: 'POST',
        ...(approvedBaseUrl === undefined ? {} : { redirect: 'error' as const }),
        headers,
        body: JSON.stringify(upstreamBody),
        signal: controller.signal,
      });
      if (!upstream.ok) {
        throw mapUpstreamStatus(upstream.status, upstream.headers.get('retry-after'));
      }
      log({
        sessionIdHash: createHash('sha256').update(record.sessionId).digest('hex').slice(0, 16),
        modelRef: record.snapshot.modelRef,
        protocolPair: resolved.protocolPair,
        status: upstream.status,
        latency: now() - started,
      });
      if (resolved.mode === 'passthrough') {
        response.writeHead(upstream.status, {
          'content-type': upstream.headers.get('content-type') ?? 'text/event-stream',
          'cache-control': 'no-cache',
        });
        if (upstream.body !== null) {
          for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
            response.write(chunk);
          }
        }
        response.end();
        return;
      }
      const events = parseUpstreamEvents(resolved.outboundProtocol, upstream.body);
      if (!inboundStream) {
        const aggregated = await collectCanonicalResponse(events);
        if (aggregated.error !== undefined) {
          throw new GatewayError('upstream_error', 'upstream stream failed', 502);
        }
        jsonResponse(
          response,
          200,
          encodeNonStreamResponse(protocol, aggregated, resolved.upstreamModelId),
        );
        return;
      }
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      const encoded = encodeInboundEvents(protocol, events, resolved.upstreamModelId);
      for await (const chunk of encoded) {
        if (controller.signal.aborted) break;
        response.write(chunk);
      }
      response.end();
    } catch (error) {
      const gatewayError =
        error instanceof GatewayError
          ? error
          : new GatewayError(
              'upstream_error',
              error instanceof Error ? error.message : 'gateway error',
              502,
            );
      if (response.headersSent) {
        response.end();
      } else {
        sendGatewayError(response, protocol, gatewayError);
      }
    }
  };

  const server = createServer((request, response) => {
    void handle(request, response);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo;
  port = address.port;
  const url = `http://127.0.0.1:${port}`;

  return {
    url,
    port,
    registerTurn(record) {
      const { ttl = 10 * 60_000, ...rest } = record;
      registry.register({ ...rest, expiresAt: now() + ttl });
    },
    revokeTurn(turnId) {
      registry.revokeTurn(turnId);
    },
    revokeSession(sessionId) {
      registry.revokeSession(sessionId);
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
