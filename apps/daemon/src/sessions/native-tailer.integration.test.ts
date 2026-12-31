import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildCompactedTranscript,
  buildDurableTranscript,
  steeredUserLineUuid,
} from '@agentgo/core/transcript';
import {
  closeDatabase,
  EventRepository,
  NativeTranscriptCursorRepository,
  openDatabaseAt,
  SessionRepository,
} from '../store/index.js';
import type { DaemonDatabase } from '../store/index.js';
import { NativeTranscriptTailer } from './native-tailer.js';
import { acceptedUserLineUuid, renderAcceptedUserContent } from './accepted-user-line.js';

const dirs: string[] = [];
const dbs: DaemonDatabase[] = [];

afterEach(async () => {
  for (const db of dbs.splice(0)) closeDatabase(db);
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-native-tailer-'));
  dirs.push(dir);
  const db = openDatabaseAt(join(dir, 'state.db'));
  dbs.push(db);
  new SessionRepository(db).create({
    agentId: 'claude',
    status: 'completed',
    title: '',
    activeTurnId: null,
    createdAt: 1,
    updatedAt: 1,
    lastUserMessageAt: 1,
    endedAt: null,
  });
  return { dir, db };
}

const IMAGE_BASE64 = Buffer.from('image-bytes-sentinel').toString('base64');
const DOCUMENT_BASE64 = Buffer.from('document-bytes-sentinel').toString('base64');

function mediaLines(): string {
  return (
    [
      JSON.stringify({
        type: 'user',
        uuid: 'u-media',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'look at this' },
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: IMAGE_BASE64 },
            },
          ],
        },
      }),
      JSON.stringify({
        type: 'assistant',
        uuid: 'a-media',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'done' },
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: IMAGE_BASE64 },
            },
          ],
        },
      }),
      JSON.stringify({
        type: 'user',
        uuid: 'u-tool',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tool-1',
              content: [
                { type: 'text', text: 'tool output' },
                {
                  type: 'document',
                  source: {
                    type: 'base64',
                    media_type: 'application/pdf',
                    data: DOCUMENT_BASE64,
                  },
                },
              ],
            },
          ],
        },
      }),
    ].join('\n') + '\n'
  );
}

async function drainMediaFile(dir: string, db: DaemonDatabase): Promise<unknown[]> {
  const file = join(dir, 'native-media.jsonl');
  await writeFile(file, mediaLines());
  const { EventRepository, NativeTranscriptCursorRepository } = await import('../store/index.js');
  const events = new EventRepository(db);
  const tailer = new NativeTranscriptTailer({
    events,
    cursors: new NativeTranscriptCursorRepository(db),
    now: () => 10,
    publishDurable: () => undefined,
  });
  const session = new SessionRepository(db).get('1');
  if (session === null) throw new Error('missing session');
  tailer.drain({
    session,
    files: [{ path: file, nativeSessionId: 'native-media', provider: 'anthropic' }],
    route: 'native',
    turnId: '1',
  });
  return events.readAfter('1', 0).map((event) => event.payload);
}

describe('[events/line-row-redacts-media] 原生媒体脱敏', () => {
  it('图片与文档 base64 被替换且保留 mime', async () => {
    const { dir, db } = await setup();
    const payloads = await drainMediaFile(dir, db);
    const json = JSON.stringify(payloads);
    expect(json).not.toContain(IMAGE_BASE64);
    expect(json).not.toContain(DOCUMENT_BASE64);
    expect(json).toContain('[image omitted]');
    expect(json).toContain('[document omitted]');

    const user = payloads[0] as {
      message: { content: Array<Record<string, unknown>> };
    };
    const image = user.message.content[1] as {
      source: { media_type: string; data: string; agentgoRedacted: boolean };
    };
    expect(image.source.media_type).toBe('image/png');
    expect(image.source.data).toBe('[image omitted]');
    expect(image.source.agentgoRedacted).toBe(true);
  });

  it('[events/line-row-keeps-text] 文本与工具结果保持原样', async () => {
    const { dir, db } = await setup();
    const payloads = await drainMediaFile(dir, db);
    const json = JSON.stringify(payloads);
    expect(json).toContain('look at this');
    expect(json).toContain('done');
    expect(json).toContain('tool output');
    expect(json).toContain('tool-1');
  });
});

