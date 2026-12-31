import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import type { Page } from 'playwright';
import {
  projectedTranscript,
  readSessionEvents,
  startDesktop,
  startProjectSession,
  waitFor,
  type DesktopProcess,
} from '../../harness/index.js';

const desktops: DesktopProcess[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(desktops.splice(0).map((desktop) => desktop.close()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function waitStatus(page: Page, status: string): Promise<void> {
  await page.waitForFunction(
    (expected) =>
      document.querySelector('[data-testid="session-status"]')?.textContent?.trim() === expected,
    status,
  );
}

async function openSession(page: Page): Promise<void> {
  await startProjectSession(page);
  await waitStatus(page, 'completed');
}

async function send(page: Page, text: string): Promise<void> {
  await page.getByTestId('chat-input').fill(text);
  await page.getByTestId('send').click();
  await page.waitForFunction(() => {
    const status = document
      .querySelector('[data-testid="session-status"]')
      ?.textContent?.trim();
    return status === 'running' || status === 'pending';
  });
}

interface RecordedInput {
  turnId: string | null;
  input: string;
}

async function recordedInputs(file: string): Promise<RecordedInput[]> {
  try {
    return (await readFile(file, 'utf8'))
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as RecordedInput);
  } catch {
    return [];
  }
}

describe('[desktop-chat/agent-switch] 发送消息后切换 Agent 再发消息', () => {
  it('保留历史、显示切换标记，第二轮使用跨 Agent handoff 且用户消息不重复', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentgo-desktop-switch-'));
    dirs.push(dir);
    const inputFile = join(dir, 'inputs.jsonl');
    const desktop = await startDesktop({
      scenario: 'happy',
      env: { FAKE_AGENT_INPUT_FILE: inputFile },
    });
    desktops.push(desktop);
    onTestFailed(async () => {
      await desktop.capture();
      await desktop.daemon.capture();
    });
    const { page, daemon } = desktop;

    await openSession(page);
    await page.waitForFunction(() =>
      (document.querySelector('[data-testid="agent-select"]') as HTMLSelectElement | null)
        ?.value === 'fake-agent',
    );

    await send(page, 'first message');
    await waitStatus(page, 'completed');
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="messages"]')?.textContent?.includes('hello world'),
    );

    await page.getByTestId('agent-select').selectOption('codex');
    await waitFor(async () => {
      const response = await daemon.client.listSessions({});
      return response.sessions[0]?.agentId === 'codex' ? response.sessions[0] : null;
    });
    await page.getByTestId('agent-switch').waitFor();

    await send(page, 'second message');
    await waitStatus(page, 'completed');
    await page.waitForFunction(() => {
      const text = document.querySelector('[data-testid="messages"]')?.textContent ?? '';
      const replies = text.match(/hello world/g)?.length ?? 0;
      return text.includes('first message') && text.includes('second message') && replies >= 2;
    });

    const visible = await page.getByTestId('messages').textContent();
    expect(visible?.match(/first message/g)?.length).toBe(1);
    expect(visible?.match(/second message/g)?.length).toBe(1);
    expect(visible).not.toContain('[Conversation transcript]');
    expect(visible).not.toContain('End of prior transcript');

    const sessionId = (await daemon.client.listSessions({})).sessions[0]?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;
    const events = await readSessionEvents(daemon.client, sessionId);
    const lineRows = events.filter((event) => event.rowKind === 'line');
    const providers = new Set(lineRows.map((event) => event.provider));
    expect(providers).toContain('fake');
    expect(providers).toContain('openai');
    const transcript = projectedTranscript(events);
    expect(transcript.filter((item) => item.type === 'user').map((item) => item.text)).toEqual([
      'first message',
      'second message',
    ]);
    expect(
      transcript.filter((item) => item.type === 'agentMessage').map((item) => item.text),
    ).toEqual(['hello world', 'hello world']);
    expect(transcript.some((item) => item.type === 'agentSwitch')).toBe(true);

    const recorded = await recordedInputs(inputFile);
    expect(recorded).toHaveLength(2);
    expect(recorded[0]?.input).toBe('first message');
    expect(recorded[1]?.input).toContain('[Conversation transcript]');
    expect(recorded[1]?.input).toContain('User: first message');
    expect(recorded[1]?.input).toContain('Assistant: hello world');
    expect(recorded[1]?.input).toContain('\n\nsecond message');
  }, 120_000);
});
