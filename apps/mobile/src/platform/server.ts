import { fetch as expoFetch } from 'expo/fetch';
import { createServerClients, type ServerAuth, type ServerClients } from '@agentgo/client/server';
import { mobileClientInfo } from './client-info.js';

/** 服务端 HTTP 请求的默认超时；与 relay 的连接建立超时保持同一量级。 */
const SERVER_FETCH_TIMEOUT_MS = 15_000;

function abortErrorOf(signal: AbortSignal): Error {
  const reason = (signal as { reason?: unknown }).reason;
  if (reason instanceof Error) return reason;
  if (reason !== undefined) {
    const error = new Error(String(reason));
    error.name = 'AbortError';
    return error;
  }
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

/**
 * 给服务端 HTTP 请求加上总超时：从发起请求开始计时，直到响应体读完或被取消。
 * 底层网络（代理、VPN）挂起、或响应头到达后 body 停止发送时都能及时中止，
 * 避免令牌刷新、配对检查等 single-flight 请求永久悬挂、relay 一直停在“连接中”。
 *
 * gRPC-Web 客户端直接消费 `response.body`，因此超时链路必须包装响应流；
 * 只代理 `json`/`text`/`arrayBuffer` 覆盖不到真实调用路径。
 */
export function createTimeoutFetch(
  inner: typeof fetch,
  timeout = SERVER_FETCH_TIMEOUT_MS,
): typeof fetch {
  return (async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const originalSignal = init?.signal ?? null;
    const abortFromOriginal = (): void => {
      controller.abort((originalSignal as { reason?: unknown } | null)?.reason);
    };
    if (originalSignal !== null) {
      if (originalSignal.aborted) abortFromOriginal();
      else originalSignal.addEventListener('abort', abortFromOriginal);
    }
    let finished = false;
    let abortListener: (() => void) | null = null;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      originalSignal?.removeEventListener('abort', abortFromOriginal);
      if (abortListener !== null) {
        controller.signal.removeEventListener('abort', abortListener);
        abortListener = null;
      }
    };
    let response: Response;
    try {
      response = await inner(input, { ...init, signal: controller.signal });
    } catch (error) {
      finish();
      throw error;
    }
    const body = response.body;
    if (body === null || body === undefined) {
      finish();
      return response;
    }
    const reader = body.getReader();
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const abortWrapped = (): void => {
      if (finished) return;
      finish();
      const error = abortErrorOf(controller.signal);
      try {
        streamController?.error(error);
      } catch {
        // The stream is already closed or errored.
      }
      void reader.cancel(error).catch(() => undefined);
    };
    const wrapped = new ReadableStream<Uint8Array>({
      start(next) {
        streamController = next;
        if (controller.signal.aborted) {
          abortWrapped();
          return;
        }
        abortListener = abortWrapped;
        controller.signal.addEventListener('abort', abortWrapped, { once: true });
      },
      async pull(next) {
        if (finished) return;
        try {
          const { done, value } = await reader.read();
          if (finished) return;
          if (done) {
            finish();
            next.close();
            return;
          }
          next.enqueue(value);
        } catch (error) {
          if (finished) return;
          finish();
          next.error(error);
        }
      },
      cancel(reason) {
        finish();
        controller.abort(reason);
        // Cancellation is best effort; do not block the consumer's cancel on
        // the underlying stream's teardown (some implementations never settle).
        void reader.cancel(reason).catch(() => undefined);
      },
    });
    try {
      // Preserve the original Response metadata; only the stream is wrapped.
      // `new Response(stream)` would drop url/redirected and depends on the
      // global Response implementation being stream-capable.
      Object.defineProperty(response, 'body', { value: wrapped, configurable: true });
    } catch (error) {
      finish();
      controller.abort();
      void reader.cancel().catch(() => undefined);
      throw error;
    }
    return response;
  }) as typeof fetch;
}

export function createMobileServerClients(
  baseUrl: string,
  auth?: ServerAuth,
  timeout = SERVER_FETCH_TIMEOUT_MS,
): ServerClients {
  return createServerClients({
    baseUrl,
    ...(auth === undefined ? {} : { auth }),
    client: mobileClientInfo(),
    fetch: createTimeoutFetch(expoFetch as unknown as typeof fetch, timeout),
  });
}
