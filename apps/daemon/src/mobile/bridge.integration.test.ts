import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, afterEach } from 'vitest';
import type { ServerClients } from '@agentgo/client/server';
import {
  decodeFrame,
  decodeMobilePush,
  decodeMobileResponse,
  decodeRelayPayload,
  encodeFrame,
  encodeMobileRequest,
  openRelayPayload,
  sealRelayPayload,
} from '@agentgo/client/relay';
import type { MobileAgent, MobileEvent, MobileRequest, MobileSession } from '@agentgo/core/mobile';
import { MobileRelayService } from './service.js';
import type { CloudSessionStore } from '../cloud/session.js';
import { SessionGitInfoService } from '../sessions/git-info.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { EventRepository, SettingsRepository } from '../store/index.js';
import { daemonRelayCodec } from './payload-codec.js';

const CONN_ID = 'conn-1';

function fakeServer(): ServerClients {
  return {
    mobile: {
      registerComputer: async () => ({ computerId: 7n }),
    },
  } as unknown as ServerClients;
}

function fakeCloud(
  server: ServerClients = fakeServer(),
  accessToken: () => string | null = () => 'user-token',
): CloudSessionStore {
  const loggedIn = () => accessToken() !== null;
  return {
    view: () => ({
      loggedIn: loggedIn(),
      user: { id: 1n, email: '', name: '' },
      serverUrl: 'http://127.0.0.1:1',
      offline: false,
    }),
    getServerUrl: () => 'http://127.0.0.1:1',
    getAccessToken: async () => accessToken(),
    clients: () => server,
    withSession: async (operation: (clients: ServerClients) => Promise<unknown>) =>
      operation(server),
  } as unknown as CloudSessionStore;
}

const daemons: TestDaemon[] = [];
const paths: string[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
  await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

class FakeSocket {
  readyState = 1;
  binaryType?: string;
  sent: ArrayBuffer[] = [];
  private readonly listeners = new Map<string, ((event: unknown) => void)[]>();

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? [];
    set.push(listener);
    this.listeners.set(type, set);
  }

  send(data: string | ArrayBuffer | ArrayBufferView | Blob): void {
    if (!(data instanceof ArrayBuffer)) throw new Error('expected ArrayBuffer');
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
    this.emit('close', {});
  }

  open(): void {
    this.readyState = 1;
    this.emit('open', {});
  }

  message(data: ArrayBuffer): void {
    this.emit('message', { data });
  }

  private emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

async function waitFor<T>(
  condition: () => T | null | undefined,
  timeout = 5_000,
): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = condition();
    if (value !== null && value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('waitFor timeout');
}

function exactBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function sealedRequest(
  key: string,
  request: MobileRequest,
  computerId: string,
): ArrayBuffer {
  const sealed = sealRelayPayload(key, encodeMobileRequest(request), computerId, 'raw');
  return exactBuffer(encodeFrame({ kind: 'request', sourceConnId: CONN_ID }, sealed, 'raw'));
}

function decodeFrames(socket: FakeSocket, key: string, computerId: string) {
  return socket.sent.map((raw) => {
    const frame = decodeFrame(new Uint8Array(raw));
    const plain = openRelayPayload(key, frame.sealed, computerId, frame.encoding);
    switch (frame.route.kind) {
      case 'response':
        return decodeMobileResponse(plain);
      case 'push':
        return decodeMobilePush(plain);
      default:
        throw new Error(`unexpected relay frame kind: ${frame.route.kind}`);
    }
  });
}

/** Send a sealed ping so direct dispatch tests exercise the relay round-trip. */
async function bindDevice(
  socket: FakeSocket,
  service: MobileRelayService,
): Promise<void> {
  const info = service.info();
  socket.message(sealedRequest(info.pairingKey, request('ping', {}), info.computerId));
  await waitFor(() =>
    decodeFrames(socket, info.pairingKey, info.computerId).some(
      (frame) => frame.kind === 'response' && frame.ok,
    )
      ? true
      : null,
  );
}

async function waitForNotice(
  socket: FakeSocket,
  service: MobileRelayService,
  sessionId: string,
  afterLastSeq = 0,
): Promise<void> {
  const info = service.info();
  await waitFor(() =>
    decodeFrames(socket, info.pairingKey, info.computerId).some(
      (frame) =>
        frame.kind === 'session_events_changed' &&
        frame.sessionId === sessionId &&
        frame.lastSeq >= afterLastSeq,
    )
      ? true
      : null,
  );
}

async function pullUntil(
  service: MobileRelayService,
  sessionId: string,
  afterSeq: number,
  predicate: (events: MobileEvent[]) => boolean,
  timeout = 5_000,
): Promise<{ events: MobileEvent[]; lastSeq: number }> {
  const started = Date.now();
  const events: MobileEvent[] = [];
  let cursor = afterSeq;
  while (Date.now() - started < timeout) {
    const page = (await service.dispatch(
      CONN_ID,
      request('list_session_events', { sessionId, afterSeq: cursor }),
    )) as { events: MobileEvent[]; lastSeq: number };
    if (page.events.length > 0) {
      events.push(...page.events);
      cursor = page.events.at(-1)!.seq;
    }
    if (predicate(events)) return { events, lastSeq: cursor };
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('pullUntil timeout');
}

async function daemon(scenario = 'slow'): Promise<TestDaemon> {
  const instance = await startTestDaemon(scenario);
  daemons.push(instance);
  return instance;
}

async function gitDaemon(): Promise<TestDaemon> {
  // 同 RPC 集成测试：注入不缓存的探测服务，立即观察创建会话后的文件变更。
  const instance = await startTestDaemon({
    scenario: 'happy',
    gitInfo: new SessionGitInfoService({ ttl: 0 }),
  });
  daemons.push(instance);
  return instance;
}

function request(method: MobileRequest['method'], params: Record<string, unknown>, id = 'r1'): MobileRequest {
  return { kind: 'request', id, method, params };
}

const execFileAsync = promisify(execFile);

async function gitRepo(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'agentgo-mobile-git-'));
  paths.push(path);
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: path });
  await execFileAsync('git', ['config', 'user.email', 'e2e@example.com'], { cwd: path });
  await execFileAsync('git', ['config', 'user.name', 'E2E'], { cwd: path });
  await writeFile(join(path, 'README.md'), '# project\n');
  await execFileAsync('git', ['add', '.'], { cwd: path });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: path });
  return path;
}

describe('[mobile-remote-access/session-list] 手机会话目录', () => {
  it('返回 Daemon 的会话与最后游标', async () => {
    const testDaemon = await daemon();
    const session = await testDaemon.handle.manager.createSession('fake-agent');
    const result = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_sessions', {}),
    )) as {
      sessions: Array<{
        id: string;
        title: string;
        lastSeq: number;
        createdAt: number;
        lastUserMessageAt: number;
      }>;
    };
    expect(result.sessions.map((item) => item.id)).toContain(session.id);
    expect(result.sessions.every((item) => typeof item.lastSeq === 'number')).toBe(true);
    expect(result.sessions.every((item) => typeof item.title === 'string')).toBe(true);
    expect(result.sessions.every((item) => typeof item.lastUserMessageAt === 'number')).toBe(
      true,
    );
    expect(result.sessions.every((item) => item.lastUserMessageAt >= item.createdAt)).toBe(
      true,
    );
    expect(result.sessions.every((item) => !('history' in item))).toBe(true);
    const initialLastUserMessageAt = result.sessions.find(
      (item) => item.id === session.id,
    )?.lastUserMessageAt;

    const changed = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('set_session_model', {
        sessionId: session.id,
        model: { providerId: 'fake', modelId: 'fake-model-b' },
        effort: 'high',
        clientRequestId: 'mobile-model-1',
      }),
    )) as { effectiveAt: string; strategy: string };
    expect(changed.effectiveAt).toBe('next_turn');
    expect(changed.strategy).toBe('none');
    const switchedAgent = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('set_session_agent', {
        sessionId: session.id,
        agentId: 'fake-agent-b',
      }),
    )) as { session: { agentId: string } };
    expect(switchedAgent.session.agentId).toBe('fake-agent-b');

    const afterMetadata = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_sessions', {}),
    )) as { sessions: Array<{ id: string; lastUserMessageAt: number }> };
    expect(
      afterMetadata.sessions.find((item) => item.id === session.id)?.lastUserMessageAt,
    ).toBe(initialLastUserMessageAt);
  });
});

