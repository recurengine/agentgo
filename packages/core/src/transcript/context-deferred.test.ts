import { describe, expect, it } from 'vitest';
import { TranscriptBuilder, buildDurableTranscript } from './index.js';
import type { TranscriptRow } from './index.js';

function daemonRow(type: string, payload: unknown, seq: number, turnId?: string): TranscriptRow {
  return {
    type,
    payload,
    seq,
    rowKind: 'daemon',
    createdAt: 1_000 + seq,
    ...(turnId === undefined ? {} : { turnId }),
  };
}

function userLine(seq: number, turnId: string, text: string, uuid: string): TranscriptRow {
  return {
    type: 'user',
    payload: { type: 'user', uuid, message: { role: 'user', content: text } },
    seq,
    rowKind: 'line',
    turnId,
    provider: 'qwen',
  };
}

const deferredStart = daemonRow(
  'turn.started',
  {
    turnId: 'turn-d',
    clientTurnId: 'client-d',
    context: { mode: 'deferred', delivery: 'prompt', fromSeq: 3, throughSeq: 9 },
  },
  1,
  'turn-d',
);

describe('[events/turn-started-context-deferred] 延后移交投影', () => {
  it('把 turn.started 的 deferred 区间挂到用户消息', () => {
    const items = buildDurableTranscript([
      deferredStart,
      userLine(2, 'turn-d', '/clear', 'u-clear'),
    ]);
    const user = items.find((item) => item.type === 'user');
    expect(user).toMatchObject({
      text: '/clear',
      contextDeferred: { fromSeq: 3, throughSeq: 9 },
    });
  });

  it('把 deferred 区间挂到已有的乐观消息', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.addOptimisticUser('client-d', '/clear', 'optimistic-d');
    builder.applyDurable(deferredStart);
    builder.applyDurable(userLine(2, 'turn-d', '/clear', 'u-clear'));

    const user = builder.durable().find((item) => item.type === 'user');
    expect(user).toMatchObject({
      id: 'u-clear',
      optimistic: false,
      contextDeferred: { fromSeq: 3, throughSeq: 9 },
    });
  });

  it('普通上下文不产生 deferred 标记', () => {
    const items = buildDurableTranscript([
      daemonRow(
        'turn.started',
        {
          turnId: 'turn-s',
          clientTurnId: 'client-s',
          context: { mode: 'seed', delivery: 'out-of-band', fromSeq: 0, throughSeq: 4 },
        },
        1,
        'turn-s',
      ),
      userLine(2, 'turn-s', '/init', 'u-init'),
    ]);
    const user = items.find((item) => item.type === 'user');
    expect(user).toBeDefined();
    expect((user as { contextDeferred?: unknown }).contextDeferred).toBeUndefined();
  });
});
