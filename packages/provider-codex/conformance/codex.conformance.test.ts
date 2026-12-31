import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeProviderConformance } from '@agentgo/provider/conformance';
import { CodexProviderAdapter } from '../src/adapter.js';

const fixturePath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../tests/fixtures/fake-codex-app-server/index.mjs',
);

describeProviderConformance({
  name: 'codex-adapter',
  async create() {
    const workspace = await mkdtemp(join(tmpdir(), 'agentgo-codex-conformance-'));
    const adapter = new CodexProviderAdapter({
      home: workspace,
      command: process.execPath,
      args: [fixturePath],
      baseEnv: { PATH: process.env.PATH, FAKE_CODEX_MODE: 'happy' },
    });
    return {
      adapter,
      openInput: { sessionId: 'codex-conformance', workspacePath: workspace },
      turnInput: {
        sessionId: 'codex-conformance',
        turnId: 'codex-conformance-turn',
        agentId: 'codex',
        input: 'hello',
        modelRef: { providerId: 'openai', modelId: 'default' },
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
