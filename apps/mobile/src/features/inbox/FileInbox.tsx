import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Storage from 'expo-sqlite/kv-store';
import { MAX_ATTACHMENTS_PER_TURN, normalizeImageMime } from '@agentgo/core/attachments';
import { formatFileSize } from '@agentgo/core/files';
import { isCommandShapedText } from '@agentgo/core/agent-command';
import type { MobileAgent, MobileSession } from '@agentgo/core/mobile';
import { useSharedRelay } from '../../platform/relay-provider.js';
import { listAllSessions } from '../../platform/session-sync.js';
import type { MobileComputer } from '../../platform/storage.js';
import { useMessages } from '../../ui/i18n.js';
import { NavIcon, type IconName } from '../../ui/icons.js';
import { useTheme } from '../../ui/theme.js';
import { useAiSharing } from '../privacy/AiSharing.js';
import { submitTask } from './file-tasks.js';
import { useFileInbox } from './use-file-inbox.js';

interface Props {
  scope: string;
  visible: boolean;
  setVisible(visible: boolean): void;
  onCount(count: number): void;
  computers: MobileComputer[];
  computer: MobileComputer | null;
  selectComputer(computer: MobileComputer): Promise<void>;
  onSent(session: MobileSession): Promise<void>;
}

type Picker = 'computer' | 'agent' | 'session';

