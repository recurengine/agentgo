import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

/** One decoded JSON-RPC frame; raw frames never leave this boundary. */
interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface PendingRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

export interface JsonRpcStdioPeerOptions {
  command: string;
  args: string[];
  cwd?: string;
  env: NodeJS.ProcessEnv;
  /** Prefix used in timeout/not-running/closed error messages. */
  label: string;
  notRunningMessage: string;
  closedMessage: string;
  exitMessage: string;
  defaultTimeout: number;
  onNotification(method: string, params: unknown): void;
  onServerRequest(method: string, params: unknown): Promise<unknown>;
  onExit?(error: Error): void;
  /** Keep the last 64 KiB of stderr for diagnostics (never crosses the boundary). */
  captureStderr?: boolean;
  /** JSON-RPC error code returned when a server request handler rejects. */
  serverRequestErrorCode?: number;
  makeRpcError(message: string, code: number, data?: unknown): Error;
}

/**
 * Newline-delimited JSON-RPC peer over child-process stdio.
 *
 * Shared by the Codex app-server client and ACP adapters so framing, pending
 * request timeouts, notification dispatch and process shutdown stay identical.
 */
export class JsonRpcStdioPeer {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = '';
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private closed = false;
  private stderrBuffer = '';

  constructor(protected readonly options: JsonRpcStdioPeerOptions) {}

  async start(): Promise<void> {
    if (this.child !== null) return;
    const child = spawn(this.options.command, this.options.args, {
      ...(this.options.cwd === undefined ? {} : { cwd: this.options.cwd }),
      env: this.options.env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let newline = this.buffer.indexOf('\n');
      while (newline >= 0) {
        const line = this.buffer.slice(0, newline).trim();
        this.buffer = this.buffer.slice(newline + 1);
        if (line.length > 0) this.handleLine(line);
        newline = this.buffer.indexOf('\n');
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      if (this.options.captureStderr === true) {
        this.stderrBuffer = (this.stderrBuffer + chunk).slice(-64 * 1024);
      }
    });
    child.on('error', (error) => this.handleExit(error));
    child.on('exit', () => this.handleExit(new Error(this.options.exitMessage)));
    child.stdin.on('error', (error) => this.handleExit(error));
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 100);
      timer.unref?.();
      if (child.pid !== undefined) resolve();
    });
  }

  /** Last captured stderr bytes (empty unless `captureStderr` is enabled). */
  stderrTail(): string {
    return this.stderrBuffer;
  }

  request(method: string, params: unknown, timeout = this.options.defaultTimeout): Promise<unknown> {
    const child = this.child;
    if (child === null || this.closed || child.stdin.destroyed || !child.stdin.writable) {
      return Promise.reject(new Error(this.options.notRunningMessage));
    }
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${this.options.label} request timed out: ${method}`));
      }, timeout);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      if (!this.writeLine(child, `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error(this.options.notRunningMessage));
      }
    });
  }

  notify(method: string, params: unknown): void {
    const child = this.child;
    if (child === null || this.closed) return;
    this.writeLine(child, `${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const child = this.child;
    this.child = null;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(this.options.closedMessage));
    }
    this.pending.clear();
    if (child === null) return;
    try {
      child.stdin.end();
    } catch {
      // ignore
    }
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
    const timeout = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1_000);
      timer.unref?.();
    });
    await Promise.race([exited, timeout]);
    if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // ignore
      }
      await exited;
    }
  }

  private handleLine(line: string): void {
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch {
      return;
    }
    if (message.id !== undefined && message.method !== undefined) {
      const id = message.id;
      void this.options
        .onServerRequest(message.method, message.params)
        .then((result) => this.write({ jsonrpc: '2.0', id, result }))
        .catch((error: unknown) => {
          this.write({
            jsonrpc: '2.0',
            id,
            error: {
              code: this.options.serverRequestErrorCode ?? -32601,
              message: error instanceof Error ? error.message : 'request failed',
            },
          });
        });
      return;
    }
    if (message.id !== undefined) {
      const id = Number(message.id);
      const pending = this.pending.get(id);
      if (pending === undefined) return;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      if (message.error !== undefined) {
        pending.reject(
          this.options.makeRpcError(message.error.message, message.error.code, message.error.data),
        );
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (message.method !== undefined) {
      this.options.onNotification(message.method, message.params);
    }
  }

  private write(message: JsonRpcMessage): void {
    const child = this.child;
    if (child === null || this.closed) return;
    this.writeLine(child, `${JSON.stringify(message)}\n`);
  }

  private writeLine(child: ChildProcessWithoutNullStreams, line: string): boolean {
    if (this.closed || child.stdin.destroyed || !child.stdin.writable) return false;
    try {
      child.stdin.write(line, (error) => {
        if (error) this.handleExit(error);
      });
      return true;
    } catch (error) {
      this.handleExit(error instanceof Error ? error : new Error(String(error)));
      return false;
    }
  }

  private handleExit(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.child = null;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.options.onExit?.(error);
  }
}
