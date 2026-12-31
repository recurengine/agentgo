export interface FakeUpstreamRequest {
  path: string;
  method: string;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
}

export interface FakeUpstreamServer {
  url: string;
  port: number;
  requests: FakeUpstreamRequest[];
  readonly closed: number;
  close(): Promise<void>;
}

export function startFakeUpstream(options?: {
  mode?: 'text' | 'tool' | 'rate_limit' | 'auth_error' | 'hang';
}): Promise<FakeUpstreamServer>;
