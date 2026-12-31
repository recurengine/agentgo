import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Pressable, Text, View } from 'react-native';
import type {
  LiveTurnUsage,
  RawTranscriptItem,
  ReasoningItem,
  ToolCallItem,
  TranscriptAttachment,
  TranscriptItem,
  TurnSummary,
  UserTranscriptItem,
} from '@agentgo/core/transcript';
import { LOCAL_COMMAND_PREVIEW_LINES, currentRunningStatus, displayPath, fillTemplate, formatDuration, formatTokenCount, itemStatusLabel, localCommandOutputForDisplay, parseTodoList, runningStatusMeta, summaryText, toolActivityTitle, toolCallPreviewView, toolCallView, userPromptView } from '@agentgo/core/transcript';
import { formatFileSize } from '@agentgo/core/files';
import { prettyJson } from '@agentgo/core/json';
import { formatDateTime, type Messages } from '@agentgo/i18n';
import { useLanguage, useMessages } from '../../ui/i18n.js';
import { LongText } from '../../ui/LongText.js';
import { useTheme } from '../../ui/theme.js';
import { MarkdownView, type MarkdownImageRenderer } from './Markdown.js';
import { TodoBlock } from './TodoBlock.js';
import { useItemExpansion, useItemFlag } from './transcript-expansion.js';

function diffPrefix(kind: string): string {
  if (kind === 'add') return '+ ';
  if (kind === 'del') return '- ';
  if (kind === 'context') return '  ';
  return '';
}

// U+23FA (⏺) has Emoji_Presentation=Yes, so Android/iOS paint it with the color
// emoji font (orange rounded square) instead of the desktop-style muted dot.
// Draw the dot so it no longer depends on font fallback.
export function MarkerDot() {
  const { styles } = useTheme();
  return (
    <View style={styles.transcriptMarkerDotBox}>
      <View style={styles.transcriptMarkerDot} />
    </View>
  );
}

function Section({
  label,
  first,
  children,
}: {
  label: string;
  first?: boolean;
  children: ReactNode;
}) {
  const { styles } = useTheme();
  return (
    <View style={[styles.transcriptSection, first === true ? styles.transcriptSectionFirst : null]}>
      <Text style={styles.transcriptSectionLabel}>{label}</Text>
      {children}
    </View>
  );
}

