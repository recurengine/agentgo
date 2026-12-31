import { backoffDelay } from '@agentgo/core/retry';

export interface RelayChannelOptions {
  /** Build the relay WebSocket URL for a fresh access token. */
  buildUrl(token: string): string;
  getToken(): Promise<string | null>;
  /** Raw binary mode; the host owns envelopes, sealing and decoding. */
  onRaw(bytes: Uint8Array): void;
  /** Called on every successful open, before open waiters resolve. */
  onOpen?(): void;
  onAuthLost?(): void;
  onDisconnected?(): void;
  /** Fired on reconnects only; the first open is not a reconnect. */
  onReconnect?(): void;
  /**
   * Fired when reconnect attempt #attempt is scheduled after a failure.
   * attempt=1 means the first retry was scheduled and no retry has failed yet.
   */
  onReconnectAttempt?(attempt: number): void;
  /**
   * Run before each reconnect attempt. `continue` dials, `retry` backs off
   * again, `stop` leaves the channel idle (caller owns the next action).
   */
  beforeReconnect?(): Promise<'continue' | 'retry' | 'stop'>;
  createSocket?(url: string): WebSocket;
  connectTimeout?: number;
  reconnectMin?: number;
  reconnectMax?: number;
  /**
   * `open` (default) resolves connect() once the socket is open; `dial`
   * resolves as soon as the socket is created.
   */
  resolveOn?: 'dial' | 'open';
  /** Treat an auth-lost token as terminal. */
  terminalAuthLost?: boolean;
  closedMessage?: string;
  /** Waiter rejection message when a socket closes before opening. */
  openDisconnectedMessage?: string;
}

const DEFAULT_RECONNECT_MIN_MS = 500;
const DEFAULT_RECONNECT_MAX_MS = 30_000;

interface OpenWaiter {
  resolve(): void;
  reject(error: Error): void;
}

type SocketEvent = 'open' | 'message' | 'error' | 'close';

function unrefTimer(timer: unknown): void {
  (timer as { unref?: () => void }).unref?.();
}

/**
 * Register a socket listener on both WHATWG-style and legacy `on*` fakes.
 * Real WebSockets support both; tests in this repo use one style each.
 */
function listen(socket: WebSocket, event: SocketEvent, handler: (payload: unknown) => void): void {
  const candidate = socket as unknown as {
    addEventListener?: (type: string, listener: (payload: unknown) => void) => void;
    onopen?: ((event: unknown) => void) | null;
    onmessage?: ((event: unknown) => void) | null;
    onerror?: ((event: unknown) => void) | null;
    onclose?: ((event: unknown) => void) | null;
  };
  if (typeof candidate.addEventListener === 'function') {
    candidate.addEventListener(event, handler);
    return;
  }
  (candidate as Record<string, unknown>)[`on${event}`] = handler;
}

/** Ask the platform socket to deliver binary messages as ArrayBuffer. */
function prepareSocket(socket: WebSocket): void {
  try {
    (socket as { binaryType?: string }).binaryType = 'arraybuffer';
  } catch {
    // older fake sockets may reject the assignment; they deliver bytes directly
  }
}

/** Normalize incoming ArrayBuffer/ArrayBufferView payloads to bytes. */
function toBytes(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

/** Send an exact-length ArrayBuffer; RN and Node both accept this form. */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer
  ) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Shared sealed-WebSocket relay client.
 *
 * Hosts supply the URL builder, token source and frame handler; this class owns
 * dialing, reconnect/backoff, open waiters, heartbeat and shutdown sequencing.
 */
export class RelayChannel {
  private socket: WebSocket | null = null;
  private closed = false;
  private authLost = false;
  private connecting = false;
  private openedOnce = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private openWaiters: OpenWaiter[] = [];
  private readonly createSocket: (url: string) => WebSocket;

  constructor(private readonly options: RelayChannelOptions) {
    this.createSocket = options.createSocket ?? ((url) => new WebSocket(url));
  }

