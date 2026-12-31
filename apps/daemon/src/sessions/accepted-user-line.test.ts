import { describe, expect, it } from 'vitest';
import { parseLocalCommandText, TranscriptBuilder } from '@agentgo/core/transcript';
import {
  acceptedUserLineUuid,
  isPureNativePromptEntry,
  renderAcceptedUserContent,
} from './accepted-user-line.js';
import type { TranscriptLineEntry } from '../store/index.js';

function entry(overrides: Partial<TranscriptLineEntry> = {}): TranscriptLineEntry {
  return {
    type: 'user',
    uuid: 'u-1',
    message: { role: 'user', content: 'hello' },
    ...overrides,
  };
}

describe('acceptedUserLineUuid', () => {
  it('is deterministic per turn', () => {
    expect(acceptedUserLineUuid('turn-1')).toBe('agentgo-accepted-turn-1');
    expect(acceptedUserLineUuid('turn-1')).toBe(acceptedUserLineUuid('turn-1'));
    expect(acceptedUserLineUuid('turn-1')).not.toBe(acceptedUserLineUuid('turn-2'));
  });
});

describe('renderAcceptedUserContent', () => {
  it('keeps ordinary input unchanged', () => {
    expect(renderAcceptedUserContent('hello')).toBe('hello');
  });

  it('renders a command envelope with and without args', () => {
    const bare = renderAcceptedUserContent('', { name: 'clear', args: '' });
    expect(bare).toBe('<command-name>/clear</command-name>');
    expect(parseLocalCommandText(bare)).toMatchObject({
      kind: 'command',
      command: { name: 'clear' },
    });

    const withArgs = renderAcceptedUserContent('', { name: 'compact', args: 'focus on tests' });
    expect(parseLocalCommandText(withArgs)).toMatchObject({
      kind: 'command',
      command: { name: 'compact', args: 'focus on tests' },
    });
  });
});

describe('isPureNativePromptEntry', () => {
  it('accepts a plain text prompt', () => {
    expect(isPureNativePromptEntry(entry())).toBe(true);
  });

  it('accepts a prompt with images', () => {
    expect(
      isPureNativePromptEntry(
        entry({
          message: {
            role: 'user',
            content: [
              { type: 'text', text: 'look' },
              { type: 'image', source: { type: 'base64', data: 'x' } },
            ],
          },
        }),
      ),
    ).toBe(true);
  });

  it('accepts an image-only prompt', () => {
    expect(
      isPureNativePromptEntry(
        entry({
          message: {
            role: 'user',
            content: [{ type: 'image', source: { type: 'base64', data: 'x' } }],
          },
        }),
      ),
    ).toBe(true);
  });

  it('keeps tool-result-only rows', () => {
    expect(
      isPureNativePromptEntry(
        entry({
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }],
          },
        }),
      ),
    ).toBe(false);
  });

  it('keeps rows that mix text with tool results', () => {
    expect(
      isPureNativePromptEntry(
        entry({
          message: {
            role: 'user',
            content: [
              { type: 'text', text: 'status' },
              { type: 'tool_result', tool_use_id: 't1', content: 'ok' },
            ],
          },
        }),
      ),
    ).toBe(false);
  });

  it('keeps compact summaries and sidechains', () => {
    expect(isPureNativePromptEntry(entry({ isCompactSummary: true }))).toBe(false);
    expect(isPureNativePromptEntry(entry({ isSidechain: true }))).toBe(false);
  });

  it('drops native command envelopes and caveats', () => {
    expect(
      isPureNativePromptEntry(
        entry({ message: { role: 'user', content: '<command-name>/clear</command-name>' } }),
      ),
    ).toBe(true);
    expect(
      isPureNativePromptEntry(
        entry({
          message: {
            role: 'user',
            content: '<local-command-caveat>The command below was run directly.</local-command-caveat>',
          },
        }),
      ),
    ).toBe(true);
  });

  it('keeps user-shaped command stdout', () => {
    expect(
      isPureNativePromptEntry(
        entry({
          message: {
            role: 'user',
            content: '<local-command-stdout>Compacted</local-command-stdout>',
          },
        }),
      ),
    ).toBe(false);
  });

  it('ignores empty and non-user rows', () => {
    expect(isPureNativePromptEntry(entry({ message: { role: 'user', content: '' } }))).toBe(false);
    expect(isPureNativePromptEntry(entry({ type: 'assistant' }))).toBe(false);
    expect(isPureNativePromptEntry(entry({ message: { role: 'user', content: [] } }))).toBe(false);
  });
});

describe('[events/accepted-user-row-attachments] 附件-only 的用户行', () => {
  it('空文本 accepted 行合并 turn.started 附件元数据', () => {
    const builder = new TranscriptBuilder();
    builder.applyDurable({
      type: 'turn.started',
      rowKind: 'daemon',
      seq: 1,
      turnId: 't1',
      payload: {
        turnId: 't1',
        clientTurnId: 'c1',
        attachments: [
          { id: 'a1', name: 'pic.png', mimeType: 'image/png', size: 3, sha256: 'abc' },
        ],
      },
    });
    builder.applyDurable({
      type: 'user',
      rowKind: 'line',
      seq: 2,
      turnId: 't1',
      payload: {
        type: 'user',
        uuid: acceptedUserLineUuid('t1'),
        message: { role: 'user', content: '' },
      },
    });

    const users = builder.durable().filter((item) => item.type === 'user');
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      type: 'user',
      turnId: 't1',
      text: '',
      attachments: [{ id: 'a1', name: 'pic.png' }],
    });
  });
});