describe('[mobile-remote-access/session-last-seq] 会话快照游标', () => {
  it('get_session/list_sessions/list_session_changes 返回真实最大事件游标', async () => {
    const testDaemon = await daemon('happy');
    const session = await testDaemon.handle.manager.createSession('fake-agent');
    await testDaemon.handle.manager.startTurn(session.id, 'mobile-last-seq', 'hello');
    await waitFor(() =>
      testDaemon.handle.manager.getSession(session.id).status === 'completed' ? true : null,
    );

    const events = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_session_events', {
        sessionId: session.id,
        afterSeq: 0,
        limit: 100,
      }),
    )) as { events: Array<{ seq: number }>; lastSeq: number; firstSeq: number };
    expect(events.lastSeq).toBeGreaterThan(0);
    expect(events.lastSeq).toBe(events.events.at(-1)?.seq);

    const loaded = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('get_session', { sessionId: session.id }),
    )) as { session: MobileSession };
    expect(loaded.session.lastSeq).toBe(events.lastSeq);

    const listed = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_sessions', {}),
    )) as { sessions: MobileSession[] };
    expect(listed.sessions.find((item) => item.id === session.id)?.lastSeq).toBe(
      events.lastSeq,
    );

    const changes = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_session_changes', {}),
    )) as {
      changes: Array<{ kind: string; session?: MobileSession }>;
    };
    expect(
      changes.changes.find(
        (change) => change.kind === 'session' && change.session?.id === session.id,
      )?.session?.lastSeq,
    ).toBe(events.lastSeq);
  });
});

describe('[mobile-remote-access/session-list-order] 手机列表顺序', () => {
  it('按最后用户消息时间倒序返回最近发送的会话', async () => {
    const testDaemon = await daemon('happy');
    const first = await testDaemon.handle.manager.createSession('fake-agent');
    await testDaemon.handle.manager.createSession('fake-agent');
    await testDaemon.handle.manager.createSession('fake-agent');

    await new Promise((resolve) => setTimeout(resolve, 5));
    const started = await testDaemon.handle.manager.startTurn(first.id, 'mobile-order', 'hello');
    await waitFor(() =>
      testDaemon.handle.manager.getSession(first.id).status === 'completed' ? true : null,
    );

    const result = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_sessions', {}),
    )) as { sessions: Array<{ id: string; lastUserMessageAt: number }> };
    expect(result.sessions[0]?.id).toBe(first.id);
    expect(result.sessions[0]?.lastUserMessageAt).toBe(started.turn.createdAt);
  });
});

describe('[mobile-remote-access/session-events] 手机历史事件', () => {
  it('分页返回 durable 事件且不包含 live delta', async () => {
    const testDaemon = await daemon('rich');
    const session = await testDaemon.handle.manager.createSession('fake-agent');
    await testDaemon.handle.manager.startTurn(session.id, 'mobile-events', 'hello');
    await waitFor(() =>
      testDaemon.handle.manager.getSession(session.id).status === 'completed' ? true : null,
    );
    const result = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_session_events', {
        sessionId: session.id,
        afterSeq: 0,
        limit: 100,
      }),
    )) as { events: Array<{ type: string }>; lastSeq: number };
    expect(result.events.map((event) => event.type)).toEqual(
      expect.arrayContaining(['turn.started', 'turn.completed']),
    );
    expect(result.events.some((event) => event.type === 'turn.delta')).toBe(false);
    expect(result.lastSeq).toBeGreaterThan(0);
  });
});

describe('[mobile-remote-access/session-events-before] 手机反向分页', () => {
  it('返回游标之前的最新一页与 firstSeq', async () => {
    const testDaemon = await daemon('rich');
    const session = await testDaemon.handle.manager.createSession('fake-agent');
    await testDaemon.handle.manager.startTurn(session.id, 'mobile-before', 'hello');
    await waitFor(() =>
      testDaemon.handle.manager.getSession(session.id).status === 'completed' ? true : null,
    );
    const all = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_session_events', {
        sessionId: session.id,
        afterSeq: 0,
        limit: 100,
      }),
    )) as { events: Array<{ seq: number }>; lastSeq: number; firstSeq: number };
    expect(all.events.length).toBeGreaterThan(2);
    const cursor = all.events[Math.floor(all.events.length / 2)]!.seq;
    const page = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_session_events', {
        sessionId: session.id,
        beforeSeq: cursor,
        limit: 2,
      }),
    )) as { events: Array<{ seq: number }>; lastSeq: number; firstSeq: number };
    expect(page.events.length).toBeGreaterThan(0);
    expect(page.events.length).toBeLessThanOrEqual(2);
    expect(page.events.every((event) => event.seq < cursor)).toBe(true);
    expect(page.events.map((event) => event.seq)).toEqual(
      [...page.events.map((event) => event.seq)].sort((left, right) => left - right),
    );
    expect(page.firstSeq).toBe(all.firstSeq);
    expect(page.firstSeq).toBe(all.events[0]!.seq);
    expect(page.lastSeq).toBe(all.lastSeq);

    const oldest = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_session_events', {
        sessionId: session.id,
        beforeSeq: all.firstSeq,
        limit: 10,
      }),
    )) as { events: Array<{ seq: number }>; firstSeq: number };
    expect(oldest.events).toEqual([]);
    expect(oldest.firstSeq).toBe(all.firstSeq);
  });
});

describe('[mobile-remote-access/session-events-byte-budget] 手机事件页字节预算', () => {
  it('单页响应受字节预算约束，超大事件单独返回且分页连续', async () => {
    const testDaemon = await daemon('happy');
    const session = await testDaemon.handle.manager.createSession('fake-agent');
    const repository = new EventRepository(testDaemon.handle.db);
    const appended = [
      { text: 'a'.repeat(64) },
      { blob: 'x'.repeat(2 * 1024 * 1024) },
      { text: 'b'.repeat(64) },
      { text: 'c'.repeat(64) },
    ].map((payload, index) =>
      repository.appendDaemonEvent({
        sessionId: session.id,
        type: 'assistant',
        payload,
        createdAt: index + 1,
      }),
    );
    const hugeSeq = appended[1]!.seq;
    const allSeqs = repository
      .readAfter(session.id, 0)
      .map((event) => event.seq);
    expect(allSeqs.at(-1)).toBe(appended.at(-1)!.seq);

    const forwardPages: Array<{ events: MobileEvent[] }> = [];
    let cursor = 0;
    for (;;) {
      const page = (await testDaemon.handle.mobile.dispatch(
        CONN_ID,
        request('list_session_events', {
          sessionId: session.id,
          afterSeq: cursor,
          limit: 50,
        }),
      )) as { events: MobileEvent[]; lastSeq: number; firstSeq: number };
      if (page.events.length === 0) break;
      forwardPages.push(page);
      cursor = page.events.at(-1)!.seq;
    }
    expect(forwardPages.flatMap((page) => page.events.map((event) => event.seq))).toEqual(
      allSeqs,
    );
    const forwardHuge = forwardPages.find((page) =>
      page.events.some((event) => event.seq === hugeSeq),
    );
    expect(forwardHuge?.events.map((event) => event.seq)).toEqual([hugeSeq]);
    for (const page of forwardPages) {
      if (page === forwardHuge) continue;
      const bytes = page.events.reduce(
        (sum, event) => sum + Buffer.byteLength(event.payloadJson, 'utf8'),
        0,
      );
      expect(bytes).toBeLessThanOrEqual(2 * 1024 * 1024);
    }

    const reversePages: Array<{ events: MobileEvent[] }> = [];
    let beforeSeq = allSeqs.at(-1)! + 1;
    for (;;) {
      const page = (await testDaemon.handle.mobile.dispatch(
        CONN_ID,
        request('list_session_events', {
          sessionId: session.id,
          beforeSeq,
          limit: 50,
        }),
      )) as { events: MobileEvent[]; lastSeq: number; firstSeq: number };
      if (page.events.length === 0) break;
      reversePages.push(page);
      beforeSeq = page.events[0]!.seq;
    }
    expect(
      reversePages
        .flatMap((page) => page.events.map((event) => event.seq))
        .sort((left, right) => left - right),
    ).toEqual(allSeqs);
    const reverseHuge = reversePages.find((page) =>
      page.events.some((event) => event.seq === hugeSeq),
    );
    expect(reverseHuge?.events.map((event) => event.seq)).toEqual([hugeSeq]);
    for (const page of reversePages) {
      if (page === reverseHuge) continue;
      const bytes = page.events.reduce(
        (sum, event) => sum + Buffer.byteLength(event.payloadJson, 'utf8'),
        0,
      );
      expect(bytes).toBeLessThanOrEqual(2 * 1024 * 1024);
    }
  });
});

