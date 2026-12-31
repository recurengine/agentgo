import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  TranscriptExpansionProvider,
  useItemExpansion,
  useTranscriptExpansionState,
} from './transcript-expansion.js';

function Probe({ sessionKey }: { sessionKey: string }) {
  const expansion = useTranscriptExpansionState(sessionKey);
  return (
    <TranscriptExpansionProvider value={expansion}>
      <Block id="x" testId="one" />
      <Block id="y" testId="two" />
    </TranscriptExpansionProvider>
  );
}

function Block({ id, testId }: { id: string; testId: string }) {
  const { expanded, toggle } = useItemExpansion(id);
  return (
    <div>
      <span data-testid={testId}>{String(expanded)}</span>
      <button type="button" data-testid={`toggle-${testId}`} onClick={toggle}>
        {testId}
      </button>
    </div>
  );
}

describe('transcript 逐块展开状态', () => {
  it('单项展开互不影响', () => {
    render(<Probe sessionKey="a" />);
    expect(screen.getByTestId('one').textContent).toBe('false');
    expect(screen.getByTestId('two').textContent).toBe('false');

    fireEvent.click(screen.getByTestId('toggle-one'));
    expect(screen.getByTestId('one').textContent).toBe('true');
    expect(screen.getByTestId('two').textContent).toBe('false');

    fireEvent.click(screen.getByTestId('toggle-one'));
    expect(screen.getByTestId('one').textContent).toBe('false');
  });

  it('切换会话后重置', () => {
    const { rerender } = render(<Probe sessionKey="a" />);
    fireEvent.click(screen.getByTestId('toggle-one'));
    expect(screen.getByTestId('one').textContent).toBe('true');

    rerender(<Probe sessionKey="b" />);
    expect(screen.getByTestId('one').textContent).toBe('false');
    expect(screen.getByTestId('two').textContent).toBe('false');
  });

  it('展开一个块不会重渲染其他块的订阅者', () => {
    let twoRenders = 0;
    function CountingBlock({ id }: { id: string }) {
      const { expanded, toggle } = useItemExpansion(id);
      if (id === 'y') twoRenders += 1;
      return (
        <button type="button" data-testid={`toggle-${id}`} onClick={toggle}>
          {String(expanded)}
        </button>
      );
    }
    function StoreProbe() {
      const expansion = useTranscriptExpansionState('a');
      return (
        <TranscriptExpansionProvider value={expansion}>
          <CountingBlock id="x" />
          <CountingBlock id="y" />
        </TranscriptExpansionProvider>
      );
    }
    render(<StoreProbe />);
    const before = twoRenders;
    fireEvent.click(screen.getByTestId('toggle-x'));
    expect(twoRenders).toBe(before);
  });
});
