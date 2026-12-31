import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import {
  assistantText,
  collectEventsUntil,
  fakeAcpAgentScript,
  startDaemon,
  type DaemonProcess,
} from '../../harness/index.js';

const daemons: DaemonProcess[] = [];
afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

const agents = ['gemini', 'opencode', 'qwen', 'kimi', 'deepseek'] as const;

describe('[multi-agent-adapters/acp-entry] 新增 Agent 适配器', () => {
  it('五个 CLI 适配器均可创建会话并流式完成', async () => {
    const env: Record<string, string> = {
      AGENTGO_FAKE_AGENT: '',
      FAKE_ACP_CONFIG_MODES: '1',
    };
    for (const agent of agents) {
      env[`AGENTGO_${agent.toUpperCase()}_BIN`] = process.execPath;
      env[`AGENTGO_${agent.toUpperCase()}_ACP_ARGS`] = fakeAcpAgentScript;
    }
    const daemon = await startDaemon({ scenario: 'happy', env });
    daemons.push(daemon);
    onTestFailed(async () => {
      await daemon.capture();
    });
    for (const agent of agents) {
      const created = await daemon.client.createSession({ agentId: agent });
      const sessionId = created.session?.id;
      expect(sessionId).toBeDefined();
      if (sessionId === undefined) continue;
      const eventsPromise = collectEventsUntil(
        daemon.client,
        sessionId,
        0,
        (event) => event.type === 'turn.completed',
      );      await daemon.client.startTurn({
        sessionId,
        clientTurnId: `turn-${agent}`,
        input: 'hello',
      });
      const events = await eventsPromise;
      expect(events.filter((event) => event.rowKind === 'line').length).toBeGreaterThan(0);
      expect(assistantText(events)).toBe('hello world');
      const loaded = await daemon.client.getSession({ sessionId });
      expect(loaded.session?.agentId).toBe(agent);
    }
  }, 120_000);
});