export const ToolBlock = memo(function ToolBlock({
  item,
  turnStatus,
}: {
  item: ToolCallItem;
  turnStatus?: TurnSummary['status'] | undefined;
}) {
  const { styles } = useTheme();
  const m = useMessages();
  const { expanded, toggle } = useItemExpansion(item.id);
  const oversizedDiff = useItemFlag(item.id, 'diff');
  const preview = useMemo(
    () => toolCallPreviewView(item, turnStatus, { columns: 40 }),
    [item, turnStatus],
  );
  const full = useMemo(
    () => (expanded ? toolCallView(item, turnStatus, { columns: 40 }) : null),
    [expanded, item, turnStatus],
  );
  const summary = summaryText(preview.summary, m.chat);
  const label = itemStatusLabel(preview.status, m.chat);
  const isError = preview.status === 'failed' || preview.isError;
  const running = preview.status === 'inProgress';
  const outputText =
    full === null
      ? undefined
      : full.fullText ?? (item.result === undefined ? undefined : prettyJson(item.result));
  const moreLabel =
    preview.previewLines.length > 0 && preview.hiddenLineCount > 0
      ? fillTemplate(m.chat.moreLines, { n: preview.hiddenLineCount })
      : m.chat.expand;
  const activityTitle = toolActivityTitle(preview, m.chat);

  return (
    <View style={styles.transcriptTool}>
      {running ? (
        <View style={styles.transcriptToolActivity}>
          <Pressable
            style={styles.transcriptActivityHead}
            testID={`tool-${item.id}`}
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            onPress={toggle}
          >
            <Text style={styles.transcriptActivityTitle}>{activityTitle}</Text>
          </Pressable>
          {preview.command !== undefined && (
            <View
              style={styles.transcriptActivityCommand}
              testID={`tool-command-${item.id}`}
            >
              <Text style={styles.transcriptActivityCommandPrefix}>{'└ $ '}</Text>
              <Text
                style={styles.transcriptActivityCommandText}
                numberOfLines={1}
                ellipsizeMode="tail"
              >
                {preview.command}
              </Text>
            </View>
          )}
        </View>
      ) : (
        <>
      <View style={styles.transcriptToolHeadRow}>
        <MarkerDot />
        <Pressable
          style={styles.transcriptToolHead}
          testID={`tool-${item.id}`}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={toggle}
        >
          <View style={styles.transcriptToolTitleRow}>
            <Text style={styles.transcriptToolName}>{preview.name}</Text>
            {preview.detail !== undefined && (
              <Text style={styles.transcriptToolDetail} numberOfLines={1}>
                ({preview.detail})
              </Text>
            )}
            <View style={styles.transcriptToolStats}>
              {preview.additions !== undefined && (
                <Text style={styles.transcriptStatAdd}>+{preview.additions}</Text>
              )}
              {preview.removals !== undefined && (
                <Text style={styles.transcriptStatDel}>−{preview.removals}</Text>
              )}
              {label !== undefined && (
                <Text style={isError ? styles.transcriptStatusError : styles.transcriptStatus}>
                  {label}
                </Text>
              )}
              <Text style={styles.transcriptCaret}>{expanded ? '▾' : '▸'}</Text>
            </View>
          </View>
        </Pressable>
      </View>

      {!expanded && (
        <View style={styles.transcriptResultRow}>
          <Text style={styles.transcriptBranch}>⎿</Text>
          <View style={styles.transcriptResultBody}>
            {summary !== undefined && (
              <Text
                style={[
                  styles.transcriptResultText,
                  isError ? styles.transcriptResultError : null,
                ]}
              >
                {summary}
              </Text>
            )}
            {preview.previewLines.map((line, index) => (
              <Text
                key={index}
                style={[
                  line.kind === 'text'
                    ? styles.transcriptResultText
                    : styles.transcriptDiffLine,
                  line.kind === 'add' ? styles.transcriptDiffAdd : null,
                  line.kind === 'del' ? styles.transcriptDiffDel : null,
                  line.kind === 'hunk' || line.kind === 'meta'
                    ? styles.transcriptDiffMeta
                    : null,
                ]}
              >
                {line.kind === 'text' ? '' : diffPrefix(line.kind)}
                {line.text}
              </Text>
            ))}
            {summary === undefined && preview.previewLines.length === 0 && (
              <Text
                style={[
                  styles.transcriptResultText,
                  isError ? styles.transcriptResultError : null,
                ]}
              >
                {label ?? m.chat.completed}
              </Text>
            )}
            {preview.hasDetails && (
              <Pressable testID={`tool-more-${item.id}`} onPress={toggle}>
                <Text style={styles.transcriptMore}>{moreLabel}</Text>
              </Pressable>
            )}
          </View>
        </View>
      )}

        </>
      )}

      {full !== null && (
        <View style={styles.transcriptDetails}>
          {full.diffFiles.length > 0 && (
            <Section label={m.chat.diff} first>
              {full.diffOversized === true && !oversizedDiff.value ? (
                <View testID={`tool-diff-gate-${item.id}`}>
                  <Text style={styles.transcriptDiffNotice}>
                    {fillTemplate(m.chat.diffHidden, { n: full.diffHiddenLineCount ?? 0 })}
                  </Text>
                  <Pressable
                    testID={`diff-show-all-${item.id}`}
                    accessibilityRole="button"
                    onPress={() => oversizedDiff.setValue(true)}
                  >
                    <Text style={styles.transcriptMore}>{m.chat.diffShowAll}</Text>
                  </Pressable>
                </View>
              ) : (
                <View testID={`tool-diff-${item.id}`}>
                  {full.diffFiles.map((file, fileIndex) => (
                    <View key={fileIndex}>
                      {file.path !== undefined && (
                        <View style={styles.transcriptToolStats}>
                          <Text style={styles.transcriptToolName}>{displayPath(file.path)}</Text>
                          <Text style={styles.transcriptStatAdd}>+{file.additions}</Text>
                          <Text style={styles.transcriptStatDel}>−{file.removals}</Text>
                        </View>
                      )}
                      {file.lines.map((line, lineIndex) => (
                        <Text
                          key={lineIndex}
                          style={[
                            styles.transcriptDiffLine,
                            line.kind === 'add' ? styles.transcriptDiffAdd : null,
                            line.kind === 'del' ? styles.transcriptDiffDel : null,
                            line.kind === 'hunk' || line.kind === 'meta'
                              ? styles.transcriptDiffMeta
                              : null,
                          ]}
                        >
                          {diffPrefix(line.kind)}
                          {line.text}
                        </Text>
                      ))}
                    </View>
                  ))}
                </View>
              )}
            </Section>
          )}
          {full.subagent !== undefined && (
            <>
              {full.subagent.prompt !== undefined && (
                <Section label={m.chat.subagentPrompt} first={full.diffFiles.length === 0}>
                  <LongText
                    style={styles.transcriptPre}
                    testID={`tool-subagent-prompt-${item.id}`}
                    text={full.subagent.prompt}
                  />
                </Section>
              )}
              {full.subagent.messages.length > 0 && (
                <Section
                  label={m.chat.subagentActivity}
                  first={full.diffFiles.length === 0 && full.subagent.prompt === undefined}
                >
                  <View testID={`tool-subagent-activity-${item.id}`}>
                    {full.subagent.messages.map((message) => (
                      <LongText
                        key={message.id}
                        style={
                          message.type === 'thinking'
                            ? styles.transcriptSubagentThinking
                            : styles.transcriptPre
                        }
                        text={message.text}
                      />
                    ))}
                  </View>
                </Section>
              )}
              {full.subagent.resultText !== undefined && (
                <Section
                  label={m.chat.subagentResult}
                  first={
                    full.diffFiles.length === 0 &&
                    full.subagent.prompt === undefined &&
                    full.subagent.messages.length === 0
                  }
                >
                  <LongText
                    style={styles.transcriptPre}
                    testID={`tool-subagent-result-${item.id}`}
                    text={full.subagent.resultText}
                  />
                </Section>
              )}
            </>
          )}
          {full.subagent === undefined && outputText !== undefined && outputText.length > 0 && (
            <Section label={m.chat.output} first={full.diffFiles.length === 0}>
              <LongText style={styles.transcriptPre} testID="tool-output" text={outputText} />
            </Section>
          )}
          {full.inputText.length > 0 && (
            <Section label={m.chat.input}>
              <LongText style={styles.transcriptPre} testID="tool-input" text={full.inputText} />
            </Section>
          )}
          {full.exitCode !== undefined && (
            <Section label={m.chat.exitCode}>
              <LongText
                style={styles.transcriptPre}
                testID="tool-exit-code"
                text={String(full.exitCode)}
              />
            </Section>
          )}
          {full.rawText !== undefined && (
            <Section label={m.chat.raw}>
              <LongText style={styles.transcriptPre} testID="tool-raw" text={full.rawText} />
            </Section>
          )}
        </View>
      )}
    </View>
  );
});

