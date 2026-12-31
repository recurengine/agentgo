import {
  Fragment,
  useCallback,
  type MutableRefObject,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import type { Messages } from '@agentgo/i18n';
import {
  planApprovalCardFromItem,
  type TranscriptAttachment,
  type TranscriptEntry,
  type TurnSummary,
} from '@agentgo/core/transcript';
import { AttachmentGrid } from '../chat/AttachmentGrid.js';
import type { MarkdownImageRenderer } from '../chat/Markdown.js';
import { PermissionCardView } from '../chat/PermissionCardView.js';
import { PlanApprovalCardView } from '../chat/PlanApprovalCardView.js';
import { ProcessGroupBlock } from '../chat/ProcessGroupBlock.js';
import { ToolGroupBlock } from '../chat/ToolGroupBlock.js';
import { TranscriptItemView } from '../chat/TranscriptItem.js';
import { TurnSummaryLine } from '../chat/TurnStatusLine.js';
import {
  TranscriptExpansionProvider,
  type TranscriptExpansion,
} from '../chat/transcript-expansion.js';
import type { SessionViewState } from '../lib/session-store.js';
import { virtualizationEnabled } from '../lib/virtualization.js';
import { Icon } from '../shell/icons.js';
import { VirtualTranscript, transcriptEntryKey } from './VirtualTranscript.js';

export interface SessionTranscriptProps {
  t: Messages;
  sessionId: string;
  client: DaemonClient | null;
  chat: SessionViewState;
  loading: boolean;
  entries: readonly TranscriptEntry[];
  turnSummaries: ReadonlyMap<string, TurnSummary>;
  attachmentUrls: Record<string, string>;
  scrollRef: RefObject<HTMLDivElement | null>;
  stickToBottomRef: MutableRefObject<boolean>;
  lastScrollTopRef: MutableRefObject<number>;
  onScroll: () => void;
  onRespondPermission: (allow: boolean) => Promise<void>;
  onRespondPlanApproval: (
    approvalId: string,
    optionId: string,
    feedback: string,
  ) => Promise<void>;
  expansion: TranscriptExpansion;
  renderImage?: MarkdownImageRenderer | undefined;
  onOpenLocalPath?: ((path: string) => void) | undefined;
}

export function SessionTranscript({
  t,
  sessionId,
  client,
  chat,
  loading,
  entries,
  turnSummaries,
  attachmentUrls,
  scrollRef,
  stickToBottomRef,
  lastScrollTopRef,
  onScroll,
  onRespondPermission,
  onRespondPlanApproval,
  expansion,
  renderImage,
  onOpenLocalPath,
}: SessionTranscriptProps): ReactElement {
  const renderAttachments = useCallback(
    (attachments: TranscriptAttachment[]) => (
      <AttachmentGrid
        attachments={attachments}
        sessionId={sessionId}
        client={client}
        previewUrls={attachmentUrls}
        labels={{
          viewImage: t.chat.attachments.viewImage ?? '',
          close: t.chat.attachments.close ?? '',
          loadFailed: t.chat.attachments.loadFailed ?? '',
        }}
      />
    ),
    [sessionId, client, attachmentUrls, t.chat],
  );

  const entryView = (entry: TranscriptEntry): ReactNode => {
    if (entry.kind === 'turnSummary') {
      return <TurnSummaryLine summary={entry.summary} labels={t.chat} />;
    }
    if (entry.kind === 'toolGroup') {
      const turnStatus =
        entry.group.turnId === undefined
          ? undefined
          : turnSummaries.get(entry.group.turnId)?.status;
      return (
        <ToolGroupBlock group={entry.group} labels={t.chat} turnStatus={turnStatus} />
      );
    }
    if (entry.kind === 'processGroup') {
      const turnStatus =
        entry.group.turnId === undefined
          ? undefined
          : turnSummaries.get(entry.group.turnId)?.status;
      return (
        <ProcessGroupBlock
          group={entry.group}
          labels={t.chat}
          turnStatus={turnStatus}
          onOpenLocalPath={onOpenLocalPath}
        />
      );
    }
    if (entry.item.type === 'planApproval') {
      const item = entry.item;
      const approval = planApprovalCardFromItem(item);
      return (
        <PlanApprovalCardView
          key={approval.approvalId}
          approval={approval}
          labels={t.chat}
          onRespond={(optionId, feedback) =>
            onRespondPlanApproval(item.approvalId, optionId, feedback)
          }
        />
      );
    }
    const turnStatus =
      entry.item.turnId === undefined
        ? undefined
        : turnSummaries.get(entry.item.turnId)?.status;
    return (
      <TranscriptItemView
        item={entry.item}
        labels={t.chat}
        turnStatus={turnStatus}
        renderImage={renderImage}
        onOpenLocalPath={onOpenLocalPath}
        renderAttachments={renderAttachments}
      />
    );
  };

  const tail = (
    <>
      {loading && (
        <div className="chat-loading" role="status" data-testid="chat-loading">
          <span className="agent-spinner" aria-hidden="true" />
          <span>{t.common.loading}</span>
        </div>
      )}
      {chat.permission !== null && (
        <PermissionCardView
          key={chat.permission.permissionId}
          permission={chat.permission}
          labels={t.chat}
          onRespond={onRespondPermission}
        />
      )}
      {chat.notice !== null && (
        <div className="notice" data-testid="chat-notice">
          {chat.notice}
        </div>
      )}
      {!loading && chat.items.length === 0 && chat.permission === null && (
        <div className="chat-empty">
          <Icon name="sessions" />
          <span>{t.desktop.sessions.sendToStart}</span>
        </div>
      )}
    </>
  );

  const virtual = virtualizationEnabled();
  return (
    <div
      className="chat-scroll"
      ref={scrollRef}
      data-testid="chat-scroll"
      onScroll={onScroll}
      aria-busy={loading}
    >
      <TranscriptExpansionProvider value={expansion}>
        <div className="messages" data-testid="messages">
          {!loading && (virtual ? (
            <VirtualTranscript
              entries={entries}
              sessionId={sessionId}
              scrollRef={scrollRef}
              stickToBottomRef={stickToBottomRef}
              lastScrollTopRef={lastScrollTopRef}
              renderEntry={entryView}
            />
          ) : (
            entries.map((entry) => (
              <Fragment key={transcriptEntryKey(entry)}>{entryView(entry)}</Fragment>
            ))
          ))}
          {tail}
        </div>
      </TranscriptExpansionProvider>
    </div>
  );
}
