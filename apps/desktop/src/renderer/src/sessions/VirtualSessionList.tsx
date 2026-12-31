import { useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { Session } from '@agentgo/client/daemon';
import type { SessionStatusGroup } from '@agentgo/core/presentation';
import type { SessionMenuState } from './types.js';
import { SessionGroupLabel, SessionRow } from './SessionRow.js';
import { useMessages } from '../lib/i18n.js';
import { sessionStatusGroupLabel } from '../shell/labels.js';

export type SessionListRow =
  | { kind: 'group'; group: SessionStatusGroup; count: number; first: boolean }
  | { kind: 'session'; session: Session; projectName: string | undefined };

export function sessionListRowKey(row: SessionListRow): string {
  return row.kind === 'group' ? `group-${row.group}` : `session-${row.session.id}`;
}

export function VirtualSessionList({
  rows,
  agentNames,
  selected,
  sessionMenu,
  onSelectSession,
  onOpenSessionMenu,
}: {
  rows: readonly SessionListRow[];
  agentNames: ReadonlyMap<string, string>;
  selected: string | null;
  sessionMenu: SessionMenuState | null;
  onSelectSession: (sessionId: string) => void;
  onOpenSessionMenu: (sessionId: string, event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const m = useMessages();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => (rows[index]?.kind === 'group' ? 42 : 56),
    overscan: 8,
    getItemKey: (index) => sessionListRowKey(rows[index]!),
  });
  const totalSize = virtualizer.getTotalSize();

  return (
    <div className="pane-scroll session-list" ref={scrollRef} data-testid="session-list-virtual">
      <div style={{ height: totalSize, position: 'relative', width: '100%' }}>
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const row = rows[virtualRow.index];
          if (row === undefined) return null;
          return (
            <div
              key={virtualRow.key}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                transform: `translateY(${virtualRow.start}px)`,
              }}
            >
              {row.kind === 'group' ? (
                <SessionGroupLabel
                  label={sessionStatusGroupLabel(row.group, m)}
                  count={row.count}
                  first={row.first}
                />
              ) : (
                <SessionRow
                  session={row.session}
                  projectName={row.projectName}
                  agentName={agentNames.get(row.session.agentId) ?? row.session.agentId}
                  selected={selected === row.session.id}
                  menuOpen={sessionMenu?.sessionId === row.session.id}
                  onSelectSession={onSelectSession}
                  onOpenSessionMenu={onOpenSessionMenu}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
