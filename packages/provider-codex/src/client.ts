import { JsonRpcStdioPeer } from '@agentgo/provider';

export type CodexNotificationHandler = (method: string, params: unknown) => void;
export type CodexServerRequestHandler = (method: string, params: unknown) => Promise<unknown>;

export interface CodexAppServerClientOptions {
  command?: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  onNotification: CodexNotificationHandler;
  onServerRequest: CodexServerRequestHandler;
  onExit?: (error: Error) => void;
}

export class CodexRpcError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
    this.name = 'CodexRpcError';
  }
}

/** Codex app-server JSON-RPC client over newline-delimited stdio. */
export class CodexAppServerClient extends JsonRpcStdioPeer {
  constructor(options: CodexAppServerClientOptions) {
    super({
      command: options.command ?? 'codex',
      args: options.args ?? ['app-server'],
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      env: options.env ?? process.env,
      label: 'codex app-server',
      notRunningMessage: 'codex app-server is not running',
      closedMessage: 'codex app-server closed',
      exitMessage: 'codex app-server exited',
      defaultTimeout: 60_000,
      onNotification: options.onNotification,
      onServerRequest: options.onServerRequest,
      ...(options.onExit === undefined ? {} : { onExit: options.onExit }),
      serverRequestErrorCode: -32601,
      makeRpcError: (message, code) => new CodexRpcError(message, code),
    });
  }
}
