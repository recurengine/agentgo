import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CodexAppServerClient } from './client.js';

const fixturePath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../tests/fixtures/fake-codex-app-server/index.mjs',
);

async function waitFor(condition: () => boolean, timeout = 5_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (condition()) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
  }
  throw new Error('waitFor timeout');
}

describe('[codex-adapter/app-server-lifecycle] JSONL 客户端', () => {
  it('initialize/thread/turn 请求与通知', async () => {
    const notifications: Array<{ method: string; params: unknown }> = [];
    const client = new CodexAppServerClient({
      command: process.execPath,
      args: [fixturePath],
      env: { PATH: process.env.PATH, FAKE_CODEX_MODE: 'happy' },
      onNotification: (method, params) => notifications.push({ method, params }),
      onServerRequest: async () => {
        throw new Error('unexpected server request');
      },
    });
    try {
      await client.start();
      await client.request('initialize', { clientInfo: { name: 'test', version: '0.1.0' } });
      const thread = (await client.request('thread/start', {
        cwd: process.cwd(),
        approvalPolicy: 'on-request',
        sandbox: 'workspace-write',
      })) as { thread?: { id?: string } };
      expect(thread.thread?.id).toBe('thread-1');
      await client.request('turn/start', {
        threadId: 'thread-1',
        input: [{ type: 'text', text: 'hello' }],
        effort: 'medium',
      });
      await waitFor(() =>
        notifications.some((entry) => entry.method === 'turn/completed'),
      );
      const methods = notifications.map((entry) => entry.method);
      expect(methods).toContain('item/agentMessage/delta');
      expect(methods).toContain('thread/tokenUsage/updated');
      expect(methods).toContain('turn/completed');
    } finally {
      await client.close();
    }
  });
});
