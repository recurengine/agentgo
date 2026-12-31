import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

describe('[daemon/list-agents] 已注册 Agent 目录', () => {
  it('返回描述且不包含凭据', async () => {
    const daemon = await startTestDaemon('happy');
    daemons.push(daemon);
    const response = await daemon.client.listAgents({});
    const agent = response.agents.find((entry) => entry.id === 'fake-agent');
    expect(agent).toBeDefined();
    expect(agent?.inboundProtocol).toBe('fake_jsonl');
    expect(agent?.switchMode).toBe('perTurn');
    expect(agent?.toolCalling).toBe(true);
    expect(agent?.steering).toBe(true);
    expect(agent?.modes).toEqual(['default', 'plan', 'auto']);
    const noModes = response.agents.find((entry) => entry.id === 'fake-agent-no-modes');
    expect(noModes?.modes).toEqual([]);
    const serialized = JSON.stringify(response);
    expect(serialized).not.toContain(daemon.handle.endpoint.token);
    expect(serialized).not.toContain('Authorization');
    expect(serialized).not.toContain('apiKey');
  });
});
