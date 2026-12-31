import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages as zh } from '@agentgo/i18n';
import { EffortLevel, SessionStatus } from '@agentgo/proto/daemon';
import type { Session } from '@agentgo/client/daemon';
import { SessionsListPane } from './SessionsListPane.js';

function session(index: number): Session {
  return {
    $typeName: 'daemon.Session',
    id: `s-${index}`,
    agentId: 'fake-agent',
    status: SessionStatus.COMPLETED,
    createdAt: BigInt(1_000 + index),
    updatedAt: BigInt(2_000 + index),
    desiredEffort: EffortLevel.MEDIUM,
    projectId: '',
    projectPath: '',
    title: `Session ${index}`,
    desiredMode: '',
    lastUserMessageAt: BigInt(Date.now() - index * 1_000),
  };
}

const sessions = Array.from({ length: 80 }, (_, index) => session(index));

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
  originalClientHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'clientHeight',
  );
  originalClientWidth = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'clientWidth',
  );
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 600,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => 800,
  });
  originalOffsetHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'offsetHeight',
  );
  originalOffsetWidth = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'offsetWidth',
  );
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get: () => 56,
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get: () => 800,
  });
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
});

afterEach(() => {
  globalThis.__AGENTGO_DISABLE_VIRTUALIZATION__ = true;
  HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
  if (originalClientHeight === undefined) {
    delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  } else {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight);
  }
  if (originalClientWidth === undefined) {
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  } else {
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalClientWidth);
  }
  if (originalOffsetHeight === undefined) {
    delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
  } else {
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
  }
  if (originalOffsetWidth === undefined) {
    delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
  } else {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth);
  }
});

describe('session list virtualization', () => {
  it('mounts a bounded window and keeps row actions working', () => {
    const onSelectSession = vi.fn();
    const onOpenSessionMenu = vi.fn();
    render(
      <SessionsListPane
        t={zh}
        projects={[]}
        agents={[]}
        client={null}
        sessions={sessions}
        selected={null}
        sessionMenu={null}
        onSelectSession={onSelectSession}
        onOpenSessionMenu={onOpenSessionMenu}
        onNewChat={() => undefined}
        onImportSessions={() => undefined}
      />,
    );
    expect(screen.getByTestId('session-list-virtual')).toBeTruthy();
    expect(screen.getByTestId('session-s-0')).toBeTruthy();
    // Only the visible window is mounted; the tail of the list stays virtual.
    expect(screen.queryByTestId('session-s-79')).toBeNull();

    fireEvent.click(screen.getByTestId('session-s-0'));
    expect(onSelectSession).toHaveBeenCalledWith('s-0');
  });
});