function ThinkingBlockImpl({ item }: { item: ReasoningItem }) {
  const { styles } = useTheme();
  const m = useMessages();
  const { expanded, toggle } = useItemExpansion(item.id);
  const text = item.text ?? item.content.join('\n');
  return (
    <View style={styles.transcriptRow}>
      <Text style={styles.transcriptMarker}>✻</Text>
      <View style={styles.transcriptContent}>
        <Pressable
          style={styles.transcriptThinkingHead}
          testID={`thinking-${item.id}`}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={toggle}
        >
          <Text style={styles.transcriptThinkingHeadText}>{m.chat.thinking}</Text>
          <Text style={styles.transcriptCaret}>{expanded ? '▾' : '▸'}</Text>
        </Pressable>
        {expanded && (
          <View style={styles.transcriptThinkingBody}>
            {item.summary.length > 0 && (
              <Section label={m.chat.summary} first>
                <LongText style={styles.transcriptPre} text={item.summary.join('\n')} />
              </Section>
            )}
            {item.content.length > 0 && (
              <Section label={m.chat.content} first={item.summary.length === 0}>
                <LongText style={styles.transcriptPre} text={item.content.join('\n')} />
              </Section>
            )}
            {item.text !== undefined && item.text.length > 0 && (
              <Section label={m.chat.thinking}>
                <LongText style={styles.transcriptPre} text={item.text} />
              </Section>
            )}
            {text.length === 0 && item.encrypted === undefined && (
              <Section label={m.chat.thinking} first>
                <LongText style={styles.transcriptPre} text={m.chat.encrypted} />
              </Section>
            )}
            {item.signature !== undefined && (
              <Section label={m.chat.signature}>
                <LongText
                  style={styles.transcriptPre}
                  testID="thinking-signature"
                  text={item.signature}
                />
              </Section>
            )}
            {item.encrypted !== undefined && (
              <Section label={m.chat.encrypted}>
                <LongText
                  style={styles.transcriptPre}
                  testID="thinking-encrypted"
                  text={item.encrypted}
                />
              </Section>
            )}
            {item.raw !== undefined && (
              <Section label={m.chat.raw}>
                <LongText style={styles.transcriptPre} text={prettyJson(item.raw)} />
              </Section>
            )}
          </View>
        )}
      </View>
    </View>
  );
}

