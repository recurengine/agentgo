import { describe, expect, it } from 'vitest';
import { JsonRpcStdioPeer, type JsonRpcStdioPeerOptions } from './stdio-peer.js';

const STDIN_CLOSE_SCRIPT = [
  "require('node:fs').closeSync(0);",
  'process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "stdin_closed" }) + "\\n");',
  'setTimeout(() => process.exit(0), 1000);',
].join(' ');

function createPeer(overrides: Partial<JsonRpcStdioPeerOptions> = {}): JsonRpcStdioPeer {
  return new JsonRpcStdioPeer({
    command: process.execPath,
    args: ['-e', STDIN_CLOSE_SCRIPT],
    env: process.env,
    label: 'test',
    notRunningMessage: 'not running',
    closedMessage: 'closed',
    exitMessage: 'exited',
    defaultTimeout: 5_000,
    onNotification: () => undefined,
    onServerRequest: async () => ({}),
    makeRpcError: (message, code) => new Error(`${code}: ${message}`),
    ...overrides,
  });
}

describe('JsonRpcStdioPeer stdin 错误处理', () => {
  it('管道断开时拒绝 pending 请求且只回调一次 onExit', async () => {
    const exits: Error[] = [];
    let notifyClosed: () => void = () => undefined;
    const closed = new Promise<void>((resolve) => {
      notifyClosed = resolve;
    });
    const peer = createPeer({
      onNotification: (method) => {
        if (method === 'stdin_closed') notifyClosed();
      },
      onExit: (error) => exits.push(error),
    });
    try {
      await peer.start();
      await closed;
      const startedAt = Date.now();
      await expect(peer.request('ping', {})).rejects.toThrow();
      expect(Date.now() - startedAt).toBeLessThan(3_000);
      expect(exits).toHaveLength(1);
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      expect(exits).toHaveLength(1);
    } finally {
      await peer.close();
    }
  }, 10_000);
});
