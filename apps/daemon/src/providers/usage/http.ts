import { assertSafeEndpointUrl, GatewayError } from '@agentgo/llm/gateway';
import {
  UsageFailure,
  UsageTransportError,
  type UsageHttp,
  type UsageHttpRequest,
} from '@agentgo/llm/usage';

export interface UsageHttpOptions {
  fetch?: typeof globalThis.fetch;
  allowLoopback?: boolean;
  timeout?: number;
}

/**
 * 供应商余量查询的出站 HTTP：
 * - 只允许 http(s)，默认拒绝 loopback/链路本地/元数据地址（测试可显式放行）；
 * - 禁止重定向，避免 SSRF 绕过；
 * - 15s 超时，超时/网络错误映射为稳定 transport reason。
 */
export function createUsageHttp(options: UsageHttpOptions = {}): UsageHttp {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const timeout = options.timeout ?? 15_000;
  return async (request: UsageHttpRequest) => {
    let url: URL;
    try {
      url = assertSafeEndpointUrl(request.url, {
        ...(options.allowLoopback === true ? { allowLoopback: true } : {}),
      });
    } catch (error) {
      if (error instanceof GatewayError) {
        throw new UsageFailure('unsupported_provider');
      }
      throw error;
    }
    try {
      const response = await fetchImpl(url.toString(), {
        method: request.method,
        headers: request.headers,
        ...(request.body === undefined ? {} : { body: request.body }),
        redirect: 'error',
        signal: AbortSignal.timeout(timeout),
      });
      const text = await response.text();
      return { status: response.status, text };
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new UsageTransportError('timeout');
      }
      throw new UsageTransportError('unreachable');
    }
  };
}