describe('[mobile-remote-access/mobile-tool-payload-projection] 手机中继工具载荷投影', () => {
  it('durable 工具事件只下发截断投影，普通文本与本地存储保持完整', async () => {
    const testDaemon = await daemon('happy');
    const session = await testDaemon.handle.manager.createSession('fake-agent');
    const repository = new EventRepository(testDaemon.handle.db);
    const huge = 'A'.repeat(300_000);
    const assistantText = 'assistant reply '.repeat(200);
    const [assistantLine, resultLine] = repository.appendLines([
      {
        sessionId: session.id,
        nativeSessionId: 'native-mobile-projection',
        provider: 'openai',
        createdAt: 1,
        entry: {
          type: 'assistant',
          uuid: 'assistant-tool-1',
          parentUuid: null,
          timestamp: '2026-12-16T00:00:00.000Z',
          message: {
            role: 'assistant',
            content: [
              { type: 'text', text: assistantText },
              {
                type: 'tool_use',
                id: 'tool-huge',
                name: 'cloudflare.execute',
                input: {
                  server: 'cloudflare',
                  tool: 'execute',
                  arguments: { code: `atob("${huge}")` },
                },
              },
            ],
          },
        },
      },
      {
        sessionId: session.id,
        nativeSessionId: 'native-mobile-projection',
        provider: 'openai',
        createdAt: 2,
        entry: {
          type: 'user',
          uuid: 'user-tool-1',
          parentUuid: 'assistant-tool-1',
          timestamp: '2026-12-16T00:00:01.000Z',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'tool-huge', content: huge }],
          },
          toolUseResult: { content: huge, exitCode: 0 },
        },
      },
    ]);

    const page = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_session_events', {
        sessionId: session.id,
        afterSeq: 0,
        limit: 50,
      }),
    )) as { events: MobileEvent[] };
    const mobileAssistant = page.events.find((event) => event.seq === assistantLine!.seq);
    const mobileResult = page.events.find((event) => event.seq === resultLine!.seq);
    expect(mobileAssistant?.payloadJson.length).toBeLessThan(30_000);
    expect(mobileResult?.payloadJson.length).toBeLessThan(30_000);
    const assistantPayload = JSON.parse(mobileAssistant!.payloadJson) as {
      message: { content: Array<Record<string, unknown>> };
    };
    expect(assistantPayload.message.content[0]?.text).toBe(assistantText);
    const toolUse = assistantPayload.message.content[1]!;
    expect(toolUse.name).toBe('cloudflare.execute');
    const toolInput = toolUse.input as { server: string; tool: string; arguments: { code: string } };
    expect(toolInput.server).toBe('cloudflare');
    expect(toolInput.tool).toBe('execute');
    expect(toolInput.arguments.code).toContain('truncated for mobile');
    expect(toolInput.arguments.code.length).toBeLessThan(6_000);

    const resultPayload = JSON.parse(mobileResult!.payloadJson) as {
      message: { content: Array<Record<string, unknown>> };
      toolUseResult: { content: string; exitCode: number };
    };
    expect(resultPayload.message.content[0]?.tool_use_id).toBe('tool-huge');
    expect(String(resultPayload.message.content[0]?.content)).toContain('truncated for mobile');
    expect(resultPayload.toolUseResult.exitCode).toBe(0);
    expect(resultPayload.toolUseResult.content).toContain('truncated for mobile');

    const stored = repository.readAfter(session.id, 0);
    const storedAssistant = stored.find((event) => event.seq === assistantLine!.seq);
    expect(JSON.stringify(storedAssistant?.payload)).toContain(huge);
  });
});

describe('[mobile-privacy/route] AI receiver consent', () => {
  it('rejects an obsolete model, cross-session reuse, idle fallback and unapproved steering', async () => {
    const { handle } = await daemon('slow');
    const { id: sessionId } = await handle.manager.createSession('fake-agent');
    const call = (method: MobileRequest['method'], fields: Record<string, unknown> = {}) =>
      handle.mobile.dispatch(CONN_ID, request(method, { sessionId, ...fields }));
    const preview = () => call('get_ai_recipient') as Promise<{ id: string; model: string }>;
    const first = await preview();
    expect(first).toMatchObject({ provider: 'Fake', origin: '', idle: false });
    const other = await handle.manager.createSession('fake-agent');
    expect(await call('get_ai_recipient', { sessionId: other.id })).not.toMatchObject({ id: first.id });

    const target = { modelId: first.model === 'fake-model-a' ? 'fake-model-b' : 'fake-model-a', providerId: 'fake' };
    const idle = await call('get_ai_recipient', { switching: true, model: target }) as { id: string };
    expect(idle.id).toBe('idle');
    await call('set_session_model', {
      model: target, effort: 'medium', clientRequestId: 'change', aiRecipientId: idle.id,
    });
    const next = await preview();
    expect(next.id).not.toBe(first.id);
    const turn = { input: 'slow', clientTurnId: 'guarded-turn' };
    await expect(call('start_turn', { ...turn, aiRecipientId: first.id })).rejects.toThrow('ai_recipient_changed');
    expect(handle.manager.getSession(sessionId).activeTurnId).toBeNull();
    await call('start_turn', { ...turn, aiRecipientId: next.id });
    expect((await preview()).id).toBe(next.id);
    const change = {
      model: { providerId: 'fake', modelId: first.model }, effort: 'medium', clientRequestId: 'change-again',
    };
    await expect(call('set_session_model', {
      ...change, autoFallback: true, aiRecipientId: idle.id,
    })).rejects.toThrow('ai_recipient_changed');
    await expect(call('set_session_model', {
      ...change, aiRecipientId: next.id,
    })).rejects.toThrow('ai_recipient_changed');
    const follow = { input: 'keep going', clientMessageId: 'revision' };
    await expect(call('steer_turn', { ...follow, aiRecipientId: first.id })).rejects.toThrow('ai_recipient_changed');
    await expect(call('steer_turn', { ...follow, aiRecipientId: next.id })).resolves.toMatchObject({
      messageId: 'agentgo-steered-revision',
    });
    await call('interrupt_turn');
  });
});

describe('[mobile-remote-access/steer-running-turn] 手机运行中注入', () => {
  it('注入当前 turn 并返回 durable 用户行标识', async () => {
    const testDaemon = await daemon('slow');
    const session = await testDaemon.handle.manager.createSession('fake-agent');
    const started = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('start_turn', {
        sessionId: session.id,
        clientTurnId: 'mobile-steer',
        input: 'slow',
      }),
    )) as { turn: { id: string } };

    const result = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('steer_turn', {
        sessionId: session.id,
        clientMessageId: 'mobile-steer-1',
        input: 'keep going',
      }),
    )) as { turnId: string; messageId: string };
    expect(result.turnId).toBe(started.turn.id);
    expect(result.messageId).toBe('agentgo-steered-mobile-steer-1');

    const events = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_session_events', {
        sessionId: session.id,
        afterSeq: 0,
        limit: 100,
      }),
    )) as { events: Array<{ type: string; uuid?: string; turnId?: string }> };
    expect(
      events.events.some(
        (event) =>
          event.uuid === 'agentgo-steered-mobile-steer-1' &&
          event.turnId === started.turn.id,
      ),
    ).toBe(true);

    await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('interrupt_turn', { sessionId: session.id }),
    );
  });

  it('无 active turn 时拒绝且不写行', async () => {
    const testDaemon = await daemon();
    const session = await testDaemon.handle.manager.createSession('fake-agent');
    await expect(
      testDaemon.handle.mobile.dispatch(
        CONN_ID,
        request('steer_turn', {
          sessionId: session.id,
          clientMessageId: 'mobile-steer-missing',
          input: 'hello',
        }),
      ),
    ).rejects.toThrow('no_active_turn');
  });
});

describe('[mobile-remote-access/interrupt] 手机中断', () => {
  it('运行中中断后回到空闲', async () => {
    const testDaemon = await daemon('slow');
    const session = await testDaemon.handle.manager.createSession('fake-agent');
    await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('start_turn', {
        sessionId: session.id,
        clientTurnId: 'mobile-interrupt',
        input: 'slow',
      }),
    );
    await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('interrupt_turn', { sessionId: session.id }),
    );
    const loaded = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('get_session', { sessionId: session.id }),
    )) as { session: { status: string } };
    expect(loaded.session.status).toBe('completed');
  });
});

