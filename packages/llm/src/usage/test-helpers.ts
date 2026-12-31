import type { UsageHttp, UsageHttpRequest, UsageHttpResponse } from './types.js';

export interface FakeResponse {
  status?: number;
  body: unknown;
}

export interface FakeHttp {
  http: UsageHttp;
  requests: UsageHttpRequest[];
}

export function fakeHttp(...responses: FakeResponse[]): FakeHttp {
  const queue = [...responses];
  const requests: UsageHttpRequest[] = [];
  const http: UsageHttp = async (request) => {
    requests.push(request);
    const next = queue.shift();
    if (next === undefined) throw new Error(`unexpected request: ${request.url}`);
    const response: UsageHttpResponse = {
      status: next.status ?? 200,
      text: typeof next.body === 'string' ? next.body : JSON.stringify(next.body),
    };
    return response;
  };
  return { http, requests };
}
