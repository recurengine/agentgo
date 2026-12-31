import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll } from 'vitest';
import { describeProviderConformance } from '@agentgo/provider/conformance';
import { AcpAgentAdapter } from '../src/acp/adapter.js';
import { ACP_AGENT_DEFINITIONS } from '../src/acp/defs.js';

const fixturePath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../tests/fixtures/fake-acp-agent/index.mjs',
);

let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'agentgo-acp-conformance-'));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

for (const definition of ACP_AGENT_DEFINITIONS) {
  describeProviderConformance({
    name: `acp-${definition.id}`,
    async create() {
      const workspace = await mkdtemp(join(root, `${definition.id}-`));
      const adapter = new AcpAgentAdapter({
        definition,
        command: process.execPath,
        args: [fixturePath],
        home: root,
        baseEnv: {
          PATH: process.env.PATH,
          FAKE_ACP_MODE: 'happy',
          FAKE_ACP_REQUESTS_FILE: join(root, `${definition.id}-requests.jsonl`),
        },
      });
      return {
        adapter,
        openInput: {
          sessionId: `session-${definition.id}`,
          workspacePath: workspace,
        },
        turnInput: {
          sessionId: `session-${definition.id}`,
          turnId: 'turn-1',
          agentId: definition.id,
          input: 'hello',
          modelRef: { providerId: 'fake', modelId: 'fake' },
          effort: 'medium',
          route: 'native',
        },
        cleanup: async () => {
          await adapter.close();
          await rm(workspace, { recursive: true, force: true });
        },
      };
    },
  });
}