describe('[claude-adapter/native-tail] 原生 JSONL 尾随', () => {
  it('skips seed lines, tails increments and dedupes by uuid', async () => {
    const { dir, db } = await setup();
    const file = join(dir, 'native-1.jsonl');
    await writeFile(
      file,
      [
        JSON.stringify({ type: 'user', uuid: 'seed-1', agentgoSeed: true, agentgoTransferId: '1' }),
        JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'hello' } }),
        JSON.stringify({ type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [] } }),
      ].join('\n') + '\n',
    );
    const { EventRepository, NativeTranscriptCursorRepository } = await import('../store/index.js');
    const events = new EventRepository(db);
    const cursors = new NativeTranscriptCursorRepository(db);
    const published: number[] = [];
    const tailer = new NativeTranscriptTailer({
      events,
      cursors,
      now: () => 10,
      publishDurable: (event) => published.push(event.seq),
    });
    const session = new SessionRepository(db).get('1');
    if (session === null) throw new Error('missing session');
    const files = [{ path: file, nativeSessionId: 'native-1', provider: 'anthropic' }];
    expect(tailer.drain({ session, files, route: 'native', turnId: '1' })).toBe(2);
    expect(published).toHaveLength(2);
    expect(events.readAfter('1', 0).map((event) => event.payload)).toEqual([
      { type: 'user', uuid: 'u1', message: { role: 'user', content: 'hello' } },
      { type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [] } },
    ]);

    await appendFile(
      file,
      `${JSON.stringify({ type: 'assistant', uuid: 'a2', message: { role: 'assistant', content: [] } })}\n`,
    );
    expect(tailer.drain({ session, files, route: 'native', turnId: '1' })).toBe(1);
    expect(tailer.drain({ session, files, route: 'native', turnId: '1' })).toBe(0);
    expect(events.readAfter('1', 0)).toHaveLength(3);
  });

  it('[events/synthetic-no-response-hidden] skips synthetic no-response rows', async () => {
    const { dir, db } = await setup();
    const file = join(dir, 'native-synthetic.jsonl');
    await writeFile(
      file,
      [
        JSON.stringify({
          type: 'assistant',
          uuid: 'a-keep',
          message: { role: 'assistant', content: [{ type: 'text', text: 'real reply' }] },
        }),
        JSON.stringify({
          type: 'assistant',
          uuid: 'a-synthetic',
          message: {
            model: '<synthetic>',
            role: 'assistant',
            content: [{ type: 'text', text: 'No response requested.' }],
          },
        }),
        JSON.stringify({
          type: 'assistant',
          uuid: 'a-error',
          isApiErrorMessage: true,
          message: {
            model: '<synthetic>',
            role: 'assistant',
            content: [{ type: 'text', text: 'rate limited' }],
          },
        }),
      ].join('\n') + '\n',
    );
    const events = new EventRepository(db);
    const tailer = new NativeTranscriptTailer({
      events,
      cursors: new NativeTranscriptCursorRepository(db),
      now: () => 10,
      publishDurable: () => undefined,
    });
    const session = new SessionRepository(db).get('1');
    if (session === null) throw new Error('missing session');
    const files = [{ path: file, nativeSessionId: 'native-synthetic', provider: 'anthropic' }];
    expect(tailer.drain({ session, files, route: 'native', turnId: '1' })).toBe(2);

    const payloads = events
      .readAfter('1', 0)
      .map((event) => JSON.stringify(event.payload));
    expect(payloads.some((payload) => payload.includes('No response requested.'))).toBe(false);
    expect(payloads.some((payload) => payload.includes('real reply'))).toBe(true);
    expect(payloads.some((payload) => payload.includes('rate limited'))).toBe(true);
  });
});

