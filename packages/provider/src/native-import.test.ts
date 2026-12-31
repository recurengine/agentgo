import { describe, expect, it } from 'vitest';
import { NativeImportLineBuilder } from './native-import.js';

describe('NativeImportLineBuilder uuid', () => {
  it('同一 source id 的多行生成不同 uuid 且结果确定', () => {
    const build = (): NativeImportLineBuilder =>
      new NativeImportLineBuilder({
        nativeSessionId: 'session-1',
        provider: 'gemini',
        start: 1_000,
      })
        .userText('问题', { id: 'm1' })
        .thinking('思考', { id: 'm2' })
        .assistantText('回答', { id: 'm2' })
        .toolUse({ id: 'call-1', name: 'read', input: {} }, { id: 'm2' })
        .toolResult({ toolUseId: 'call-1', content: 'ok' }, { id: 'm3' });

    const first = build().lines.map((line) => line.entry.uuid ?? '');
    const second = build().lines.map((line) => line.entry.uuid ?? '');

    expect(first).toHaveLength(5);
    expect(new Set(first).size).toBe(5);
    expect(second).toEqual(first);
    expect(first.every((uuid) => uuid.length > 0)).toBe(true);
  });
});
