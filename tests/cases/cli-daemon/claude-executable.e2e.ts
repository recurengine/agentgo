import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { create } from '@bufbuild/protobuf';
import { EffortLevel, ModelRefSchema } from '@agentgo/proto/daemon';
import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import { startDaemon, waitFor, type DaemonProcess } from '../../harness/index.js';

const daemons: DaemonProcess[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe.skipIf(process.platform === 'win32')(
  '[claude-adapter/native-route] 打包 Daemon 使用本机 Claude Code',
  () => {
    it('把 PATH 中的 claude 传给 SDK 并实际 spawn', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'agentgo-claude-exec-'));
      dirs.push(dir);
      const binDir = join(dir, 'bin');
      await mkdir(binDir, { recursive: true });
      const marker = join(dir, 'claude-invoked');
      await writeFile(
        join(binDir, 'claude'),
        '#!/bin/sh\necho invoked > "$AGENTGO_CLAUDE_MARKER"\nexit 1\n',
        { mode: 0o755 },
      );
      const daemon = await startDaemon({
        scenario: 'happy',
        env: {
          AGENTGO_FAKE_AGENT: '',
          AGENTGO_AGENT_BIN_DIR: binDir,
          PATH: [binDir, process.env.PATH ?? ''].join(delimiter),
          AGENTGO_CLAUDE_MARKER: marker,
        },
      });
      daemons.push(daemon);
      onTestFailed(async () => {
        await daemon.capture();
      });

      const created = await daemon.client.createSession({
        agentId: 'claude',
        model: create(ModelRefSchema, { providerId: 'anthropic', modelId: 'default' }),
        effort: EffortLevel.MEDIUM,
      });
      const sessionId = created.session?.id;
      expect(sessionId).toBeDefined();
      if (sessionId === undefined) return;

      await daemon.client.startTurn({
        sessionId,
        clientTurnId: 'claude-executable',
        input: 'hello',
      });
      await waitFor(() => existsSync(marker), {
        timeout: 10_000,
        description: 'claude invoked',
      });
    }, 120_000);
  },
);
