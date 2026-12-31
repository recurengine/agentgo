import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describeProviderConformance } from '@agentgo/provider/conformance';
import { ClaudeProviderAdapter } from '../src/adapter.js';
import { createFakeClaudeQuery } from '../src/testing/index.js';

describeProviderConformance({
  name: 'claude-adapter',
  async create() {
    const workspace = await mkdtemp(join(tmpdir(), 'agentgo-claude-conformance-'));
    const adapter = new ClaudeProviderAdapter({
      home: workspace,
      queryImpl: createFakeClaudeQuery([
        { type: 'system', subtype: 'init', session_id: 'claude-conformance-session' },
        { type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } },
        {
          type: 'result',
          subtype: 'success',
          result: 'ok',
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      ]),
    });
    return {
      adapter,
      openInput: { sessionId: 'claude-conformance', workspacePath: workspace },
      turnInput: {
        sessionId: 'claude-conformance',
        turnId: 'claude-conformance-turn',
        agentId: 'claude',
        input: 'hello',
        modelRef: { providerId: 'anthropic', modelId: 'default' },
        effort: 'medium',
        route: 'native',
      },
      async cleanup() {
        await adapter.close();
        await rm(workspace, { recursive: true, force: true });
      },
    };
  },
});
