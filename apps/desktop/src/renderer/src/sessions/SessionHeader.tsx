import type { ReactElement } from 'react';
import type { ContextWindowUsage } from '@agentgo/core/transcript';
import type { Messages } from '@agentgo/i18n';
import type { Session } from '@agentgo/client/daemon';
import { ContextUsageRing } from '../chat/ContextUsageRing.js';
import { sessionTitle } from '../lib/session-title.js';
import type { UiSessionStatus } from '../lib/toolbar.js';
import { Icon } from '../shell/icons.js';
import { StatusChip } from '../shell/labels.js';
import type { SessionTab } from './types.js';

export interface SessionHeaderProps {
  t: Messages;
  selectedId: string;
  onBack?: (() => void) | undefined;
  selectedSession: Session | undefined;
  status: UiSessionStatus;
  tab: SessionTab;
  changesCount: number;
  filesCount: number;
  contextUsage: ContextWindowUsage | null;
  onSelectTab: (tab: SessionTab) => void;
}

export function SessionHeader({
  t,
  selectedId,
  onBack,
  selectedSession,
  status,
  tab,
  changesCount,
  filesCount,
  contextUsage,
  onSelectTab,
}: SessionHeaderProps): ReactElement {
  const modelLabel =
    selectedSession?.desiredModel === undefined
      ? t.chat.contextUsageDefaultModel
      : `${selectedSession.desiredModel.providerId} · ${selectedSession.desiredModel.modelId}`;
  return (
            <div className="content-head-row">
              <div className="session-title-row">
                {onBack ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    data-testid="project-session-back"
                    onClick={onBack}
                  >
                    <Icon name="arrow-left" />
                    {t.common.back}
                  </button>
                ) : (
                  <span className="session-title-icon" aria-hidden="true">
                    <Icon name="sessions" />
                  </span>
                )}
                <h2>
                  {selectedSession === undefined
                    ? sessionTitle({ id: selectedId, title: '' }, t)
                    : sessionTitle(selectedSession, t)}
                </h2>
                <StatusChip status={status} />
                <span className="sr-only" data-testid="session-status">
                  {status}
                </span>
              </div>
              <div className="head-actions">
                <ContextUsageRing
                  usage={contextUsage}
                  modelLabel={modelLabel}
                  labels={t.chat}
                />
                <div className="tabs">
                  {(['chat', 'changes', 'files'] as const).map((item) => (
                    <button
                      key={item}
                      type="button"
                      aria-label={
                        item === 'chat'
                          ? t.desktop.nav.sessions
                          : item === 'changes'
                            ? t.chat.changes
                            : t.chat.files
                      }
                      className={tab === item ? 'tab is-active' : 'tab'}
                      data-testid={`session-tab-${item}`}
                      aria-expanded={item === 'files' ? tab === 'files' : undefined}
                      title={item === 'files' && tab === 'files' ? t.chat.filePreview.closePreview : undefined}
                      onClick={() => onSelectTab(item === 'files' && tab === 'files' ? 'chat' : item)}
                    >
                      {item === 'chat'
                        ? t.desktop.nav.sessions
                        : item === 'changes'
                          ? t.chat.changes
                          : t.chat.files}
                      {item === 'changes' && <span className="tab-count">{changesCount}</span>}
                      {item === 'files' && (
                        <span className="tab-count">{filesCount}</span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            </div>
  );
}