function appendAccepted(
  db: DaemonDatabase,
  turnId: string,
  content: string,
): EventRepository {
  const events = new EventRepository(db);
  events.appendLines([
    {
      sessionId: '1',
      turnId,
      nativeSessionId: '',
      provider: 'anthropic',
      entry: {
        type: 'user',
        uuid: acceptedUserLineUuid(turnId),
        message: { role: 'user', content },
      },
      createdAt: 1,
    },
  ]);
  return events;
}

function tailerFor(db: DaemonDatabase): NativeTranscriptTailer {
  return new NativeTranscriptTailer({
    events: new EventRepository(db),
    cursors: new NativeTranscriptCursorRepository(db),
    now: () => 10,
    publishDurable: () => undefined,
  });
}

describe('[claude-adapter/native-prompt-deduped] accepted 行去重', () => {
  it('丢弃重复的人类 prompt，保留 assistant 与 tool_result', async () => {
    const { dir, db } = await setup();
    const file = join(dir, 'native-dedupe.jsonl');
    await writeFile(
      file,
      [
        JSON.stringify({
          type: 'user',
          uuid: 'u-prompt',
          message: { role: 'user', content: 'hello' },
        }),
        JSON.stringify({
          type: 'assistant',
          uuid: 'a-1',
          message: { role: 'assistant', content: [{ type: 'text', text: 'reply' }] },
        }),
        JSON.stringify({
          type: 'user',
          uuid: 'u-tool',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: '1', content: 'ok' }],
          },
        }),
      ].join('\n') + '\n',
    );
    const events = appendAccepted(db, '1', 'hello');
    const session = new SessionRepository(db).get('1');
    if (session === null) throw new Error('missing session');
    const appended = tailerFor(db).drain({
      session,
      files: [{ path: file, nativeSessionId: 'native-dedupe', provider: 'anthropic' }],
      route: 'native',
      turnId: '1',
    });

    expect(appended).toBe(2);
    const rows = events.readAfter('1', 0);
    const userRows = rows.filter(
      (event) => event.rowKind === 'line' && event.type === 'user',
    );
    expect(userRows).toHaveLength(2);
    expect(userRows.map((event) => event.uuid).sort()).toEqual(
      [acceptedUserLineUuid('1'), 'u-tool'].sort(),
    );
    expect(rows.some((event) => event.type === 'assistant')).toBe(true);
    expect(rows.some((event) => event.uuid === 'u-prompt')).toBe(false);
    expect(
      buildDurableTranscript(rows).filter((item) => item.type === 'user'),
    ).toHaveLength(1);
  });

  it('[events/steered-user-row-native-dedupe] steering prompt 的原生副本不重复', async () => {
    const { dir, db } = await setup();
    const file = join(dir, 'native-steer-dedupe.jsonl');
    await writeFile(
      file,
      [
        JSON.stringify({
          type: 'user',
          uuid: 'u-initial-prompt',
          message: { role: 'user', content: 'hello' },
        }),
        JSON.stringify({
          type: 'user',
          uuid: 'u-steer-prompt',
          message: { role: 'user', content: 'keep going' },
        }),
        JSON.stringify({
          type: 'assistant',
          uuid: 'a-steer-reply',
          message: { role: 'assistant', content: [{ type: 'text', text: 'continued' }] },
        }),
      ].join('\n') + '\n',
    );
    const events = appendAccepted(db, '1', 'hello');
    events.appendLines([
      {
        sessionId: '1',
        turnId: '1',
        nativeSessionId: '',
        provider: 'anthropic',
        entry: {
          type: 'user',
          uuid: steeredUserLineUuid('msg-1'),
          agentgoSynthetic: true,
          agentgoClientMessageId: 'msg-1',
          message: { role: 'user', content: 'keep going' },
        },
        createdAt: 2,
      },
    ]);
    const session = new SessionRepository(db).get('1');
    if (session === null) throw new Error('missing session');
    const appended = tailerFor(db).drain({
      session,
      files: [{ path: file, nativeSessionId: 'native-steer', provider: 'anthropic' }],
      route: 'native',
      turnId: '1',
    });

    expect(appended).toBe(1);
    const rows = events.readAfter('1', 0);
    const userRows = rows.filter(
      (event) => event.rowKind === 'line' && event.type === 'user',
    );
    expect(userRows.map((event) => event.uuid).sort()).toEqual(
      [acceptedUserLineUuid('1'), steeredUserLineUuid('msg-1')].sort(),
    );
    expect(rows.some((event) => event.uuid === 'u-steer-prompt')).toBe(false);
    expect(
      buildDurableTranscript(rows)
        .filter((item) => item.type === 'user')
        .map((item) => item.text),
    ).toEqual(['hello', 'keep going']);
  });

  it('[session-chat/restart-continuation] 续跑 turn 的合成 prompt 不落 durable 用户行', async () => {
    const synthetic = 'Continue the current task with the new settings.';
    const { dir, db } = await setup();
    const file = join(dir, 'native-continuation.jsonl');
    await writeFile(
      file,
      [
        JSON.stringify({
          type: 'user',
          uuid: 'u-synthetic-prompt',
          message: { role: 'user', content: synthetic },
        }),
        JSON.stringify({
          type: 'assistant',
          uuid: 'a-continuation',
          message: { role: 'assistant', content: [{ type: 'text', text: 'continued' }] },
        }),
        JSON.stringify({
          type: 'user',
          uuid: 'u-continuation-tool',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: '1', content: 'ok' }],
          },
        }),
      ].join('\n') + '\n',
    );
    const events = new EventRepository(db);
    const session = new SessionRepository(db).get('1');
    if (session === null) throw new Error('missing session');
    const appended = tailerFor(db).drain({
      session,
      files: [
        { path: file, nativeSessionId: 'native-continuation', provider: 'anthropic' },
      ],
      route: 'native',
      turnId: '2',
      continuation: true,
    });

    expect(appended).toBe(2);
    const rows = events.readAfter('1', 0);
    expect(rows.some((event) => event.uuid === 'u-synthetic-prompt')).toBe(false);
    expect(rows.some((event) => event.uuid === 'a-continuation')).toBe(true);
    expect(rows.some((event) => event.uuid === 'u-continuation-tool')).toBe(true);
    expect(
      buildDurableTranscript(rows).filter((item) => item.type === 'user'),
    ).toHaveLength(0);
  });

  it('命令 caveat/envelope 被丢弃，system stdout 保留并投影为 LocalCommand', async () => {
    const { dir, db } = await setup();
    const file = join(dir, 'native-command.jsonl');
    await writeFile(
      file,
      [
        JSON.stringify({
          type: 'user',
          uuid: 'u-caveat',
          message: {
            role: 'user',
            content:
              '<local-command-caveat>The command below was run directly in Claude Code.</local-command-caveat>',
          },
        }),
        JSON.stringify({
          type: 'user',
          uuid: 'u-command',
          message: { role: 'user', content: '<command-name>/clear</command-name>' },
        }),
        JSON.stringify({
          type: 'system',
          subtype: 'local_command',
          uuid: 's-stdout',
          content: '<local-command-stdout>Cleared</local-command-stdout>',
        }),
      ].join('\n') + '\n',
    );
    const events = appendAccepted(
      db,
      '1',
      renderAcceptedUserContent('', { name: 'clear', args: '' }),
    );
    const session = new SessionRepository(db).get('1');
    if (session === null) throw new Error('missing session');
    const appended = tailerFor(db).drain({
      session,
      files: [{ path: file, nativeSessionId: 'native-command', provider: 'anthropic' }],
      route: 'native',
      turnId: '1',
    });

    expect(appended).toBe(1);
    const rows = events.readAfter('1', 0);
    expect(rows.some((event) => event.uuid === 'u-caveat')).toBe(false);
    expect(rows.some((event) => event.uuid === 'u-command')).toBe(false);
    expect(rows.some((event) => event.uuid === 's-stdout')).toBe(true);
    const users = buildDurableTranscript(rows).filter((item) => item.type === 'user');
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      type: 'user',
      localCommand: { name: 'clear', output: 'Cleared' },
    });
  });

  it('compact summary、sidechain 与 tool_result 不被丢弃', async () => {
    const { dir, db } = await setup();
    const file = join(dir, 'native-keep.jsonl');
    await writeFile(
      file,
      [
        JSON.stringify({
          type: 'user',
          uuid: 'u-compact',
          isCompactSummary: true,
          message: { role: 'user', content: 'summary' },
        }),
        JSON.stringify({
          type: 'user',
          uuid: 'u-side',
          isSidechain: true,
          message: { role: 'user', content: 'subagent prompt' },
        }),
        JSON.stringify({
          type: 'user',
          uuid: 'u-tool',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: '1', content: 'ok' }],
          },
        }),
      ].join('\n') + '\n',
    );
    appendAccepted(db, '1', 'hello');
    const session = new SessionRepository(db).get('1');
    if (session === null) throw new Error('missing session');
    const appended = tailerFor(db).drain({
      session,
      files: [{ path: file, nativeSessionId: 'native-keep', provider: 'anthropic' }],
      route: 'native',
      turnId: '1',
    });

    expect(appended).toBe(3);
    const events = new EventRepository(db);
    const rows = events.readAfter('1', 0);
    expect(rows.some((event) => event.uuid === 'u-compact')).toBe(true);
    expect(rows.some((event) => event.uuid === 'u-side')).toBe(true);
    expect(rows.some((event) => event.uuid === 'u-tool')).toBe(true);
  });
});