function RawBlockImpl({ item }: { item: RawTranscriptItem }) {
  const { styles } = useTheme();
  const m = useMessages();
  const { expanded, toggle } = useItemExpansion(item.id);
  return (
    <View style={styles.transcriptRow}>
      <MarkerDot />
      <View style={styles.transcriptContent}>
        <Pressable
          style={styles.transcriptThinkingHead}
          testID={`raw-${item.id ?? 'item'}`}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={toggle}
        >
          <Text style={styles.transcriptThinkingHeadText}>{m.chat.raw}</Text>
          {item.itemType !== undefined && (
            <Text style={styles.transcriptRawType}>{item.itemType}</Text>
          )}
          <Text style={styles.transcriptCaret}>{expanded ? '▾' : '▸'}</Text>
        </Pressable>
        {expanded && (
          <LongText style={styles.transcriptPre} text={prettyJson(item.item)} />
        )}
      </View>
    </View>
  );
}

function TurnSummaryLineImpl({ summary }: { summary: TurnSummary }) {
  const { styles } = useTheme();
  const m = useMessages();
  const parts: string[] = [];
  if (summary.duration !== undefined) {
    parts.push(
      fillTemplate(m.chat.workedFor, { duration: formatDuration(summary.duration) }),
    );
  }
  if (summary.totalTokens !== undefined) {
    parts.push(fillTemplate(m.chat.tokens, { tokens: formatTokenCount(summary.totalTokens) }));
  }
  if (parts.length === 0) return null;
  return (
    <View style={styles.transcriptTurnSummary} testID={`turn-summary-${summary.turnId}`}>
      <Text style={styles.transcriptMarker}>✻</Text>
      <Text style={styles.transcriptTurnSummaryText}>{parts.join(' · ')}</Text>
    </View>
  );
}

const SPINNER_FRAMES = ['✻', '✶', '✳', '✢', '·', '✢', '✳', '✶', '✻', '✽'] as const;
const SPINNER_FRAME_MS = 120;

function useReduceMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let active = true;
    try {
      const initial = AccessibilityInfo.isReduceMotionEnabled?.();
      if (initial !== undefined && typeof initial.then === 'function') {
        initial
          .then((enabled) => {
            if (active) setReduced(enabled === true);
          })
          .catch(() => undefined);
      }
      const subscription = AccessibilityInfo.addEventListener?.(
        'reduceMotionChanged',
        (enabled: boolean) => setReduced(enabled),
      );
      return () => {
        active = false;
        subscription?.remove?.();
      };
    } catch {
      return undefined;
    }
  }, []);
  return reduced;
}

