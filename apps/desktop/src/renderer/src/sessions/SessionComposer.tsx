import type {
  ChangeEvent as ReactChangeEvent,
  ClipboardEvent as ReactClipboardEvent,
  DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  ReactElement,
  RefObject,
} from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import type { SessionQueuedPrompt } from '@agentgo/core/session-draft';
import type { Messages } from '@agentgo/i18n';
import type { AgentInfo, EffortLevel } from '@agentgo/proto/daemon';
import type { AgentCommand, SlashDraft } from '@agentgo/core/agent-command';
import { CommandMenu } from '../chat/CommandMenu.js';
import { ModelTreePicker } from '../chat/ModelTreePicker.js';
import { PendingAttachments } from '../chat/PendingAttachments.js';
import { QueuedPrompts } from '../chat/QueuedPrompts.js';
import { MAX_PENDING_IMAGES, type PendingImage } from '../lib/image-attachments.js';
import type { ModelProviderGroup, ModelRefValue } from '../lib/model-picker.js';
import type { SlashCommandsStatus } from '../lib/slash-command.js';
import type { ToolbarState } from '../lib/toolbar.js';
import { Icon } from '../shell/icons.js';
import { AgentMark } from '../shell/labels.js';

export interface SessionComposerInputProps {
  value: string;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onChange: (event: ReactChangeEvent<HTMLTextAreaElement>) => void;
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
  onBlur: () => void;
  onPaste: (event: ReactClipboardEvent<HTMLTextAreaElement>) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void;
}

export interface SessionComposerSlashProps {
  draft: SlashDraft | null;
  items: readonly AgentCommand[];
  index: number;
  status: SlashCommandsStatus;
  code?: string;
  detail?: string;
  onSelect: (command: AgentCommand) => void;
  onHover: (index: number) => void;
  onRetry: () => void;
}

export interface SessionComposerAttachmentProps {
  images: readonly PendingImage[];
  hint: string | null;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onFileInput: (event: ReactChangeEvent<HTMLInputElement>) => void;
  onRemove: (localId: string) => void;
  onRetry: (localId: string) => void;
}

export interface SessionComposerAgentProps {
  id: string;
  currentId: string;
  installed: readonly AgentInfo[];
  name: (agentId: string) => string;
  modes: readonly { id: string }[];
  effectiveMode: string;
  onSwitch: (value: string) => Promise<void>;
  onSwitchMode: (value: string) => Promise<void>;
}

export interface SessionComposerModelProps {
  groups: readonly ModelProviderGroup[];
  hiddenUnauthenticatedCount: number;
  providerId: string;
  model: ModelRefValue | null;
  effort: EffortLevel;
  onSelectProvider: (providerId: string) => void;
  onSelectModel: (ref: ModelRefValue) => void;
  onSelectEffort: (level: EffortLevel) => void;
}

export interface SessionComposerSendProps {
  blockedReason: string | null;
  readyCount: number;
  attachmentsBusy: boolean;
  onSend: () => void;
  onInterrupt: () => void;
  canSteer: boolean;
  hasQueuedPrompt: boolean;
}

export interface SessionComposerQueuedProps {
  prompts: readonly SessionQueuedPrompt[];
  error: string | null;
  client: DaemonClient | null;
  sessionId: string;
  previewUrls: Record<string, string>;
  onRemove(id: string): void;
  onRetry(): void;
}

export interface SessionComposerDragProps {
  active: boolean;
  onDragOver: (event: ReactDragEvent<HTMLDivElement>) => void;
  onDragLeave: (event: ReactDragEvent<HTMLDivElement>) => void;
  onDrop: (event: ReactDragEvent<HTMLDivElement>) => void;
}

export interface SessionComposerProps {
  t: Messages;
  toolbar: ToolbarState;
  /** Suggested next prompt shown as ghost placeholder when the input is empty. */
  suggestion: string | null;
  input: SessionComposerInputProps;
  slash: SessionComposerSlashProps;
  attachments: SessionComposerAttachmentProps;
  agent: SessionComposerAgentProps;
  model: SessionComposerModelProps;
  send: SessionComposerSendProps;
  drag: SessionComposerDragProps;
  queued: SessionComposerQueuedProps;
}