describe('[daemon/mobile-relay-info] 电脑身份与加密请求', () => {
  it('身份稳定且不返回私钥/令牌，单钥解密响应', async () => {
    const testDaemon = await daemon();
    const info = testDaemon.handle.mobile.info();
    expect(info.computerId).toBe('');
    expect(info.pairingKey.length).toBeGreaterThan(10);
    expect(info).not.toHaveProperty('privateKey');
    expect(info).not.toHaveProperty('publicKey');
    expect(info).not.toHaveProperty('userToken');
    expect(testDaemon.handle.mobile.info()).toEqual(info);

    const rpcInfo = await testDaemon.client.getMobileRelayInfo({});
    expect(rpcInfo.computerId).toBe(0n);
    expect(rpcInfo.pairingKey).toBe(info.pairingKey);
    expect(rpcInfo.enabled).toBe(false);

    let socket: FakeSocket | null = null;
    const fake = fakeServer();
    const service = new MobileRelayService({
      manager: testDaemon.handle.manager,
      db: testDaemon.handle.db,
      cloud: fakeCloud(fake),
      webSocketFactory: () => {
        socket = new FakeSocket();
        return socket as unknown as WebSocket;
      },
    });
    await service.configure({ enabled: true });
    expect(service.info().enabled).toBe(true);
    expect(socket).not.toBeNull();
    const activeSocket: FakeSocket = socket as unknown as FakeSocket;
    const shared = service.info().pairingKey;
    activeSocket.message(
      sealedRequest(shared, request('list_sessions', {}), service.info().computerId),
    );
    const response = await waitFor(() => {
      const frames = decodeFrames(activeSocket, shared, service.info().computerId) as {
        kind: string;
        ok?: boolean;
      }[];
      return frames.find((frame) => frame.kind === 'response' && frame.ok === true) ?? null;
    });
    expect(response).toMatchObject({ kind: 'response', id: 'r1' });
    service.close();
    expect(service.info().enabled).toBe(false);
    expect(activeSocket.readyState).toBe(3);
  });
});

describe('[mobile-remote-access/relay-ping-method] 密封 ping', () => {
  it('返回密封 pong', async () => {
    const testDaemon = await daemon();
    let socket: FakeSocket | null = null;
    const service = new MobileRelayService({
      manager: testDaemon.handle.manager,
      db: testDaemon.handle.db,
      cloud: fakeCloud(fakeServer()),
      webSocketFactory: () => {
        socket = new FakeSocket();
        return socket as unknown as WebSocket;
      },
    });
    await service.configure({ enabled: true });
    const activeSocket = socket as unknown as FakeSocket;
    const shared = service.info().pairingKey;
    activeSocket.message(
      sealedRequest(shared, request('ping', {}), service.info().computerId),
    );
    const response = await waitFor(() => {
      const frames = decodeFrames(activeSocket, shared, service.info().computerId) as {
        kind: string;
        ok?: boolean;
        result?: unknown;
      }[];
      return frames.find((frame) => frame.kind === 'response' && frame.ok === true) ?? null;
    });
    expect(response).toMatchObject({
      kind: 'response',
      id: 'r1',
      result: { pong: true },
    });
    service.close();
  });
});

describe('[mobile-remote-access/events-cursor] 变更通知与游标拉取', () => {
  it('订阅后收到变更通知，按游标拉取；重连只补后续事件', async () => {
    const testDaemon = await daemon('slow');
    let socket: FakeSocket | null = null;
    const service = new MobileRelayService({
      manager: testDaemon.handle.manager,
      db: testDaemon.handle.db,
      cloud: fakeCloud(),
      webSocketFactory: () => {
        socket = new FakeSocket();
        return socket as unknown as WebSocket;
      },
    });
    await service.configure({ enabled: true });
    const activeSocket: FakeSocket = socket as unknown as FakeSocket;
    await bindDevice(activeSocket, service);
    const session = await testDaemon.handle.manager.createSession('fake-agent');
    await service.dispatch(
      CONN_ID,
      request('sync_subscriptions', { sessionIds: [session.id] }),
    );
    activeSocket.sent = [];
    await service.dispatch(
      CONN_ID,
      request('start_turn', {
        sessionId: session.id,
        clientTurnId: 'mobile-turn-1',
        input: 'slow',
      }),
    );
    await waitForNotice(activeSocket, service, session.id);
    const first = await pullUntil(
      service,
      session.id,
      0,
      (events) => events.some((event) => event.type === 'turn.completed'),
    );
    expect(first.events.some((event) => event.type === 'turn.started')).toBe(true);
    expect(first.events.at(-1)?.type).toBe('turn.completed');
    const lastSeq = first.lastSeq;

    await service.dispatch(CONN_ID, request('sync_subscriptions', { sessionIds: [] }));
    activeSocket.sent = [];
    await service.dispatch(
      CONN_ID,
      request('sync_subscriptions', { sessionIds: [session.id] }),
    );
    activeSocket.sent = [];
    await service.dispatch(
      CONN_ID,
      request('start_turn', {
        sessionId: session.id,
        clientTurnId: 'mobile-turn-2',
        input: 'slow',
      }),
    );
    await waitForNotice(activeSocket, service, session.id, lastSeq + 1);
    const second = await pullUntil(
      service,
      session.id,
      lastSeq,
      (events) => events.some((event) => event.type === 'turn.completed'),
    );
    expect(second.events.every((event) => event.seq > lastSeq)).toBe(true);
    const sequences = second.events.map((event) => event.seq);
    expect(new Set(sequences).size).toBe(sequences.length);
    service.close();
  });
});

describe('[mobile-remote-access/permission] 手机权限回传', () => {
  it('权限请求可通过手机响应并完成 turn', async () => {
    const testDaemon = await daemon('permission');
    let socket: FakeSocket | null = null;
    const service = new MobileRelayService({
      manager: testDaemon.handle.manager,
      db: testDaemon.handle.db,
      cloud: fakeCloud(),
      webSocketFactory: () => {
        socket = new FakeSocket();
        return socket as unknown as WebSocket;
      },
    });
    await service.configure({ enabled: true });
    const activeSocket: FakeSocket = socket as unknown as FakeSocket;
    await bindDevice(activeSocket, service);
    const session = await testDaemon.handle.manager.createSession('fake-agent');
    await service.dispatch(
      CONN_ID,
      request('sync_subscriptions', { sessionIds: [session.id] }),
    );
    activeSocket.sent = [];
    await service.dispatch(
      CONN_ID,
      request('start_turn', {
        sessionId: session.id,
        clientTurnId: 'mobile-permission-1',
        input: 'go',
      }),
    );
    await waitForNotice(activeSocket, service, session.id);
    const permissionEvents = await pullUntil(
      service,
      session.id,
      0,
      (events) => events.some((event) => event.type === 'permission.requested'),
    );
    const permissionEvent = permissionEvents.events.find(
      (event) => event.type === 'permission.requested',
    );
    if (permissionEvent === undefined) throw new Error('permission event missing');
    const permission = JSON.parse(permissionEvent.payloadJson) as {
      permissionId: string;
    };
    await service.dispatch(
      CONN_ID,
      request('respond_permission', {
        sessionId: session.id,
        permissionId: permission.permissionId,
        allow: true,
      }),
    );
    await pullUntil(
      service,
      session.id,
      permissionEvents.lastSeq,
      (events) => events.some((event) => event.type === 'turn.completed'),
    );
    const loaded = await service.dispatch(
      CONN_ID,
      request('get_session', { sessionId: session.id }),
    );
    expect((loaded as { session: { status: string } }).session.status).toBe('completed');
    service.close();
  });
});

describe('[mobile-remote-access/set-session-mode] 手机模式选择', () => {
  it('返回 Agent 模式并支持 set_session_mode', async () => {
    const testDaemon = await daemon();
    const session = await testDaemon.handle.manager.createSession('fake-agent');
    const listed = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_agents', {}),
    )) as { agents: Array<{ id: string; modes?: string[] }> };
    expect(listed.agents.find((agent) => agent.id === 'fake-agent')?.modes).toEqual([
      'default',
      'plan',
      'auto',
    ]);

    const changed = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('set_session_mode', { sessionId: session.id, mode: 'plan' }),
    )) as { effectiveAt: string; strategy: string };
    expect(changed.effectiveAt).toBe('next_turn');
    expect(changed.strategy).toBe('none');

    const fetched = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('get_session', { sessionId: session.id }),
    )) as { session: { desiredMode?: string } };
    expect(fetched.session.desiredMode).toBe('plan');
  });
});

const authenticatedProbe = {
  statusFor: async () => 'authenticated' as const,
  invalidate: () => undefined,
};

async function agentEnv(
  npmScript: string,
): Promise<{ binDir: string; env: Record<string, string> }> {
  const binDir = await mkdtemp(join(tmpdir(), 'agentgo-mobile-agent-bin-'));
  paths.push(binDir);
  const npmDir = await mkdtemp(join(tmpdir(), 'agentgo-mobile-agent-npm-'));
  paths.push(npmDir);
  await writeFile(join(binDir, 'claude'), '#!/bin/sh\necho 1.2.3\n', { mode: 0o755 });
  const fakeNpm = join(npmDir, 'npm');
  await writeFile(fakeNpm, npmScript, { mode: 0o755 });
  return {
    binDir,
    env: {
      AGENTGO_AGENT_BIN_DIR: binDir,
      AGENTGO_AGENT_NPM: fakeNpm,
      PATH: `${binDir}:${npmDir}:/usr/bin:/bin`,
    },
  };
}

