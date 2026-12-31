import { JsonRpcStdioPeer } from '@agentgo/provider';

export class AcpRpcError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = 'AcpRpcError';
  }
}

export interface AcpStdioPeerOptions {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  onNotification: (method: string, params: unknown) => void;
  onServerRequest: (method: string, params: unknown) => Promise<unknown>;
  onExit?: (error: Error) => void;
}

/**
 * ACP JSON-RPC peer over newline-delimited stdio. Raw frames never leave this
 * boundary; callers only see decoded results and notifications.
 */
export class AcpStdioPeer extends JsonRpcStdioPeer {
  constructor(options: AcpStdioPeerOptions) {
    super({
      ...options,
      label: 'ACP',
      notRunningMessage: 'ACP agent is not running',
      closedMessage: 'ACP agent closed',
      exitMessage: 'ACP agent exited',
      defaultTimeout: 120_000,
      captureStderr: true,
      serverRequestErrorCode: -32603,
      makeRpcError: (message, code, data) => new AcpRpcError(message, code, data),
    });
  }
}
