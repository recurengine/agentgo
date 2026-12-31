import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { describeProviderConformance } from '../src/conformance/index.js';
import { FakeProviderAdapter, fakeAdapterInputs } from '../src/testing/index.js';

const scriptPath = resolve(import.meta.dirname, '../../../tests/fixtures/fake-agent-cli/index.mjs');

describeProviderConformance({
  name: 'fake-adapter',
  async create() {
    const workspace = await mkdtemp(join(tmpdir(), 'agentgo-conformance-'));
    const adapter = new FakeProviderAdapter({
      agentId: 'fake-agent',
      scriptPath,
      env: { FAKE_AGENT_SCENARIO: 'happy' },
    });
    return {
      adapter,
      openInput: { sessionId: 'conformance-session', workspacePath: workspace },
      turnInput: {
        sessionId: 'conformance-session',
        turnId: 'conformance-turn',
        agentId: 'fake-agent',
        modelRef: { providerId: 'fake', modelId: 'fake-model-a' },
        effort: 'medium',
        route: 'native',
        input: 'hello',
      },
      async cleanup() {
        await adapter.close();
        await rm(workspace, { recursive: true, force: true });
      },
    };
  },
});

describe('[provider-adapters/turn-input-attachments] fake 适配器输入契约', () => {
  it('保留原始 input、附件元数据与投递方式', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'agentgo-conformance-attachments-'));
    const adapter = new FakeProviderAdapter({
      agentId: 'fake-agent',
      scriptPath,
      env: { FAKE_AGENT_SCENARIO: 'happy' },
    });
    fakeAdapterInputs.length = 0;
    const attachments = [
      {
        id: 'conformance-image',
        name: 'image.png',
        mimeType: 'image/png',
        size: 8,
        sha256: 'a'.repeat(64),
        daemonPath: '/nonexistent/conformance-image.png',
        workspacePath: '.agentgo/uploads/s/t/image.png',
      },
    ];
    try {
      await adapter.openSession({
        sessionId: 'conformance-attachments',
        workspacePath: workspace,
      });
      const events: unknown[] = [];
      for await (const event of adapter.startTurn({
        sessionId: 'conformance-attachments',
        turnId: 'conformance-attachments-turn',
        agentId: 'fake-agent',
        modelRef: { providerId: 'fake', modelId: 'fake-model-a' },
        effort: 'medium',
        route: 'native',
        input: 'original text',
        attachments,
        attachmentDelivery: 'path',
      })) {
        events.push(event);
      }
      expect(events.at(-1)).toMatchObject({ type: 'completed' });
      expect(fakeAdapterInputs.at(-1)).toMatchObject({
        input: 'original text',
        attachments,
        attachmentDelivery: 'path',
      });
    } finally {
      await adapter.close();
      await rm(workspace, { recursive: true, force: true });
    }
  });
});