describe('[mobile-remote-access/relay-agent-fields] 移动 Agent 目录字段', () => {
  it(
    '返回安装、版本、登录、默认与关联会话字段',
    async () => {
      const { binDir, env } = await agentEnv('#!/bin/sh\necho 9.9.9\n');
      const testDaemon = await startTestDaemon({
        scenario: 'happy',
        env,
        loginProbe: authenticatedProbe,
      });
      daemons.push(testDaemon);
      await testDaemon.handle.manager.createSession('fake-agent');
      await testDaemon.client.setDefaultAgent({ agentId: 'claude' });

      const listed = (await testDaemon.handle.mobile.dispatch(
        CONN_ID,
        request('list_agents', {}),
      )) as { agents: MobileAgent[] };

      const fake = listed.agents.find((agent) => agent.id === 'fake-agent');
      expect(fake).toMatchObject({
        installed: true,
        latestVersion: '',
        executablePath: '',
        loginStatus: 'unknown',
        updateAvailable: false,
        isDefault: false,
        sessionCount: 1,
      });

      const claude = listed.agents.find((agent) => agent.id === 'claude');
      expect(claude).toMatchObject({
        installed: true,
        version: '1.2.3',
        latestVersion: '',
        executablePath: join(binDir, 'claude'),
        loginStatus: 'authenticated',
        updateAvailable: false,
        isDefault: true,
        sessionCount: 0,
      });

      for (const agent of listed.agents) {
        expect(typeof agent.installed).toBe('boolean');
        expect(typeof agent.updateAvailable).toBe('boolean');
        expect(typeof agent.isDefault).toBe('boolean');
        expect(typeof agent.sessionCount).toBe('number');
      }
    },
    20_000,
  );

  it(
    '缺少 Agent 服务时回退注册目录而不是失败',
    async () => {
      const testDaemon = await daemon();
      const service = new MobileRelayService({
        manager: testDaemon.handle.manager,
        db: testDaemon.handle.db,
        });
      try {
        const listed = (await service.dispatch(
          CONN_ID,
          request('list_agents', {}),
        )) as { agents: MobileAgent[] };
        const fake = listed.agents.find((agent) => agent.id === 'fake-agent');
        expect(fake).toMatchObject({
          installed: true,
          latestVersion: '',
          executablePath: '',
          loginStatus: 'unknown',
          updateAvailable: false,
          sessionCount: 0,
        });
      } finally {
        service.close();
      }
    },
    20_000,
  );
});

describe('[mobile-remote-access/relay-agent-detect] Agent 目录检测', () => {
  it(
    '检测刷新最新版本并标记可升级',
    async () => {
      const { env } = await agentEnv('#!/bin/sh\necho 9.9.9\n');
      const testDaemon = await startTestDaemon({ scenario: 'happy', env });
      daemons.push(testDaemon);

      const detected = (await testDaemon.handle.mobile.dispatch(
        CONN_ID,
        request('detect_agents', {}),
      )) as { agents: MobileAgent[] };
      const claude = detected.agents.find((agent) => agent.id === 'claude');
      expect(claude?.version).toBe('1.2.3');
      expect(claude?.latestVersion).toBe('9.9.9');
      expect(claude?.updateAvailable).toBe(true);
    },
    20_000,
  );

  it(
    '最新版本查询失败时保持空版本且不可升级',
    async () => {
      const { env } = await agentEnv('#!/bin/sh\nexit 1\n');
      const testDaemon = await startTestDaemon({ scenario: 'happy', env });
      daemons.push(testDaemon);

      const detected = (await testDaemon.handle.mobile.dispatch(
        CONN_ID,
        request('detect_agents', {}),
      )) as { agents: MobileAgent[] };
      const claude = detected.agents.find((agent) => agent.id === 'claude');
      expect(claude?.installed).toBe(true);
      expect(claude?.version).toBe('1.2.3');
      expect(claude?.latestVersion).toBe('');
      expect(claude?.updateAvailable).toBe(false);
    },
    20_000,
  );
});

function relayIntent(testDaemon: TestDaemon): {
  enabled: boolean;
} | null {
  return new SettingsRepository(testDaemon.handle.db).get('mobile.relay');
}

describe('[daemon/mobile-relay-register] 用云会话注册电脑', () => {
  it('用云会话注册电脑并以云 access 连接，不创建子会话或持久化中继令牌', async () => {
    const testDaemon = await daemon('happy');
    const requests: Array<{ deviceId: string; name: string }> = [];
    const server = {
      mobile: {
        registerComputer: async (request: {
          deviceId: string;
          name: string;
        }) => {
          requests.push(request);
          return { computerId: 7n };
        },
      },
    } as unknown as ServerClients;
    const urls: string[] = [];
    const service = new MobileRelayService({
      manager: testDaemon.handle.manager,
      db: testDaemon.handle.db,
      cloud: fakeCloud(server),
      webSocketFactory: (url) => {
        urls.push(url);
        return new FakeSocket() as unknown as WebSocket;
      },
    });

    await service.configure({ enabled: true });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.deviceId.length).toBeGreaterThan(10);
    expect(service.info().computerId).toBe('7');
    expect(requests[0]).not.toHaveProperty('publicKey');
    expect(requests[0]).not.toHaveProperty('pairingKey');
    expect(requests[0]?.name.length).toBeGreaterThan(0);
    expect(urls[0]).toContain('/relay?');
    expect(urls[0]).toContain('token=user-token');
    expect(urls[0]).toContain('role=computer');
    expect(service.info()).not.toHaveProperty('token');

    const intent = relayIntent(testDaemon);
    expect(intent).toEqual({ version: 1, enabled: true });
    expect(JSON.stringify(intent)).not.toContain('token');
    service.close();
  });
});

describe('[daemon/mobile-relay-reset-key] 重置配对密钥', () => {
  it('轮换密钥、撤销全部配对，旧密钥帧被丢弃', async () => {
    const testDaemon = await daemon('happy');
    const revoked: string[] = [];
    const server = {
      mobile: {
        registerComputer: async () => ({ computerId: 7n }),
        listPairedDevices: async () => ({
          devices: [{ deviceId: 'phone-1' }, { deviceId: 'phone-2' }],
        }),
        revokePairing: async (request: { deviceId: string }) => {
          revoked.push(request.deviceId);
          return {};
        },
      },
    } as unknown as ServerClients;
    let socket: FakeSocket | null = null;
    const service = new MobileRelayService({
      manager: testDaemon.handle.manager,
      db: testDaemon.handle.db,
      cloud: fakeCloud(server),
      webSocketFactory: () => {
        socket = new FakeSocket();
        return socket as unknown as WebSocket;
      },
    });
    await service.configure({ enabled: true });
    const activeSocket = socket as unknown as FakeSocket;
    const oldKey = service.info().pairingKey;
    activeSocket.message(
      sealedRequest(oldKey, request('ping', {}), service.info().computerId),
    );
    await waitFor(() =>
      decodeFrames(activeSocket, oldKey, service.info().computerId).length > 0 ? true : null,
    );

    const result = await service.resetPairingKey();
    expect(result.pairingKey).not.toBe(oldKey);
    expect(result.allRevoked).toBe(true);
    expect(result.revokedDevices).toBe(2);
    expect(revoked).toEqual(['phone-1', 'phone-2']);
    expect(service.info().pairingKey).toBe(result.pairingKey);

    activeSocket.sent = [];
    activeSocket.message(
      sealedRequest(oldKey, request('ping', {}), service.info().computerId),
    );
    expect(activeSocket.sent).toHaveLength(0);

    activeSocket.message(
      sealedRequest(result.pairingKey, request('ping', {}), service.info().computerId),
    );
    await waitFor(() =>
      decodeFrames(activeSocket, result.pairingKey, service.info().computerId).some(
        (frame) => frame.kind === 'response' && frame.ok,
      )
        ? true
        : null,
    );

    const restarted = new MobileRelayService({
      manager: testDaemon.handle.manager,
      db: testDaemon.handle.db,
    });
    expect(restarted.info().pairingKey).toBe(result.pairingKey);
    restarted.close();
    service.close();
  });

  it('撤销失败仍轮换并如实上报', async () => {
    const testDaemon = await daemon('happy');
    const server = {
      mobile: {
        registerComputer: async () => ({ computerId: 7n }),
        listPairedDevices: async () => ({ devices: [{ deviceId: 'phone-1' }] }),
        revokePairing: async () => {
          throw new Error('offline');
        },
      },
    } as unknown as ServerClients;
    const service = new MobileRelayService({
      manager: testDaemon.handle.manager,
      db: testDaemon.handle.db,
      cloud: fakeCloud(server),
      webSocketFactory: () => new FakeSocket() as unknown as WebSocket,
    });
    await service.configure({ enabled: true });
    const oldKey = service.info().pairingKey;
    const result = await service.resetPairingKey();
    expect(result.pairingKey).not.toBe(oldKey);
    expect(result.allRevoked).toBe(false);
    expect(result.revokedDevices).toBe(0);
    expect(result.revocationError.length).toBeGreaterThan(0);
    service.close();
  });
});

