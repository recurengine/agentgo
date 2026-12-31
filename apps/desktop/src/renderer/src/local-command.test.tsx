import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { formatDateTime, messages as zh } from '@agentgo/i18n';
import { LOCAL_COMMAND_PREVIEW_LINES } from '@agentgo/core/transcript';
import type { UserTranscriptItem } from '@agentgo/core/transcript';
import { TranscriptItemView } from './chat/TranscriptItem.js';

function renderItem(item: UserTranscriptItem): void {
  render(<TranscriptItemView item={item} labels={zh.chat} />);
}

describe('[desktop-chat/local-command-bubble] 本地命令气泡', () => {
  it('renders /clear without raw command envelopes', () => {
    renderItem({
      type: 'user',
      id: 'u-clear',
      text: '/clear',
      localCommand: { name: 'clear' },
    });
    expect(screen.getByTestId('local-command')).toBeTruthy();
    expect(screen.getByText('本地命令')).toBeTruthy();
    expect(screen.getByText('/clear')).toBeTruthy();
    expect(document.body.textContent).not.toContain('<command-name>');
    expect(document.body.textContent).not.toContain('<local-command');
  });

  it('previews multi-line output and expands it in place', () => {
    const output = Array.from(
      { length: LOCAL_COMMAND_PREVIEW_LINES + 4 },
      (_, index) => `line ${index + 1}`,
    ).join('\n');
    renderItem({
      type: 'user',
      id: 'u-compact',
      text: '/compact',
      localCommand: { name: 'compact', output },
    });
    const pre = document.querySelector('.msg-local-command-output pre');
    expect(pre?.textContent).toBe(
      output.split('\n').slice(0, LOCAL_COMMAND_PREVIEW_LINES).join('\n'),
    );
    const toggle = screen.getByRole('button');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('.msg-local-command-output pre')?.textContent).toBe(output);
  });

  it('shows up to the preview limit without a toggle', () => {
    const output = Array.from(
      { length: LOCAL_COMMAND_PREVIEW_LINES },
      (_, index) => `line ${index + 1}`,
    ).join('\n');
    renderItem({
      type: 'user',
      id: 'u-status',
      text: '/status',
      localCommand: { name: 'status', output },
    });
    expect(document.querySelector('.msg-local-command-output pre')?.textContent).toBe(output);
    expect(document.querySelector('.msg-local-command-toggle')).toBeNull();
  });

  it('localizes Codex status reset times', () => {
    const at = Date.parse('2026-12-17T07:57:29.000Z');
    const formatted = formatDateTime(at, 'zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      timeZoneName: 'short',
    });
    const output = 'Rate limits: 7d: 16% used, resets 2026-12-17T07:57:29.000Z';
    renderItem({
      type: 'user',
      id: 'u-status-time',
      text: '/status',
      localCommand: { name: 'status', output },
    });
    expect(document.querySelector('.msg-local-command-output pre')?.textContent).toBe(
      `Rate limits: 7d: 16% used, resets ${formatted}`,
    );
    expect(document.body.textContent).not.toContain('2026-12-17T07:57:29.000Z');
  });

  it('hides the output section when stdout is empty', () => {
    renderItem({
      type: 'user',
      id: 'u-clear-empty',
      text: '/clear',
      localCommand: { name: 'clear' },
    });
    expect(document.querySelector('.msg-local-command-output')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('[desktop-chat/slash-deferred-hint] 延后移交提示', () => {
  it('shows the hint on a deferred command bubble', () => {
    renderItem({
      type: 'user',
      id: 'u-deferred-command',
      text: '/compact',
      localCommand: { name: 'compact' },
      contextDeferred: { fromSeq: 0, throughSeq: 4 },
    });
    expect(screen.getByTestId('context-deferred').textContent).toContain(
      '未携带历史上下文',
    );
  });

  it('shows the hint on a deferred ordinary user message', () => {
    renderItem({
      type: 'user',
      id: 'u-deferred-user',
      text: '/help',
      contextDeferred: { fromSeq: 0, throughSeq: 2 },
    });
    expect(screen.getByTestId('context-deferred')).toBeTruthy();
  });

  it('omits the hint when history was delivered', () => {
    renderItem({
      type: 'user',
      id: 'u-native',
      text: '/init',
    });
    expect(screen.queryByTestId('context-deferred')).toBeNull();
  });
});