export function SessionComposer({
  t,
  toolbar,
  suggestion,
  input,
  slash,
  attachments,
  agent,
  model,
  send,
  drag,
  queued,
}: SessionComposerProps): ReactElement {
  const busy = toolbar.canInterrupt;
  const canQueueAttachments =
    send.readyCount > 0 && !send.attachmentsBusy;
  const queueSend =
    busy &&
    (canQueueAttachments ||
      (send.hasQueuedPrompt && input.value.trim().length > 0));
  const steerable =
    busy && !queueSend && send.canSteer && input.value.trim().length > 0;
  const interruptible = busy && !steerable && !queueSend;
  const sendDisabled =
    (input.value.trim().length === 0 && send.readyCount === 0 && suggestion === null) ||
    send.blockedReason !== null ||
    send.attachmentsBusy;

  return (
                      <div className="composer-wrap">
                        <div
                          className={drag.active ? 'composer is-dragging' : 'composer'}
                          data-testid="composer"
                          onDragOver={drag.onDragOver}
                          onDragLeave={drag.onDragLeave}
                          onDrop={drag.onDrop}
                        >
                          <input
                            ref={attachments.fileInputRef}
                            className="composer-file-input"
                            data-testid="image-file-input"
                            type="file"
                            accept="image/png,image/jpeg,image/gif,image/webp"
                            multiple
                            hidden
                            onChange={attachments.onFileInput}
                          />
                          <QueuedPrompts
                            prompts={queued.prompts}
                            error={queued.error}
                            client={queued.client}
                            sessionId={queued.sessionId}
                            previewUrls={queued.previewUrls}
                            t={t}
                            onRemove={queued.onRemove}
                            onRetry={queued.onRetry}
                          />
                          <PendingAttachments
                            images={attachments.images}
                            labels={{
                              retry: t.chat.attachments.retry ?? '',
                              remove: t.chat.attachments.remove ?? '',
                            }}
                            onRemove={attachments.onRemove}
                            onRetry={attachments.onRetry}
                          />
                          {attachments.hint !== null && (
                            <div
                              className="composer-attachment-hint"
                              data-testid="attachment-hint"
                            >
                              {attachments.hint}
                            </div>
                          )}
                          {slash.draft !== null && (
                            <CommandMenu
                              items={slash.items}
                              selected={slash.index}
                              status={slash.status}
                              {...(slash.code === undefined
                                ? {}
                                : { code: slash.code })}
                              {...(slash.detail === undefined
                                ? {}
                                : { detail: slash.detail })}
                              agentId={agent.currentId}
                              labels={t.chat.slash}
                              onSelect={slash.onSelect}
                              onHover={slash.onHover}
                              onRetry={slash.onRetry}
                            />
                          )}
                          <div className="composer-top">
                            <textarea
                              ref={input.textareaRef}
                              className={
                                suggestion === null
                                  ? 'composer-input'
                                  : 'composer-input has-suggestion'
                              }
                              data-testid="chat-input"
                              rows={1}
                              value={input.value}
                              placeholder={suggestion ?? t.chat.inputPlaceholder}
                              aria-autocomplete="list"
                              aria-expanded={slash.draft !== null}
                              aria-controls={
                                slash.draft !== null ? 'slash-command-menu' : undefined
                              }
                              aria-activedescendant={
                                slash.draft !== null && slash.items.length > 0
                                  ? `slash-command-option-${slash.index}`
                                  : undefined
                              }
                              onChange={input.onChange}
                              onCompositionStart={input.onCompositionStart}
                              onCompositionEnd={input.onCompositionEnd}
                              onBlur={input.onBlur}
                              onPaste={input.onPaste}
                              onKeyDown={input.onKeyDown}
                            />
                          </div>
                          <div className="composer-row">
                            <span className="pill pill-agent">
                              <AgentMark agentId={agent.currentId} size="sm" />
                              <select
                                className="pill-select"
                                data-testid="agent-select"
                                aria-label="Agent"
                                title={agent.name(agent.id)}
                                value={agent.id}
                                disabled={toolbar.agentDisabled}
                                onChange={(event) => void agent.onSwitch(event.target.value)}
                              >
                                {agent.id.length > 0 &&
                                  agent.installed.every((entry) => entry.id !== agent.id) && (
                                    <option value={agent.id} disabled>
                                      {agent.name(agent.id)}{t.desktop.sessions.notInstalledSuffix}
                                    </option>
                                  )}
                                {agent.installed.map((entry) => (
                                  <option key={entry.id} value={entry.id}>
                                    {entry.name}
                                  </option>
                                ))}
                              </select>
                            </span>
                            <span className="pill pill-fixed">
                              <Icon name="sliders" />
                              <select
                                className="pill-select"
                                data-testid="mode-select"
                                aria-label={t.desktop.sessions.modeAria}
                                title={
                                  agent.modes.length === 0
                                    ? t.chat.modeUnsupported
                                    : agent.effectiveMode
                                }
                                value={agent.effectiveMode}
                                disabled={toolbar.modeDisabled || agent.modes.length === 0}
                                onChange={(event) => void agent.onSwitchMode(event.target.value)}
                              >
                                {agent.modes.length === 0 && (
                                  <option value="">{t.chat.modeUnsupported}</option>
                                )}
                                {agent.modes.map((option) => (
                                  <option key={option.id} value={option.id}>
                                    {option.id}
                                  </option>
                                ))}
                              </select>
                            </span>
                            <ModelTreePicker
                              groups={model.groups}
                              hiddenUnauthenticatedCount={model.hiddenUnauthenticatedCount}
                              providerId={model.providerId}
                              model={model.model}
                              effort={model.effort}
                              modelDisabled={toolbar.modelDisabled}
                              effortDisabled={toolbar.effortDisabled}
                              onSelectProvider={model.onSelectProvider}
                              onSelectModel={model.onSelectModel}
                              onSelectEffort={model.onSelectEffort}
                            />
                            <span className="composer-hint">
                              <span className="kbd">⇧</span>
                              <span className="kbd">↵</span>
                              {t.desktop.sessions.shiftEnterHint}
                            </span>
                            <button
                              type="button"
                              className="composer-attach"
                              data-testid="attach-image"
                              aria-label={t.chat.attachments.add}
                              title={t.chat.attachments.add}
                              disabled={attachments.images.length >= MAX_PENDING_IMAGES}
                              onClick={() => attachments.fileInputRef.current?.click()}
                            >
                              <Icon name="plus" />
                            </button>
                            <button
                              type="button"
                              className="send-btn"
                              data-testid={interruptible ? 'interrupt' : 'send'}
                              aria-label={
                                interruptible ? t.chat.interrupt : t.chat.send
                              }
                              title={
                                interruptible
                                  ? t.chat.interrupt
                                  : busy
                                    ? t.chat.send
                                    : send.blockedReason ?? undefined
                              }
                              disabled={
                                queueSend
                                  ? send.attachmentsBusy
                                  : !busy && sendDisabled
                              }
                              onClick={
                                interruptible ? send.onInterrupt : send.onSend
                              }
                            >
                              <Icon name={interruptible ? 'stop' : 'send'} />
                            </button>
                          </div>
                        </div>
                      </div>
  );
}