describe('[daemon/mobile-relay-logout-revoke] 登出前撤销手机配对', () => {
  it('撤销本机全部配对，网络失败不抛错', async () => {
    const testDaemon = await daemon('happy');
    const revoked: string[] = [];
    const server = {
      mobile: {
        registerComputer: async () => ({ computerId: 7n }),
        listPairedDevices: async (request: { computerId: bigint }) => ({
          devices: [
            { deviceId: 'phone-1', computerId: request.computerId },
            { deviceId: 'phone-2', computerId: request.computerId },
          ],
        }),
        revokePairing: async (request: { deviceId: string }) => {
          revoked.push(request.deviceId);
          return {};
        },
      },
    } as unknown as ServerClients;
    const service = new MobileRelayService({
      manager: testDaemon.handle.manager,
      db: testDaemon.handle.db,
      cloud: fakeCloud(server),
    });

    await service.revokePairedDevices();
    expect(revoked.sort()).toEqual(['phone-1', 'phone-2']);
    service.close();
  });

  it('撤销失败不抛出，登出流程可继续', async () => {
    const testDaemon = await daemon('happy');
    const server = {
      mobile: {
        registerComputer: async () => ({ computerId: 7n }),
        listPairedDevices: async () => {
          throw new Error('offline');
        },
      },
    } as unknown as ServerClients;
    const service = new MobileRelayService({
      manager: testDaemon.handle.manager,
      db: testDaemon.handle.db,
      cloud: fakeCloud(server),
    });

    await expect(service.revokePairedDevices()).resolves.toBeUndefined();
    service.close();
  });
});

describe('[daemon/mobile-relay-token-refresh] 重连使用云会话新 access', () => {
  it('socket 断开后重新注册电脑并使用刷新后的云 access 重连', async () => {
    const testDaemon = await daemon('happy');
    let access = 'user-token-1';
    const requests: unknown[] = [];
    const server = {
      mobile: {
        registerComputer: async (request: unknown) => {
          requests.push(request);
          return { computerId: 7n };
        },
      },
    } as unknown as ServerClients;
    const sockets: Array<{ url: string; socket: FakeSocket }> = [];
    const service = new MobileRelayService({
      manager: testDaemon.handle.manager,
      db: testDaemon.handle.db,
      cloud: fakeCloud(server, () => access),
      webSocketFactory: (url) => {
        const socket = new FakeSocket();
        sockets.push({ url, socket });
        return socket as unknown as WebSocket;
      },
    });

    await service.configure({ enabled: true });
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.url).toContain('token=user-token-1');

    access = 'user-token-2';
    sockets[0]?.socket.close();
    await waitFor(() => (sockets.length >= 2 ? true : null), 10_000);
    expect(sockets[1]?.url).toContain('token=user-token-2');
    expect(requests).toHaveLength(2);
    expect(relayIntent(testDaemon)).toEqual({ version: 1, enabled: true });
    service.close();
  });
});

describe('[daemon/mobile-relay-auth-lost] 会话失效降级', () => {
  it('云 access 不可用时保持启用意图、标记 authLost 并停止重试', async () => {
    const testDaemon = await daemon('happy');
    let access: string | null = 'user-token';
    const server = {
      mobile: {
        registerComputer: async () => ({ computerId: 7n }),
      },
    } as unknown as ServerClients;
    const sockets: FakeSocket[] = [];
    const service = new MobileRelayService({
      manager: testDaemon.handle.manager,
      db: testDaemon.handle.db,
      cloud: fakeCloud(server, () => access),
      webSocketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
    });

    await service.configure({ enabled: true });
    expect(sockets).toHaveLength(1);
    access = null;
    sockets[0]?.close();
    await waitFor(() => (service.info().authLost ? true : null), 10_000);
    expect(service.info().enabled).toBe(true);
    expect(service.info().lastError).toBe('login required');
    expect(sockets).toHaveLength(1);
    expect(relayIntent(testDaemon)).toEqual({ version: 1, enabled: true });
    service.close();
  });
});

describe('[usage-statistics/retention-mobile-relay] 移动中继存储设置', () => {
  it('读取与分别更新当前电脑 Daemon 的两项保留设置', async () => {
    const testDaemon = await daemon('happy');
    const initial = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('get_storage_settings', {}),
    )) as {
      settings: { usageRetentionMonths: number; sessionRetentionMonths: number };
    };
    expect(initial.settings).toEqual({
      usageRetentionMonths: 0,
      sessionRetentionMonths: 0,
    });

    const usageUpdated = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('update_storage_settings', { usageRetentionMonths: 6 }),
    )) as {
      settings: { usageRetentionMonths: number; sessionRetentionMonths: number };
    };
    expect(usageUpdated.settings).toEqual({
      usageRetentionMonths: 6,
      sessionRetentionMonths: 0,
    });

    const sessionUpdated = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('update_storage_settings', { sessionRetentionMonths: 12 }),
    )) as {
      settings: { usageRetentionMonths: number; sessionRetentionMonths: number };
    };
    expect(sessionUpdated.settings).toEqual({
      usageRetentionMonths: 6,
      sessionRetentionMonths: 12,
    });
    expect((await testDaemon.client.getStorageSettings({})).settings).toMatchObject({
      usageRetentionMonths: 6,
      sessionRetentionMonths: 12,
    });

    await expect(
      testDaemon.handle.mobile.dispatch(
        CONN_ID,
        request('update_storage_settings', { usageRetentionMonths: 2 }),
      ),
    ).rejects.toMatchObject({ message: expect.stringContaining('invalid usage retention months') });
    await expect(
      testDaemon.handle.mobile.dispatch(
        CONN_ID,
        request('update_storage_settings', { sessionRetentionMonths: -1 }),
      ),
    ).rejects.toMatchObject({ message: expect.stringContaining('sessionRetentionMonths') });
    await expect(
      testDaemon.handle.mobile.dispatch(
        CONN_ID,
        request('update_storage_settings', {}),
      ),
    ).rejects.toMatchObject({
      message: expect.stringContaining('at least one retention setting'),
    });
    expect((await testDaemon.client.getStorageSettings({})).settings).toMatchObject({
      usageRetentionMonths: 6,
      sessionRetentionMonths: 12,
    });
  });
});

describe('[mobile-remote-access/resubscribe-after-daemon-reconnect] 上线广播', () => {
  it('连接成功后单次广播重订阅与列表变更', async () => {
    const testDaemon = await daemon();
    let socket: FakeSocket | null = null;
    const service = new MobileRelayService({
      manager: testDaemon.handle.manager,
      db: testDaemon.handle.db,
      cloud: fakeCloud(),
      webSocketFactory: () => {
        socket = new FakeSocket();
        return socket as unknown as WebSocket;
      },
    });
    await service.configure({ enabled: true });
    const activeSocket: FakeSocket = socket as unknown as FakeSocket;
    activeSocket.sent = [];
    activeSocket.open();
    await waitFor(() => {
      const frames = decodeFrames(
        activeSocket,
        service.info().pairingKey,
        service.info().computerId,
      );
      return frames.some((frame) => frame.kind === 'resubscribe_required') &&
        frames.some((frame) => frame.kind === 'sessions_changed')
        ? true
        : null;
    });
    const frames = decodeFrames(
      activeSocket,
      service.info().pairingKey,
      service.info().computerId,
    );
    expect(frames.filter((frame) => frame.kind === 'resubscribe_required')).toHaveLength(1);
    expect(frames.filter((frame) => frame.kind === 'sessions_changed')).toHaveLength(1);
    service.close();
  });
});

