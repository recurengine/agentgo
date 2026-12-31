import { memo } from 'react';
import type {
  TranscriptAttachment,
  TranscriptItem,
  TurnSummary,
  UserTranscriptItem,
} from '@agentgo/core/transcript';
import {
  LOCAL_COMMAND_PREVIEW_LINES,
  fillTemplate,
  localCommandOutputForDisplay,
  parseTodoList,
  userPromptView,
} from '@agentgo/core/transcript';
import { formatFileSize } from '@agentgo/core/files';
import { formatDateTime } from '@agentgo/i18n';
import { useLanguage } from '../lib/i18n.js';
import { MarkdownView, type MarkdownImageRenderer } from './Markdown.js';
import { RawBlock } from './RawBlock.js';
import { ThinkingBlock } from './ThinkingBlock.js';
import { TodoBlock } from './TodoBlock.js';
import { ToolCallBlock } from './ToolCallBlock.js';
import type { TranscriptLabels } from './labels.js';
import { useItemExpansion } from './transcript-expansion.js';
import { PreText } from './PreText.js';

export type { TranscriptLabels } from './labels.js';

function ContextDeferredHint({ labels }: { labels: TranscriptLabels }) {
  return (
    <div className="msg-context-deferred" data-testid="context-deferred">
      {labels.contextDeferredHint}
    </div>
  );
}

function LocalCommandBubble({
  item,
  labels,
}: {
  item: UserTranscriptItem;
  labels: TranscriptLabels;
}) {
  const { expanded, toggle } = useItemExpansion(item.id);
  const language = useLanguage();
  const command = item.localCommand;
  const output =
    command === undefined
      ? undefined
      : localCommandOutputForDisplay(command, (at) =>
          formatDateTime(at, language, {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
            timeZoneName: 'short',
          }),
        );
  const lines = output === undefined ? [] : output.split('\n');
  const truncated =
    !expanded &&
    (lines.length > LOCAL_COMMAND_PREVIEW_LINES ||
      (lines[0]?.length ?? 0) > 160);
  const preview = truncated
    ? lines.length > LOCAL_COMMAND_PREVIEW_LINES
      ? lines.slice(0, LOCAL_COMMAND_PREVIEW_LINES).join('\n')
      : `${(lines[0] ?? '').slice(0, 160)}…`
    : (output ?? '');
  const canExpand =
    output !== undefined &&
    (lines.length > LOCAL_COMMAND_PREVIEW_LINES ||
      (lines[0]?.length ?? 0) > 160);

  return (
    <div className="msg is-user">
      <div className="msg-body">
        <div className="msg-local-command" data-testid="local-command">
          <div className="msg-local-command-head">
            <span className="msg-local-command-tag">{labels.localCommand}</span>
            <code className="msg-local-command-name">{item.text}</code>
          </div>
          {command?.message !== undefined && (
            <div className="msg-local-command-desc">{command.message}</div>
          )}
          {output !== undefined && (
            <div className="msg-local-command-output">
              <div className="msg-local-command-output-head">
                <span>{labels.output}</span>
                {canExpand && (
                  <button
                    type="button"
                    className="msg-local-command-toggle"
                    aria-expanded={expanded}
                    onClick={toggle}
                  >
                    {expanded ? '▾' : '▸'} {expanded ? labels.collapse : labels.expand}
                  </button>
                )}
              </div>
              <PreText text={preview} className="" />
            </div>
          )}
          {item.contextDeferred !== undefined && <ContextDeferredHint labels={labels} />}
        </div>
      </div>
    </div>
  );
}

export const TranscriptItemView = memo(function TranscriptItemView({
  item,
  labels,
  turnStatus,
  renderAttachments,
  renderImage,
  onOpenLocalPath,
}: {
  item: TranscriptItem;
  labels: TranscriptLabels;
  turnStatus?: TurnSummary['status'] | undefined;
  renderAttachments?: (attachments: TranscriptAttachment[]) => React.ReactNode;
  renderImage?: MarkdownImageRenderer | undefined;
  onOpenLocalPath?: ((path: string) => void) | undefined;
}) {
  switch (item.type) {
    case 'user': {
      if (item.localCommand !== undefined) {
        return <LocalCommandBubble item={item} labels={labels} />;
      }
      const prompt = userPromptView(item.text);
      return (
        <div className="msg is-user">
          <div className="msg-body">
            {renderAttachments !== undefined &&
              item.attachments !== undefined &&
              item.attachments.length > 0 &&
              renderAttachments(item.attachments)}
            {item.text.length > 0 && (
              <div className="msg-text">
                {prompt.head}
                {prompt.truncated && (
                  <div className="msg-prompt-hidden" data-testid="user-prompt-hidden">
                    {fillTemplate(labels.promptHidden, {
                      lines: prompt.hiddenLines ?? 0,
                      size: formatFileSize(prompt.hiddenBytes ?? 0),
                    })}
                  </div>
                )}
                {prompt.tail}
                {item.steered === true && (
                  <div className="msg-steered-tag" data-testid="steered-tag">
                    {labels.steeredTag}
                  </div>
                )}
              </div>
            )}
            {item.contextDeferred !== undefined && <ContextDeferredHint labels={labels} />}
          </div>
        </div>
      );
    }
    case 'agentMessage':
      return (
        <div className="transcript-assistant">
          <div className="transcript-row">
            <span className="transcript-marker">⏺</span>
            <div className="transcript-content">
              <MarkdownView
                text={item.text}
                streaming={item.status === 'inProgress'}
                renderImage={renderImage}
                onOpenLocalPath={onOpenLocalPath}
              />
            </div>
          </div>
        </div>
      );
    case 'toolCall': {
      const todo = parseTodoList(item);
      return todo !== undefined ? (
        <TodoBlock item={item} todo={todo} labels={labels} />
      ) : (
        <ToolCallBlock item={item} labels={labels} turnStatus={turnStatus} />
      );
    }
    case 'reasoning':
      return <ThinkingBlock item={item} labels={labels} />;
    case 'raw':
      return <RawBlock item={item} labels={labels} />;
    case 'agentSwitch':
      return (
        <div className="divider-note" data-testid="agent-switch">
          {labels.agentSwitched} {item.agentId} · {labels.historyKept}
        </div>
      );
    case 'modelSwitch':
      return (
        <div className="divider-note" data-testid="model-switch">
          {fillTemplate(labels.modelAdjusted, { id: item.model.modelId })}
        </div>
      );
    case 'turnStatus':
      return (
        <div
          className={
            item.status === 'failed'
              ? 'transcript-turn-status is-error'
              : 'transcript-turn-status'
          }
          data-testid={`turn-status-${item.turnId}`}
        >
          <span className="transcript-marker">✻</span>
          <span>
            {labels[item.status]} · {item.message ?? item.status}
          </span>
        </div>
      );
    default:
      return null;
  }
});