function useSpinnerFrame(): string {
  const reduced = useReduceMotion();
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (reduced) {
      setFrame(0);
      return;
    }
    const timer = setInterval(
      () => setFrame((current) => (current + 1) % SPINNER_FRAMES.length),
      SPINNER_FRAME_MS,
    );
    return () => clearInterval(timer);
  }, [reduced]);
  return SPINNER_FRAMES[frame] ?? SPINNER_FRAMES[0];
}

function useElapsed(startedAt: number | null): number | undefined {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [startedAt]);
  return startedAt === null ? undefined : Math.max(0, now - startedAt);
}

function RunningLineImpl({
  items,
  activeTurnId,
  streamingId,
  activeTurnStartedAt,
  liveUsage,
  labels,
}: {
  items: readonly TranscriptItem[];
  activeTurnId: string | null;
  streamingId: string | null;
  activeTurnStartedAt: number | null;
  liveUsage: LiveTurnUsage | null;
  labels: Messages['chat'];
}) {
  const { styles } = useTheme();
  const elapsed = useElapsed(activeTurnStartedAt);
  const frame = useSpinnerFrame();
  const status = currentRunningStatus(items, activeTurnId, streamingId);
  const outputTokens =
    liveUsage !== null && liveUsage.turnId === activeTurnId
      ? liveUsage.outputTokens
      : undefined;
  const meta = runningStatusMeta(
    status,
    {
      ...(elapsed === undefined ? {} : { elapsed }),
      ...(outputTokens === undefined ? {} : { outputTokens }),
    },
    labels,
  );
  return (
    <View style={styles.transcriptRunning} testID="running-line">
      <Text style={styles.transcriptRunningStar} accessibilityElementsHidden testID="running-line-star">
        {frame}
      </Text>
      <View style={styles.transcriptRunningHead}>
        <Text style={styles.transcriptRunningText} numberOfLines={1}>
          {labels.runningStatusLabel}
        </Text>
        {meta !== undefined && (
          <Text style={styles.transcriptRunningMeta} numberOfLines={1}>
            {`(${meta})`}
          </Text>
        )}
      </View>
    </View>
  );
}

function LocalCommandBubble({ item }: { item: UserTranscriptItem }) {
  const { styles } = useTheme();
  const m = useMessages();
  const language = useLanguage();
  const { expanded, toggle } = useItemExpansion(item.id);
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
    <View style={[styles.chatRow, styles.chatRowUser]}>
      <View style={styles.chatLocalCommandBubble} testID="local-command">
        <View style={styles.chatLocalCommandHead}>
          <Text style={styles.chatLocalCommandTag}>{m.chat.localCommand}</Text>
          <Text style={styles.chatLocalCommandName}>{item.text}</Text>
        </View>
        {command?.message !== undefined && (
          <Text style={styles.chatLocalCommandDesc}>{command.message}</Text>
        )}
        {output !== undefined && (
          <View style={styles.chatLocalCommandOutput}>
            <View style={styles.chatLocalCommandOutputHead}>
              <Text style={styles.chatLocalCommandOutputLabel}>{m.chat.output}</Text>
              {canExpand && (
                <Pressable
                  testID="local-command-toggle"
                  accessibilityRole="button"
                  accessibilityState={{ expanded }}
                  onPress={toggle}
                >
                  <Text style={styles.chatLocalCommandToggle}>
                    {expanded ? `▾ ${m.chat.collapse}` : `▸ ${m.chat.expand}`}
                  </Text>
                </Pressable>
              )}
            </View>
            <Text style={styles.chatLocalCommandOutputText}>{preview}</Text>
          </View>
        )}
        {item.contextDeferred !== undefined && (
          <Text style={styles.chatContextDeferred} testID="context-deferred">
            {m.chat.contextDeferredHint}
          </Text>
        )}
      </View>
    </View>
  );
}