describe('[daemon/session-lease-expiry] session 订阅租约', () => {
  it('停止续期超过 TTL 后不再发送变更通知', async () => {
    const testDaemon = await daemon('slow');
    let clock = 1_000;
    let socket: FakeSocket | null = null;
    const service = new MobileRelayService({
      manager: testDaemon.handle.manager,
      db: testDaemon.handle.db,
      cloud: fakeCloud(),
      now: () => clock,
      subscriptionTtl: 50,
      webSocketFactory: () => {
        socket = new FakeSocket();
        return socket as unknown as WebSocket;
      },
    });
    await service.configure({ enabled: true });
    const activeSocket: FakeSocket = socket as unknown as FakeSocket;
    const session = await testDaemon.handle.manager.createSession('fake-agent');
    await service.dispatch(
      CONN_ID,
      request('sync_subscriptions', { sessionIds: [session.id] }),
    );
    await waitForNotice(activeSocket, service, session.id);
    activeSocket.sent = [];
    clock += 100;
    await service.dispatch(
      CONN_ID,
      request('start_turn', {
        sessionId: session.id,
        clientTurnId: 'lease-expired-1',
        input: 'slow',
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    const notices = decodeFrames(
      activeSocket,
      service.info().pairingKey,
      service.info().computerId,
    ).filter(
      (frame) =>
        frame.kind === 'session_events_changed' && frame.sessionId === session.id,
    );
    expect(notices).toHaveLength(0);
    service.close();
  });

  it('sync_subscriptions 移除会话后立即停止通知', async () => {
    const testDaemon = await daemon('slow');
    let socket: FakeSocket | null = null;
    const service = new MobileRelayService({
      manager: testDaemon.handle.manager,
      db: testDaemon.handle.db,
      cloud: fakeCloud(),
      webSocketFactory: () => {
        socket = new FakeSocket();
        return socket as unknown as WebSocket;
      },
    });
    await service.configure({ enabled: true });
    const activeSocket: FakeSocket = socket as unknown as FakeSocket;
    const session = await testDaemon.handle.manager.createSession('fake-agent');
    await service.dispatch(
      CONN_ID,
      request('sync_subscriptions', { sessionIds: [session.id] }),
    );
    await waitForNotice(activeSocket, service, session.id);
    await service.dispatch(CONN_ID, request('sync_subscriptions', { sessionIds: [] }));
    activeSocket.sent = [];
    await service.dispatch(
      CONN_ID,
      request('start_turn', {
        sessionId: session.id,
        clientTurnId: 'lease-removed-1',
        input: 'slow',
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    const notices = decodeFrames(
      activeSocket,
      service.info().pairingKey,
      service.info().computerId,
    ).filter(
      (frame) =>
        frame.kind === 'session_events_changed' && frame.sessionId === session.id,
    );
    expect(notices).toHaveLength(0);
    service.close();
  });
});

describe('[daemon/catalog-delete-tombstone] 会话目录增量同步', () => {
  it('返回会话快照、删除墓碑与稳定 epoch', async () => {
    const testDaemon = await daemon();
    const manager = testDaemon.handle.manager;
    const session = await manager.createSession('fake-agent');
    const first = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_session_changes', {}),
    )) as {
      changes: Array<
        | { kind: 'session'; changedAt: number; session: { id: string } }
        | { kind: 'deletion'; changedAt: number; sessionId: string }
      >;
      hasMore: boolean;
      nextUpdatedAt?: number;
      nextSessionId?: string;
      storeEpoch: string;
    };
    expect(first.storeEpoch).toBe(manager.storeEpoch());
    expect(
      first.changes.some(
        (change) => change.kind === 'session' && change.session.id === session.id,
      ),
    ).toBe(true);

    await manager.deleteSession(session.id);
    const second = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_session_changes', {
        afterUpdatedAt: first.nextUpdatedAt ?? 0,
        afterSessionId: first.nextSessionId ?? '',
      }),
    )) as {
      changes: Array<
        | { kind: 'session'; changedAt: number; session: { id: string } }
        | { kind: 'deletion'; changedAt: number; sessionId: string }
      >;
      storeEpoch: string;
    };
    expect(second.storeEpoch).toBe(first.storeEpoch);
    expect(
      second.changes.some(
        (change) => change.kind === 'deletion' && change.sessionId === session.id,
      ),
    ).toBe(true);
  });

  it('目录变更广播一次', async () => {
    const testDaemon = await daemon();
    let socket: FakeSocket | null = null;
    const service = new MobileRelayService({
      manager: testDaemon.handle.manager,
      db: testDaemon.handle.db,
      cloud: fakeCloud(),
      webSocketFactory: () => {
        socket = new FakeSocket();
        return socket as unknown as WebSocket;
      },
    });
    await service.configure({ enabled: true });
    const activeSocket: FakeSocket = socket as unknown as FakeSocket;
    activeSocket.open();
    await new Promise((resolve) => setTimeout(resolve, 200));
    activeSocket.sent = [];
    await testDaemon.handle.manager.createSession('fake-agent');
    await new Promise((resolve) => setTimeout(resolve, 200));
    const broadcasts = decodeFrames(
      activeSocket,
      service.info().pairingKey,
      service.info().computerId,
    ).filter((frame) => frame.kind === 'sessions_changed');
    expect(broadcasts).toHaveLength(1);
    service.close();
  });
});

describe('[mobile-remote-access/session-rename-relay] 手机修改会话名称', () => {
  it('返回更新后的会话快照并同步到目录', async () => {
    const testDaemon = await daemon();
    const session = await testDaemon.handle.manager.createSession('fake-agent');

    const renamed = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('set_session_title', {
        sessionId: session.id,
        title: '  Phone   Name  ',
      }),
    )) as { session: { title: string; lastUserMessageAt: number } };
    expect(renamed.session.title).toBe('Phone Name');
    expect(renamed.session.lastUserMessageAt).toBe(session.lastUserMessageAt);

    const loaded = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('get_session', { sessionId: session.id }),
    )) as { session: { title: string; lastUserMessageAt: number } };
    expect(loaded.session.title).toBe('Phone Name');
    expect(loaded.session.lastUserMessageAt).toBe(session.lastUserMessageAt);

    const changes = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_session_changes', {}),
    )) as {
      changes: Array<{
        kind: string;
        session?: { id: string; title: string; lastUserMessageAt: number };
      }>;
    };
    const change = changes.changes.find(
      (item) => item.kind === 'session' && item.session?.id === session.id,
    );
    expect(change?.session?.title).toBe('Phone Name');
    expect(change?.session?.lastUserMessageAt).toBe(session.lastUserMessageAt);
  });

  it('[mobile-remote-access/session-rename-relay-reject] 空名称与未知会话被拒绝且会话不变', async () => {
    const testDaemon = await daemon();
    const session = await testDaemon.handle.manager.createSession('fake-agent');

    for (const [sessionId, title, code] of [
      [session.id, '', 'invalid_argument'],
      [session.id, '   ', 'invalid_argument'],
      ['missing', 'Name', 'not_found'],
    ] as const) {
      let error: unknown;
      try {
        await testDaemon.handle.mobile.dispatch(
          CONN_ID,
          request('set_session_title', { sessionId, title }),
        );
      } catch (caught) {
        error = caught;
      }
      expect((error as { code?: string } | undefined)?.code).toBe(code);
    }

    const loaded = await testDaemon.handle.manager.getSession(session.id);
    expect(loaded.title).toBe('');
  });
});

describe('[mobile-remote-access/session-delete-relay] 手机删除会话', () => {
  it('删除完成会话并从目录移除', async () => {
    const testDaemon = await daemon();
    const session = await testDaemon.handle.manager.createSession('fake-agent');

    const result = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('delete_session', { sessionId: session.id }),
    )) as { sessionId: string; warnings: string[] };
    expect(result.sessionId).toBe(session.id);
    expect(Array.isArray(result.warnings)).toBe(true);

    const listed = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_sessions', {}),
    )) as { sessions: Array<{ id: string }> };
    expect(listed.sessions.some((item) => item.id === session.id)).toBe(false);

    let error: unknown;
    try {
      await testDaemon.handle.mobile.dispatch(
        CONN_ID,
        request('get_session', { sessionId: session.id }),
      );
    } catch (caught) {
      error = caught;
    }
    expect((error as { code?: string } | undefined)?.code).toBe('not_found');

    const changes = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_session_changes', {}),
    )) as { changes: Array<{ kind: string; sessionId?: string }> };
    expect(
      changes.changes.some(
        (change) => change.kind === 'deletion' && change.sessionId === session.id,
      ),
    ).toBe(true);
  });

  it('[mobile-remote-access/session-delete-relay-busy] 运行中拒绝删除', async () => {
    const testDaemon = await daemon('very-slow');
    const session = await testDaemon.handle.manager.createSession('fake-agent');
    await testDaemon.handle.manager.startTurn(session.id, 'delete-busy', 'hello');

    let error: unknown;
    try {
      await testDaemon.handle.mobile.dispatch(
        CONN_ID,
        request('delete_session', { sessionId: session.id }),
      );
    } catch (caught) {
      error = caught;
    }
    expect((error as { code?: string } | undefined)?.code).toBe('failed_precondition');

    const loaded = await testDaemon.handle.manager.getSession(session.id);
    expect(loaded.status).toBe('running');
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  });
});

async function mobileProjectSession(dirty = true): Promise<{
  testDaemon: TestDaemon;
  projectId: string;
  session: MobileSession;
}> {
  const repo = await gitRepo();
  const testDaemon = await gitDaemon();
  const added = await testDaemon.client.addProject({ path: repo });
  const projectId = added.project?.id;
  if (projectId === undefined) throw new Error('missing project');
  const created = (await testDaemon.handle.mobile.dispatch(
    CONN_ID,
    request('create_project_session', {
      projectId,
      baseBranch: 'main',
      newBranch: 'feature/mobile',
      worktreeName: 'mobile-tree',
      agentId: 'fake-agent',
    }),
  )) as { session: MobileSession };
  const workspace = created.session.projectPath;
  if (workspace === undefined) throw new Error('missing workspace');
  if (dirty) await writeFile(join(workspace, 'dirty.txt'), 'x\n');
  return { testDaemon, projectId, session: created.session };
}

