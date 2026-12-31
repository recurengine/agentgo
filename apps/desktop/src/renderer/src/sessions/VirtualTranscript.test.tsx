import { useRef } from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TranscriptEntry } from '@agentgo/core/transcript';
import { VirtualTranscript } from './VirtualTranscript.js';
import { SessionTranscript } from './SessionTranscript.js';
import { messages as zh } from '@agentgo/i18n';
import type { TranscriptExpansion } from '../chat/transcript-expansion.js';
import type { SessionViewState } from '../lib/session-store.js';

const entries: TranscriptEntry[] = Array.from({ length: 100 }, (_, index) => ({
  kind: 'item',
  item: {
    type: 'agentMessage',
    id: `item-${index}`,
    turnId: 'turn-1',
    text: `message ${index}`,
    status: 'completed',
  },
}));

function Harness() {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(false);
  const lastScrollTopRef = useRef(0);
  return (
    <div ref={scrollRef} style={{ height: 600, overflow: 'auto' }} data-testid="scroll">
      <VirtualTranscript
        entries={entries}
        sessionId="virtual-test"
        scrollRef={scrollRef}
        stickToBottomRef={stickToBottomRef}
        lastScrollTopRef={lastScrollTopRef}
        renderEntry={(entry) =>
          entry.kind === 'item' ? (
            <div style={{ height: 80 }} data-testid={`entry-${entry.item.id}`}>
              {entry.item.id}
            </div>
          ) : null
        }
      />
    </div>
  );
}

let originalGetBoundingClientRect: typeof HTMLElement.prototype.getBoundingClientRect;
let originalClientHeight: PropertyDescriptor | undefined;
let originalClientWidth: PropertyDescriptor | undefined;
let originalOffsetHeight: PropertyDescriptor | undefined;
let originalOffsetWidth: PropertyDescriptor | undefined;

beforeEach(() => {
  globalThis.__AGENTGO_DISABLE_VIRTUALIZATION__ = false;
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
  originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
  originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
  HTMLElement.prototype.getBoundingClientRect = function (): DOMRect {
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 800,
      bottom: 600,
      width: 800,
      height: 600,
      toJSON: () => ({}),
    } as DOMRect;
  };
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 600,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => 800,
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get: () => 80,
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get: () => 800,
  });
});

afterEach(() => {
  globalThis.__AGENTGO_DISABLE_VIRTUALIZATION__ = true;
  HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
  for (const [name, descriptor] of [
    ['clientHeight', originalClientHeight],
    ['clientWidth', originalClientWidth],
    ['offsetHeight', originalOffsetHeight],
    ['offsetWidth', originalOffsetWidth],
  ] as const) {
    if (descriptor === undefined) {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
    } else {
      Object.defineProperty(HTMLElement.prototype, name, descriptor);
    }
  }
});


const chat: SessionViewState = {
  sessionId: 'virtual-test',
  status: 'completed',
  items: [],
  permission: null,
  planApproval: null,
  streamingId: null,
  activeTurnId: null,
  activeTurnStartedAt: null,
  lastSeq: 0,
  notice: null,
  contextUsage: null,
  liveUsage: null,
  durableRows: [],
  optimisticUsers: [],
  liveByTurn: {},
  terminalTurns: [],
};

const expansion: TranscriptExpansion = {
  isExpanded: () => false,
  toggleItem: () => undefined,
  getFlag: () => false,
  setFlag: () => undefined,
  subscribe: () => () => undefined,
};

function TranscriptHarness() {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  return (
    <SessionTranscript
      t={zh}
      sessionId="virtual-test"
      client={null}
      chat={chat}
      loading={false}
      entries={[
        {
          kind: 'item',
          item: {
            type: 'agentMessage',
            id: 'entry-message',
            turnId: 'turn-1',
            text: 'virtual transcript body',
            status: 'completed',
          },
        },
      ]}
      turnSummaries={new Map()}
      attachmentUrls={{}}
      scrollRef={scrollRef}
      stickToBottomRef={stickToBottomRef}
      lastScrollTopRef={lastScrollTopRef}
      onScroll={() => undefined}
      onRespondPermission={async () => undefined}
      onRespondPlanApproval={async () => undefined}
      expansion={expansion}
    />
  );
}

describe('virtual transcript', () => {
  it('renders a bounded window of entries', () => {
    render(<Harness />);
    expect(screen.getByTestId('messages-virtual-list')).toBeTruthy();
    expect(screen.getByTestId('entry-item-0')).toBeTruthy();
    expect(screen.queryByTestId('entry-item-99')).toBeNull();
  });

  it('renders through the session transcript shell', () => {
    render(<TranscriptHarness />);
    expect(screen.getByTestId('messages-virtual-list')).toBeTruthy();
    expect(screen.getByText('virtual transcript body')).toBeTruthy();
  });
});