function TranscriptItemViewImpl({
  item,
  turnStatus,
  renderAttachments,
  renderImage,
  onOpenLocalPath,
  onOpenLocalServiceUrl,
}: {
  item: TranscriptItem;
  turnStatus?: TurnSummary['status'] | undefined;
  renderAttachments?: (attachments: TranscriptAttachment[]) => ReactNode;
  renderImage?: MarkdownImageRenderer | undefined;
  onOpenLocalPath?: ((path: string) => void) | undefined;
  onOpenLocalServiceUrl?: ((url: string) => void) | undefined;
}) {
  const { styles, colors } = useTheme();
  const m = useMessages();
  switch (item.type) {
    case 'user': {
      if (item.localCommand !== undefined) {
        return <LocalCommandBubble item={item} />;
      }
      const prompt = userPromptView(item.text);
      return (
        <View style={[styles.chatRow, styles.chatRowUser]}>
          <View style={styles.chatBubbleUser}>
            {renderAttachments !== undefined &&
              item.attachments !== undefined &&
              item.attachments.length > 0 &&
              renderAttachments(item.attachments)}
            {item.text.length > 0 && (
              <Text style={styles.chatText} selectable>
                {prompt.head}
                {prompt.truncated && (
                  <>
                    {'\n'}
                    <Text style={styles.transcriptPromptHidden} testID="user-prompt-hidden">
                      {fillTemplate(m.chat.promptHidden, {
                        lines: prompt.hiddenLines ?? 0,
                        size: formatFileSize(prompt.hiddenBytes ?? 0),
                      })}
                    </Text>
                    {'\n'}
                    {prompt.tail}
                  </>
                )}
              </Text>
            )}
            {item.steered === true && (
              <Text style={styles.chatSteeredTag} testID="steered-tag">
                {m.chat.steeredTag}
              </Text>
            )}
            {item.contextDeferred !== undefined && (
              <Text style={styles.chatContextDeferred} testID="context-deferred">
                {m.chat.contextDeferredHint}
              </Text>
            )}
          </View>
        </View>
      );
    }
    case 'agentMessage':
      return (
        <View style={styles.transcriptRow}>
          <MarkerDot />
          <View style={styles.transcriptContent}>
            <MarkdownView
              text={item.text}
              streaming={item.status === 'inProgress'}
              renderImage={renderImage}
              onOpenLocalPath={onOpenLocalPath}
              onOpenLocalServiceUrl={onOpenLocalServiceUrl}
            />
          </View>
        </View>
      );
    case 'toolCall': {
      const todo = parseTodoList(item);
      return todo !== undefined ? (
        <TodoBlock item={item} todo={todo} />
      ) : (
        <ToolBlock item={item} turnStatus={turnStatus} />
      );
    }
    case 'reasoning':
      return <ThinkingBlock item={item} />;
    case 'raw':
      return <RawBlock item={item} />;
    case 'agentSwitch':
      return (
        <View style={styles.dividerNote}>
          <View style={styles.dividerLine} />
          <Text style={styles.dividerText}>
            {m.chat.agentSwitched} {item.agentId} · {m.chat.historyKept}
          </Text>
          <View style={styles.dividerLine} />
        </View>
      );
    case 'modelSwitch':
      return (
        <View style={styles.dividerNote} testID="model-switch">
          <View style={styles.dividerLine} />
          <Text style={styles.dividerText}>
            {fillTemplate(m.chat.modelAdjusted, { id: item.model.modelId })}
          </Text>
          <View style={styles.dividerLine} />
        </View>
      );
    case 'turnStatus':
      return (
        <View style={styles.transcriptTurnStatus} testID={`turn-status-${item.turnId}`}>
          <Text style={[styles.transcriptMarker, { color: item.status === 'failed' ? colors.danger : colors.muted }]}>
            ✻
          </Text>
          <Text
            style={[
              styles.transcriptTurnStatusText,
              item.status === 'failed' ? styles.transcriptTurnStatusError : null,
            ]}
          >
            {item.status === 'failed' ? m.chat.failed : m.chat.canceled} ·{' '}
            {item.message ?? item.status}
          </Text>
        </View>
      );
    default:
      return null;
  }
}

const ThinkingBlock = memo(ThinkingBlockImpl);
const RawBlock = memo(RawBlockImpl);
export const TurnSummaryLine = memo(TurnSummaryLineImpl);
export const RunningLine = memo(RunningLineImpl);
export const TranscriptItemView = memo(TranscriptItemViewImpl);
