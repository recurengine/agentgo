import type { DaemonClient } from '@agentgo/client/daemon';
import type { SessionQueuedPrompt } from '@agentgo/core/session-draft';
import type { Messages } from '@agentgo/i18n';
import { AttachmentGrid } from './AttachmentGrid.js';

export function QueuedPrompts({
  prompts,
  error,
  client,
  sessionId,
  previewUrls,
  t,
  onRemove,
  onRetry,
}: {
  prompts: readonly SessionQueuedPrompt[];
  error: string | null;
  client: DaemonClient | null;
  sessionId: string;
  previewUrls: Record<string, string>;
  t: Messages;
  onRemove(id: string): void;
  onRetry(): void;
}): React.ReactElement | null {
  if (prompts.length === 0) return null;
  return (
    <div className="queued-prompts" data-testid="queued-prompts">
      {prompts.map((prompt, index) => (
        <div
          key={prompt.id}
          className="queued-prompt"
          data-testid={`queued-prompt-${prompt.id}`}
        >
          <div className="queued-prompt-head">
            <span
              className="queued-prompt-label"
              data-testid={`queued-prompt-label-${prompt.id}`}
            >
              {t.chat.queue.pending}
            </span>
            <button
              type="button"
              className="queued-prompt-remove"
              data-testid={`queued-prompt-remove-${prompt.id}`}
              aria-label={t.chat.queue.remove}
              title={t.chat.queue.remove}
              onClick={() => onRemove(prompt.id)}
            >
              ×
            </button>
          </div>
          {prompt.text.length > 0 && (
            <div
              className="queued-prompt-text"
              data-testid={`queued-prompt-text-${prompt.id}`}
            >
              {prompt.text}
            </div>
          )}
          {prompt.attachments.length > 0 && (
            <AttachmentGrid
              attachments={prompt.attachments}
              sessionId={sessionId}
              client={client}
              previewUrls={previewUrls}
              labels={{
                viewImage: t.chat.attachments.viewImage,
                close: t.chat.attachments.close,
                loadFailed: t.chat.attachments.loadFailed,
              }}
            />
          )}
          {index === 0 && error !== null && (
            <div className="queued-prompt-error-wrap">
              <span className="queued-prompt-error" data-testid="queued-prompt-error">
                {error}
              </span>
              <button
                type="button"
                className="queued-prompt-retry"
                data-testid="queued-prompt-retry"
                onClick={onRetry}
              >
                {t.chat.queue.retry}
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