describe('[session-git-status/mobile-list] 移动列表与详情携带 Git 状态', () => {
  it('list_sessions、get_session 与 list_project_sessions 携带 uncommitted', async () => {
    const { testDaemon, projectId, session } = await mobileProjectSession();

    const listed = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_sessions', {}),
    )) as { sessions: MobileSession[] };
    const listedSession = listed.sessions.find((item) => item.id === session.id);
    expect(listedSession?.gitStatus?.state).toBe('uncommitted');
    expect(listedSession?.gitStatus?.branch).toBe('feature/mobile');
    expect(listedSession?.gitBranch).toBe('feature/mobile');
    expect(session.gitBranch).toBe('feature/mobile');
    expect(session.gitStatus).toBeUndefined();

    const loaded = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('get_session', { sessionId: session.id }),
    )) as { session: MobileSession };
    expect(loaded.session.gitStatus?.state).toBe('uncommitted');
    expect(loaded.session.gitBranch).toBe('feature/mobile');

    const projectSessions = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_project_sessions', { projectId }),
    )) as { sessions: MobileSession[] };
    expect(projectSessions.sessions[0]?.gitStatus?.state).toBe('uncommitted');
    expect(projectSessions.sessions[0]?.gitBranch).toBe('feature/mobile');
  });
});

describe('[session-git-status/mobile-catalog] 移动增量快照携带 Git 状态', () => {
  it('list_session_changes 的会话快照携带 uncommitted', async () => {
    const { testDaemon, session } = await mobileProjectSession();
    const changes = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_session_changes', {}),
    )) as {
      changes: Array<
        | { kind: 'session'; changedAt: number; session: MobileSession }
        | { kind: 'deletion'; changedAt: number; sessionId: string; deletedAt: number }
      >;
    };
    const change = changes.changes.find(
      (item) => item.kind === 'session' && item.session.id === session.id,
    );
    expect(change?.kind === 'session' ? change.session.gitStatus?.state : undefined).toBe(
      'uncommitted',
    );
    expect(change?.kind === 'session' ? change.session.gitBranch : undefined).toBe(
      'feature/mobile',
    );
  });
});

describe('[session-git-status/workspace-branch] 干净移动会话携带当前分支', () => {
  it('创建响应、列表与详情携带 gitBranch 且无 gitStatus', async () => {
    const { testDaemon, session } = await mobileProjectSession(false);
    expect(session.gitBranch).toBe('feature/mobile');
    expect(session.gitStatus).toBeUndefined();

    const listed = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_sessions', {}),
    )) as { sessions: MobileSession[] };
    const listedSession = listed.sessions.find((item) => item.id === session.id);
    expect(listedSession?.gitBranch).toBe('feature/mobile');
    expect(listedSession?.gitStatus).toBeUndefined();

    const loaded = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('get_session', { sessionId: session.id }),
    )) as { session: MobileSession };
    expect(loaded.session.gitBranch).toBe('feature/mobile');
    expect(loaded.session.gitStatus).toBeUndefined();
  });
});

describe('[session-git-status/workspace-branch-omitted] 非项目移动会话省略分支', () => {
  it('普通会话不携带 gitBranch', async () => {
    const testDaemon = await daemon();
    const plain = await testDaemon.handle.manager.createSession('fake-agent');
    const listed = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_sessions', {}),
    )) as { sessions: MobileSession[] };
    expect(listed.sessions.find((item) => item.id === plain.id)?.gitBranch).toBeUndefined();
  });
});

describe('[mobile-remote-access/session-git-status-list] 中继状态摘要', () => {
  it('列表、详情与项目会话只携带状态摘要，非项目会话省略', async () => {
    const { testDaemon, projectId, session } = await mobileProjectSession();
    const listed = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_sessions', {}),
    )) as { sessions: MobileSession[] };
    const listedSession = listed.sessions.find((item) => item.id === session.id);
    expect(listedSession?.gitBranch).toBe('feature/mobile');
    expect(listedSession?.gitStatus).toEqual({
      state: 'uncommitted',
      branch: 'feature/mobile',
      changeCount: 1,
      commitCount: 0,
    });

    const loaded = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('get_session', { sessionId: session.id }),
    )) as { session: MobileSession };
    expect(loaded.session.gitStatus?.state).toBe('uncommitted');

    const projectSessions = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_project_sessions', { projectId }),
    )) as { sessions: MobileSession[] };
    expect(projectSessions.sessions[0]?.gitStatus?.state).toBe('uncommitted');

    const plain = await testDaemon.handle.manager.createSession('fake-agent');
    const all = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_sessions', {}),
    )) as { sessions: MobileSession[] };
    expect(all.sessions.find((item) => item.id === plain.id)?.gitStatus).toBeUndefined();
    expect(all.sessions.find((item) => item.id === plain.id)?.gitBranch).toBeUndefined();
  });
});

describe('[mobile-remote-access/session-git-status-catalog] 中继增量状态', () => {
  it('list_session_changes 的会话快照携带状态摘要', async () => {
    const { testDaemon, session } = await mobileProjectSession();
    const changes = (await testDaemon.handle.mobile.dispatch(
      CONN_ID,
      request('list_session_changes', {}),
    )) as {
      changes: Array<{ kind: string; session?: MobileSession; sessionId?: string }>;
      hasMore: boolean;
      storeEpoch: string;
    };
    const change = changes.changes.find(
      (item) => item.kind === 'session' && item.session?.id === session.id,
    );
    expect(change?.session?.gitStatus?.state).toBe('uncommitted');
    expect(change?.session?.gitBranch).toBe('feature/mobile');
    expect(typeof changes.hasMore).toBe('boolean');
    expect(changes.storeEpoch.length).toBeGreaterThan(0);
  });
});

describe('[mobile-remote-access/relay-compressed-payload] Daemon 压缩收发', () => {
  it('解压手机请求并压缩大响应，同时保持内容一致', async () => {
    const testDaemon = await daemon();
    let socket: FakeSocket | null = null;
    const service = new MobileRelayService({
      manager: testDaemon.handle.manager,
      db: testDaemon.handle.db,
      cloud: fakeCloud(),
      webSocketFactory: () => {
        socket = new FakeSocket();
        return socket as unknown as WebSocket;
      },
    });
    await service.configure({ enabled: true });
    const info = service.info();
    const active = socket as unknown as FakeSocket;
    const received: MobileRequest[] = [];
    const original = service.dispatch.bind(service);
    service.dispatch = async (connId, frame) => {
      received.push(frame);
      if (frame.method === 'read_workspace_file') {
        return {
          path: 'notes.txt',
          content: 'repeated transcript line\n'.repeat(1_000),
          size: 25_000,
          binary: false,
          truncated: false,
          error: '',
          sha256: '',
          transfer: false,
        };
      }
      return original(connId, frame);
    };

    const chunk = Buffer.from('attachment-'.repeat(500)).toString('base64');
    const largeRequest = encodeMobileRequest(
      request('stage_attachment_chunk', {
        sessionId: 's1',
        uploadId: 'u1',
        offset: 0,
        data: chunk,
      }),
    );
    const compressed = await daemonRelayCodec.compress(largeRequest);
    const compressedSealed = sealRelayPayload(
      info.pairingKey,
      compressed,
      info.computerId,
      'zstd',
    );
    active.message(
      exactBuffer(
        encodeFrame(
          { kind: 'request', sourceConnId: CONN_ID },
          compressedSealed,
          'zstd',
        ),
      ),
    );
    await waitFor(() => received.find((frame) => frame.method === 'stage_attachment_chunk'));
    expect(received[0]?.params.data).toBe(chunk);

    active.message(
      sealedRequest(info.pairingKey, request('read_workspace_file', { path: 'notes.txt' }), info.computerId),
    );
    const raw = await waitFor(() => {
      const frame = active.sent.map((entry) => decodeFrame(new Uint8Array(entry))).find(
        (candidate) =>
          candidate.route.kind === 'response' && candidate.encoding === 'zstd',
      );
      return frame === undefined ? null : frame;
    });
    expect(raw.encoding).toBe('zstd');
    const opened = openRelayPayload(
      info.pairingKey,
      raw.sealed,
      info.computerId,
      raw.encoding,
    );
    const body = await decodeRelayPayload(raw.encoding, opened, daemonRelayCodec);
    const response = decodeMobileResponse(body);
    expect(response.ok).toBe(true);
    expect((response.result as { content: string }).content).toBe(
      'repeated transcript line\n'.repeat(1_000),
    );
    service.close();
  });
});