describe('[claude-agent-adapter/auto-compact-native] Claude 自动压缩', () => {
  it('原生自动压缩行进入 durable 后重建只取摘要与之后的消息', async () => {
    const { dir, db } = await setup();
    const file = join(dir, 'native-auto-compact.jsonl');
    await writeFile(
      file,
      [
        JSON.stringify({
          type: 'user',
          uuid: 'u-before',
          message: { role: 'user', content: 'alpha-before-compact' },
        }),
        JSON.stringify({
          type: 'assistant',
          uuid: 'a-before',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'reply-before-compact' }],
          },
        }),
      ].join('\n') + '\n',
    );
    const session = new SessionRepository(db).get('1');
    if (session === null) throw new Error('missing session');
    const files = [{ path: file, nativeSessionId: 'native-auto', provider: 'anthropic' }];
    const tailer = tailerFor(db);
    expect(tailer.drain({ session, files, route: 'native', turnId: '1' })).toBe(2);

    await appendFile(
      file,
      [
        JSON.stringify({ type: 'system', subtype: 'compact_boundary', uuid: 'compact-boundary-auto' }),
        JSON.stringify({
          type: 'user',
          uuid: 'compact-summary-auto',
          isCompactSummary: true,
          message: { role: 'user', content: 'Auto compaction summary.' },
        }),
        JSON.stringify({
          type: 'assistant',
          uuid: 'a-after',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'reply-after-compact' }],
          },
        }),
      ].join('\n') + '\n',
    );
    expect(tailer.drain({ session, files, route: 'native', turnId: '1' })).toBe(3);

    const rows = new EventRepository(db).readAfter('1', 0);
    const view = buildCompactedTranscript(rows);
    expect(view.compacted).toBe(true);
    expect(view.summary).toBe('Auto compaction summary.');
    const serialized = JSON.stringify(view.items);
    expect(serialized).toContain('reply-after-compact');
    expect(serialized).not.toContain('alpha-before-compact');
    expect(serialized).not.toContain('reply-before-compact');
    expect(JSON.stringify(rows)).toContain('alpha-before-compact');
  });
});
