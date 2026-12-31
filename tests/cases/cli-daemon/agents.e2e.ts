import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import { startDaemon, waitFor, type DaemonProcess } from '../../harness/index.js';

const daemons: DaemonProcess[] = [];
const paths: string[] = [];
afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
  await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe('[agents-management/install] CLI → Daemon Agent 检测/安装/默认', () => {
  it('通过 fake PATH/npm 检测安装并让默认 Agent 用于新会话', async () => {
    const binDir = await mkdtemp(join(tmpdir(), 'agentgo-cli-agent-bin-'));
    paths.push(binDir);
    const fakeNpm = join(binDir, 'npm');
    await writeFile(
      fakeNpm,
      '#!/bin/sh\nif [ "$1" = "view" ]; then echo 1.3.0; exit 0; fi\nprintf \'#!/bin/sh\\necho 1.2.3\\n\' > "$AGENTGO_AGENT_BIN_DIR/codex"\nchmod +x "$AGENTGO_AGENT_BIN_DIR/codex"\nexit 0\n',
    );
    await chmod(fakeNpm, 0o755);
    const daemon = await startDaemon({
      scenario: 'happy',
      env: {
        AGENTGO_AGENT_BIN_DIR: binDir,
        AGENTGO_AGENT_NPM: fakeNpm,
        PATH: `${binDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
      },
    });
    daemons.push(daemon);
    onTestFailed(async () => {
      await daemon.capture();
    });
    const detected = await daemon.client.detectAgents({});
    const codex = detected.agents.find((agent) => agent.id === 'codex');
    expect(codex?.installed).toBe(false);
    expect(codex?.latestVersion).toBe('1.3.0');
    expect(codex?.updateAvailable).toBe(false);

    const installed = await daemon.client.installAgent({ agentId: 'codex' });
    expect(installed.agent?.installed).toBe(true);
    expect(installed.agent?.version).toContain('1.2.3');
    await waitFor(async () => {
      const list = await daemon.client.listAgents({});
      return list.agents.find((agent) => agent.id === 'codex')?.installed === true ? true : null;
    });

    await daemon.client.setDefaultAgent({ agentId: 'codex' });
    const created = await daemon.client.createSession({ agentId: '' });
    expect(created.session?.agentId).toBe('codex');
    const listed = await daemon.client.listAgents({});
    expect(listed.agents.find((agent) => agent.id === 'codex')?.isDefault).toBe(true);
  });
});