export function FileInbox(props: Props) {
  const { scope, visible, setVisible, onCount, computer, computers } = props;
  const inbox = useFileInbox(scope, visible, () => setVisible(true));
  const { queue, task, error, setError } = inbox;
  const { colors } = useTheme();
  const m = useMessages();
  const copy = m.mobile.fileInbox;
  const { authorize } = useAiSharing();
  const relay = useSharedRelay();
  const online = !!computer && !!relay?.ready && relay.desktopStatus !== 'offline';
  const [picker, setPicker] = useState<Picker | null>(null);
  const [agents, setAgents] = useState<MobileAgent[]>([]);
  const [agentId, setAgentId] = useState('');
  const agent = agents.find((item) => item.id === agentId);
  const [sessions, setSessions] = useState<MobileSession[]>([]);
  const [session, setSession] = useState<MobileSession | null>(null);
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const sending = useRef(false);
  const alive = useRef(true);
  const currentComputer = useRef(computer?.id);
  currentComputer.current = computer?.id;
  const preference = scope + '/agent/' + (computer?.id ?? '');
  const request = relay?.request;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => onCount(queue.length), [queue.length, onCount]);
  useEffect(() => {
    setSession(null);
    setPicker(null);
  }, [computer?.id, task?.id, visible]);
  useEffect(() => {
    setAgents([]);
    setSessions([]);
    setLoading(false);
    if (!visible || !online || !request) return;
    let live = true;
    setLoading(true);
    void request<{ agents?: MobileAgent[] }>('list_agents', {})
      .then((result) => {
        if (!live) return;
        const installed = (result.agents ?? []).filter((item) => item.installed);
        const last = Storage.getItemSync(preference);
        setAgents(installed);
        setAgentId(
          (
            installed.find((a) => a.id === last) ??
            installed.find((a) => a.isDefault) ??
            installed[0]
          )?.id ?? '',
        );
      })
      .catch(() => {
        if (live) setError(m.mobile.sessions.loadFailed);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [visible, online, preference, request, retry, m, setError]);

  useEffect(() => {
    if (!online || !request || picker !== 'session') return;
    let live = true;
    setLoading(true);
    void listAllSessions({ request })
      .then((items) => {
        if (live) setSessions(items.filter((item) => item.status !== 'ended'));
      })
      .catch(() => {
        if (live) setError(m.mobile.sessions.loadFailed);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
      setLoading(false);
    };
  }, [picker, online, request, retry, m, setError]);

  if (!visible) return null;
  const close = () => {
    if (sending.current) return;
    setError('');
    setVisible(false);
  };
  const back = () => (picker ? setPicker(null) : close());
  const disabled = !online || busy || !task?.input.trim() || (!agent && !session);
  const send = async () => {
    if (disabled || !task || !relay || sending.current) return;
    if (isCommandShapedText(task.input.trim())) {
      setError(copy.commandConflict);
      return;
    }
    const active = () => alive.current && currentComputer.current === computer?.id;
    sending.current = true;
    setBusy(true);
    setError('');
    setProgress(0);
    try {
      const target = await submitTask({
        task,
        relay,
        authorize,
        copy,
        active,
        progress: setProgress,
        destination: session ? { session } : { agentId },
      });
      if (!active()) return;
      inbox.remove(task);
      if (!session) void Storage.setItemAsync(preference, agentId).catch(() => {});
      setVisible(false);
      await props.onSent(target);
    } catch (cause) {
      if (active()) setError(cause instanceof Error && cause.message ? cause.message : copy.failed);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const option = (
    title: string,
    id: string,
    selected: boolean,
    action: () => void,
    detail?: string,
    blocked = false,
  ) => (
    <Pressable
      key={id}
      testID={'inbox-option-' + id}
      accessibilityRole="button"
      disabled={blocked}
      onPress={() => {
        setPicker(null);
        setError('');
        action();
      }}
      style={[
        s.row,
        {
          backgroundColor: selected ? colors.accentSoft : colors.surface,
          opacity: blocked ? 0.5 : 1,
        },
      ]}
    >
      <View style={s.flex}>
        <Text numberOfLines={2} style={{ color: colors.text }}>
          {title}
        </Text>
        {!!detail && <Text style={[s.hint, { color: colors.text2 }]}>{detail}</Text>}
      </View>
      {selected && <NavIcon name="check" color={colors.accent} />}
    </Pressable>
  );
  const row = (key: Picker, icon: IconName, label: string, value: string) => (
    <Pressable
      testID={'inbox-' + key}
      accessibilityRole="button"
      disabled={busy}
      onPress={() => setPicker(key)}
      style={[s.row, { backgroundColor: colors.surface }]}
    >
      <NavIcon name={icon} color={colors.text2} />
      <Text style={{ color: colors.text }}>{label}</Text>
      <Text numberOfLines={1} style={[s.flex, { textAlign: 'right', color: colors.text2 }]}>
        {value}
      </Text>
      <NavIcon name="chevron-right" color={colors.muted} size={16} />
    </Pressable>
  );
  const title =
    picker === 'computer'
      ? copy.computer
      : picker === 'agent'
        ? 'Agent'
        : picker === 'session'
          ? copy.session
          : copy.title;
  return (
    <Modal visible animationType="slide" onRequestClose={back}>
      <SafeAreaView style={[s.flex, { backgroundColor: colors.bg }]}>
        <KeyboardAvoidingView
          style={s.flex}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={s.header}>
            <Pressable
              testID="inbox-close"
              accessibilityRole="button"
              disabled={busy}
              accessibilityLabel={picker ? m.common.cancel : copy.later}
              onPress={back}
              hitSlop={10}
            >
              <NavIcon name={picker ? 'chevron-left' : 'x'} color={colors.text2} size={22} />
            </Pressable>
            <Text style={[s.title, { color: colors.text }]}>{title}</Text>
            <View style={{ width: 22 }} />
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.body}>
            {picker === 'computer' ? (
              computers.map((item) =>
                option(item.name, item.id, item.id === computer?.id, () => {
                  if (item.id !== computer?.id)
                    void props.selectComputer(item).catch(() => setError(copy.failed));
                }),
              )
            ) : picker === 'agent' ? (
              agents.map((item) =>
                option(item.name, item.id, item.id === agentId, () => setAgentId(item.id)),
              )
            ) : picker === 'session' ? (
              <>
                {option(copy.newTask, 'new', session === null, () => setSession(null))}
                <Text style={[s.hint, { color: colors.muted }]}>{copy.existing}</Text>
                {!loading && !sessions.length && (
                  <Text style={{ color: colors.text2 }}>{copy.none}</Text>
                )}
                {sessions.map((item) =>
                  option(
                    item.title || item.id.slice(0, 8),
                    item.id,
                    item.id === session?.id,
                    () => setSession(item),
                    item.status === 'completed' ? item.agentId : copy.busy,
                    item.status !== 'completed',
                  ),
                )}
              </>
            ) : (
              <>
                {queue.length > 1 && (
                  <Pressable
                    testID="inbox-next"
                    disabled={busy}
                    style={s.inline}
                    onPress={() => {
                      const index = queue.findIndex((item) => item.id === task?.id);
                      inbox.setSelected(queue[(index + 1) % queue.length]!.id);
                      setError('');
                    }}
                  >
                    <Text style={{ color: colors.accent }}>
                      {copy.next} · {queue.length} {copy.queued}
                    </Text>
                    <NavIcon name="arrow-right" color={colors.accent} size={16} />
                  </Pressable>
                )}
                {task?.files.map((file) => (
                  <View key={file.uri} style={[s.row, { backgroundColor: colors.surface }]}>
                    <View style={[s.file, { backgroundColor: colors.accentSoft }]}>
                      <NavIcon
                        name={normalizeImageMime(file.mimeType) ? 'image' : 'file-text'}
                        color={colors.accent}
                      />
                    </View>
                    <View style={s.flex}>
                      <Text numberOfLines={1} ellipsizeMode="middle" style={{ color: colors.text }}>
                        {file.name}
                      </Text>
                      <Text style={[s.hint, { color: colors.muted }]}>
                        {formatFileSize(file.size)}
                      </Text>
                    </View>
                    <Pressable
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel={copy.remove}
                      hitSlop={10}
                      onPress={() => inbox.remove(task, [file])}
                    >
                      <NavIcon name="x" size={17} color={colors.text2} />
                    </Pressable>
                  </View>
                ))}
                {(!task || task.files.length < MAX_ATTACHMENTS_PER_TURN) && (
                  <Pressable
                    testID="inbox-add"
                    disabled={busy}
                    onPress={() => void inbox.add()}
                    style={[s.inline, { paddingVertical: 8 }]}
                  >
                    <NavIcon name="paperclip" color={colors.accent} size={16} />
                    <Text style={{ color: colors.accent }}>{copy.choose}</Text>
                  </Pressable>
                )}
                {!task && (
                  <Text style={[s.hint, { color: colors.text2 }]}>
                    {copy.unsupported}
                    {'\n'}
                    {copy.limits}
                  </Text>
                )}
                {task && (
                  <>
                    <TextInput
                      testID="inbox-input"
                      value={task.input}
                      multiline
                      editable={!busy}
                      placeholder={copy.placeholder}
                      placeholderTextColor={colors.muted}
                      style={[
                        s.input,
                        {
                          color: colors.text,
                          backgroundColor: colors.surface,
                          borderColor: colors.border,
                        },
                      ]}
                      onChangeText={(input) => inbox.replace({ ...task, input })}
                    />
                    <View style={[s.inline, { marginBottom: 10, flexWrap: 'wrap' }]}>
                      {[copy.summary, copy.extract, copy.translate].map((text) => (
                        <Pressable
                          key={text}
                          disabled={busy}
                          style={[s.chip, { borderColor: colors.border }]}
                          onPress={() =>
                            inbox.replace({
                              ...task,
                              input: task.input ? task.input + '\n' + text : text,
                            })
                          }
                        >
                          <Text style={{ color: colors.text2, fontSize: 13 }}>{text}</Text>
                        </Pressable>
                      ))}
                    </View>
                  </>
                )}
                {row('computer', 'monitor', copy.computer, computer?.name ?? '—')}
                {online &&
                  row(
                    'session',
                    'message-circle',
                    copy.session,
                    session ? session.title || session.id.slice(0, 8) : copy.newTask,
                  )}
                {online && !session && row('agent', 'cpu', 'Agent', agent?.name ?? '—')}
                <Text style={[s.hint, { color: colors.text2 }]}>
                  {online ? copy.local : copy.offline}
                </Text>
                {online && !agent && !session && !loading && (
                  <Text style={{ color: colors.text2 }}>{copy.noAgents}</Text>
                )}
                {task && (
                  <Pressable
                    testID="inbox-discard"
                    disabled={busy}
                    onPress={() => inbox.remove(task)}
                    style={{ paddingVertical: 8 }}
                  >
                    <Text style={{ color: colors.danger }}>{copy.discard}</Text>
                  </Pressable>
                )}
              </>
            )}
            {loading && <ActivityIndicator color={colors.accent} />}
            {!!error && (
              <Text accessibilityRole="alert" style={{ color: colors.danger }}>
                {error}
              </Text>
            )}
            {(!online || !!error) && !busy && (
              <Pressable
                onPress={() => {
                  setError('');
                  setRetry((n) => n + 1);
                  if (!online) relay?.retry();
                }}
              >
                <Text style={{ color: colors.accent }}>{m.common.retry}</Text>
              </Pressable>
            )}
          </ScrollView>
          {!picker && task && (
            <View style={s.footer}>
              <Pressable
                testID="inbox-send"
                accessibilityRole="button"
                disabled={disabled}
                onPress={() => void send()}
                style={[s.submit, { backgroundColor: colors.accent, opacity: disabled ? 0.55 : 1 }]}
              >
                {busy && <ActivityIndicator color={colors.accentFg} />}
                <Text style={[s.title, { color: colors.accentFg }]}>
                  {busy ? (progress ? progress + '%' : copy.saving) : copy.action}
                </Text>
              </Pressable>
              <Pressable disabled={busy} onPress={close} style={{ paddingVertical: 10 }}>
                <Text style={{ color: colors.text2, textAlign: 'center' }}>{copy.later}</Text>
              </Pressable>
            </View>
          )}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const s = StyleSheet.create({
  flex: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 18,
  },
  title: { fontSize: 17, fontWeight: '600' },
  body: { paddingHorizontal: 18, paddingBottom: 24, gap: 10 },
  inline: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 14,
    padding: 14,
    gap: 10,
    minHeight: 52,
  },
  file: { borderRadius: 10, padding: 10 },
  hint: { fontSize: 13, lineHeight: 19, marginTop: 3 },
  input: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    fontSize: 16,
    minHeight: 112,
    maxHeight: 220,
    textAlignVertical: 'top',
  },
  chip: { borderRadius: 18, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 8 },
  footer: { padding: 16, gap: 4 },
  submit: {
    flexDirection: 'row',
    gap: 10,
    minHeight: 50,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 14,
  },
});