  connect(): Promise<void> {
    if (this.closed) return Promise.reject(new Error(this.options.closedMessage ?? 'relay closed'));
    if (this.authLost) return Promise.reject(new Error('relay authentication required'));
    const socket = this.socket;
    if (socket !== null && socket.readyState === 1) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      this.openWaiters.push({ resolve, reject });
      void this.startAttempt();
    });
  }

  isOpen(): boolean {
    return this.socket !== null && this.socket.readyState === 1;
  }

  /** Send an already-encoded binary frame. */
  sendRaw(bytes: Uint8Array): boolean {
    const socket = this.socket;
    if (socket === null || socket.readyState !== 1) return false;
    try {
      socket.send(toArrayBuffer(bytes));
      return true;
    } catch {
      socket.close();
      return false;
    }
  }

  /**
   * Clear backoff and either reconnect immediately or close the live socket.
   * A socket that is still CONNECTING is left alone: aborting it would turn a
   * foreground resume into an avoidable reconnect cycle. The connect timeout
   * already bounds a stuck dial.
   */
  reconnectNow(): void {
    if (this.closed) return;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempt = 0;
    if (this.socket !== null) {
      if (this.socket.readyState === 1) this.socket.close();
      return;
    }
    void this.startAttempt();
  }

  /** Drop the live socket and retries but keep the channel reusable. */
  reset(): void {
    this.closed = false;
    this.authLost = false;
    this.openedOnce = false;
    this.generation += 1;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.rejectWaiters(new Error(this.options.openDisconnectedMessage ?? 'relay disconnected'));
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }

  /** Schedule one reconnect attempt through the normal backoff path. */
  retryLater(): void {
    if (this.closed || this.authLost) return;
    this.scheduleReconnect();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.generation += 1;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.rejectWaiters(new Error(this.options.closedMessage ?? 'relay closed'));
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }

  private async startAttempt(): Promise<void> {
    if (this.closed || this.authLost || this.connecting || this.socket !== null) return;
    this.connecting = true;
    const generation = ++this.generation;
    try {
      const token = await this.options.getToken();
      if (this.closed || generation !== this.generation) return;
      if (token === null) {
        this.authLost = true;
        if (this.options.terminalAuthLost === true) this.closed = true;
        this.rejectWaiters(new Error('relay authentication required'));
        this.options.onAuthLost?.();
        return;
      }
      this.connectRelay(token, generation);
    } catch (error) {
      if (this.closed || generation !== this.generation) return;
      this.rejectWaiters(error instanceof Error ? error : new Error('relay connect failed'));
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  private connectRelay(token: string, generation: number): void {
    if (this.closed || generation !== this.generation) return;
    const socket = this.createSocket(this.options.buildUrl(token));
    prepareSocket(socket);
    this.attach(socket, generation);
  }

  private attach(socket: WebSocket, generation: number): void {
    if (this.closed || generation !== this.generation) {
      socket.close();
      return;
    }
    prepareSocket(socket);
    this.socket = socket;
    let opened = false;
    const timeout =
      this.options.connectTimeout === undefined
        ? null
        : setTimeout(() => {
            if (opened) return;
            this.rejectWaiters(new Error('relay connect timed out'));
            socket.close();
          }, this.options.connectTimeout);
    if (timeout !== null) unrefTimer(timeout);
    if (this.options.resolveOn === 'dial') this.resolveWaiters();
    listen(socket, 'open', () => {
      if (this.closed || generation !== this.generation || this.socket !== socket) {
        socket.close();
        return;
      }
      opened = true;
      if (timeout !== null) clearTimeout(timeout);
      this.reconnectAttempt = 0;
      const reconnected = this.openedOnce;
      this.openedOnce = true;
      this.options.onOpen?.();
      this.resolveWaiters();
      if (reconnected) this.options.onReconnect?.();
    });
    listen(socket, 'message', (payload) => {
      const bytes = toBytes((payload as { data?: unknown }).data);
      if (bytes === null) return;
      this.options.onRaw(bytes);
    });
    listen(socket, 'error', () => {
      socket.close();
    });
    listen(socket, 'close', () => {
      if (timeout !== null) clearTimeout(timeout);
      if (this.socket !== socket) return;
      this.socket = null;
      this.rejectWaiters(
        new Error(this.options.openDisconnectedMessage ?? 'relay disconnected'),
      );
      this.options.onDisconnected?.();
      if (!this.closed && !this.authLost) this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.closed || this.authLost || this.reconnectTimer !== null) return;
    this.reconnectAttempt += 1;
    this.options.onReconnectAttempt?.(this.reconnectAttempt);
    const delay = backoffDelay(this.reconnectAttempt, {
      base: this.options.reconnectMin ?? DEFAULT_RECONNECT_MIN_MS,
      max: this.options.reconnectMax ?? DEFAULT_RECONNECT_MAX_MS,
    });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.runBeforeReconnect();
    }, delay);
    unrefTimer(this.reconnectTimer);
  }

  private async runBeforeReconnect(): Promise<void> {
    if (this.options.beforeReconnect !== undefined) {
      let decision: 'continue' | 'retry' | 'stop';
      try {
        decision = await this.options.beforeReconnect();
      } catch {
        decision = 'retry';
      }
      if (decision === 'stop') return;
      if (decision === 'retry') {
        this.scheduleReconnect();
        return;
      }
    }
    void this.startAttempt();
  }

  private resolveWaiters(): void {
    for (const waiter of this.openWaiters.splice(0)) waiter.resolve();
  }

  private rejectWaiters(error: Error): void {
    for (const waiter of this.openWaiters.splice(0)) waiter.reject(error);
  }
}
