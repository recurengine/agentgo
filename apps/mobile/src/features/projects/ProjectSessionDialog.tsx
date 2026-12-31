import { useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { MobileAgent, MobileBranch, MobileProject, MobileProjectSessionPreferences } from '@agentgo/core/mobile';
import { useMessages } from '../../ui/i18n.js';
import { ProjectMark, Switch } from '../../ui/kit.js';
import { NavIcon } from '../../ui/icons.js';
import { ErrorNotice } from '../../ui/error-notice.js';
import { useTheme } from '../../ui/theme.js';

export interface ProjectSessionFormValues {
  baseBranch: string;
  newBranch: string;
  worktreeName: string;
  agentId: string;
  rememberAgent: boolean;
  syncWorktree: boolean;
  rememberSyncWorktree: boolean;
}

export interface ProjectSessionDialogProps {
  visible: boolean;
  project: MobileProject;
  /** 传入时为「新聊天」模式：允许在对话框内切换项目。 */
  projects?: readonly MobileProject[];
  branches: readonly MobileBranch[];
  /** 所选项目分支是否仍在加载。 */
  branchesLoading?: boolean;
  agents: readonly MobileAgent[];
  /** 按项目解析下一次新会话的默认 Agent。 */
  loadPreferences?: (projectId: string) => Promise<MobileProjectSessionPreferences>;
  /** 分支等外部数据加载失败信息。 */
  loadError?: string | null;
  onProjectChange?(projectId: string): void;
  onClose(): void;
  onSubmit(values: ProjectSessionFormValues): Promise<void>;
}

import { defaultBaseBranch, isFileInboxProject } from '@agentgo/core/projects';

export function ProjectSessionDialog({
  visible,
  project,
  projects,
  branches,
  branchesLoading = false,
  agents,
  loadPreferences,
  loadError = null,
  onProjectChange,
  onClose,
  onSubmit,
}: ProjectSessionDialogProps): React.ReactElement {
  const { styles, colors } = useTheme();
  const m = useMessages();
  const copy = m.mobile.projects.dialog;
  const previousProjectId = useRef<string | null>(null);
  const agentTouched = useRef(false);
  const worktreeTouched = useRef(false);
  const preferenceSeq = useRef(0);
  const loadPreferencesRef = useRef(loadPreferences);
  loadPreferencesRef.current = loadPreferences;

  const [syncWorktree, setSyncWorktree] = useState(true);
  const [baseBranch, setBaseBranch] = useState('');
  const [branchPickerOpen, setBranchPickerOpen] = useState(false);
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const [newBranch, setNewBranch] = useState('');
  const [worktreeName, setWorktreeName] = useState('');
  const [agentId, setAgentId] = useState('');
  const [agentPickerOpen, setAgentPickerOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // 仅在对话框打开或项目切换时重置表单；分支稍后返回时只补默认值，避免覆盖用户输入。
  useEffect(() => {
    if (!visible) {
      previousProjectId.current = null;
      return;
    }
    const switched = previousProjectId.current !== project.id;
    previousProjectId.current = project.id;
    if (switched) {
      agentTouched.current = false;
      worktreeTouched.current = false;
      setSyncWorktree(true);
      setBaseBranch(
        project.isGit ? defaultBaseBranch(branches, project.currentBranch) : '',
      );
      setBranchPickerOpen(false);
      setProjectPickerOpen(false);
      setNewBranch('');
      setWorktreeName('');
      setAgentId((previous) => (previous.length > 0 ? previous : (agents[0]?.id ?? '')));
      setAgentPickerOpen(false);
      setError(null);
      setSaving(false);
      return;
    }
    if (!project.isGit) {
      if (baseBranch.length > 0) setBaseBranch('');
      return;
    }
    if (syncWorktree && baseBranch.length === 0 && branches.length > 0) {
      setBaseBranch(defaultBaseBranch(branches, project.currentBranch));
    }
    if (agentId.length === 0 && agents.length > 0) {
      setAgentId(agents[0]?.id ?? '');
    }
  }, [
    visible,
    project.id,
    project.isGit,
    project.currentBranch,
    branches,
    agents,
    baseBranch,
    agentId,
    syncWorktree,
  ]);

  useEffect(() => {
    if (!visible || loadPreferencesRef.current === undefined) return;
    const seq = ++preferenceSeq.current;
    void loadPreferencesRef.current(project.id)
      .then((preferences) => {
        if (seq !== preferenceSeq.current) return;
        if (!agentTouched.current) {
          const next =
            preferences.resolved.agentId !== undefined &&
            agents.some((agent) => agent.id === preferences.resolved.agentId)
              ? preferences.resolved.agentId
              : agents[0]?.id ?? '';
          if (next.length > 0) setAgentId(next);
        }
        if (
          project.isGit &&
          !worktreeTouched.current &&
          preferences.resolved.syncWorktree !== undefined
        ) {
          setSyncWorktree(preferences.resolved.syncWorktree);
        }
      })
      .catch(() => undefined);
  }, [visible, project.id, project.isGit, agents]);

  const isGit = project.isGit;
  const newChatMode = projects !== undefined;
  const shownError = error ?? loadError;
  const selectedAgentName = agents.find((agent) => agent.id === agentId)?.name;
  const branchLabel =
    branchesLoading && branches.length === 0
      ? copy.loading
      : baseBranch.length > 0
        ? baseBranch
        : syncWorktree
          ? copy.noBranchesAvailable
          : copy.noBranch;
  const canSubmit =
    !saving &&
    agentId.length > 0 &&
    (!isGit ||
      !syncWorktree ||
      (!branchesLoading && baseBranch.length > 0 && newBranch.trim().length > 0));

  const close = (): void => {
    if (!saving) onClose();
  };

  const toggleSyncWorktree = (): void => {
    worktreeTouched.current = true;
    const next = !syncWorktree;
    setSyncWorktree(next);
    setBranchPickerOpen(false);
    setError(null);
    if (next) {
      setBaseBranch(defaultBaseBranch(branches, project.currentBranch));
    } else {
      setBaseBranch(project.currentBranch);
      setNewBranch('');
      setWorktreeName('');
    }
  };

  const submit = async (): Promise<void> => {
    setError(null);
    if (agentId.length === 0) {
      setError(copy.selectAgent);
      return;
    }
    if (isGit && syncWorktree) {
      if (baseBranch.length === 0) {
        setError(copy.selectBaseBranch);
        return;
      }
      if (newBranch.trim().length === 0) {
        setError(copy.newBranchRequired);
        return;
      }
    }
    const sync = isGit && syncWorktree;
    setSaving(true);
    try {
      await onSubmit({
        baseBranch: sync ? baseBranch : '',
        newBranch: sync ? newBranch.trim() : '',
        worktreeName: sync ? worktreeName.trim() : '',
        agentId,
        rememberAgent: agentTouched.current,
        syncWorktree: sync,
        rememberSyncWorktree: worktreeTouched.current,
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.createFailed);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={close}>
      <KeyboardAvoidingView
        style={styles.keyboardAvoid}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <Pressable
          testID="project-session-backdrop"
          style={styles.pickerBackdrop}
          onPress={close}
        >
        <Pressable
          style={[styles.pickerSheet, styles.dialogSheet]}
          accessibilityViewIsModal
          onPress={() => undefined}
        >
          <View style={styles.dialogHeadWrap}>
            <View style={styles.dialogGrabber} />
            <View style={styles.dialogHead}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.dialogTitle}>
                  {newChatMode ? copy.newChat : m.chat.createSession}
                </Text>
                {!newChatMode && (
                  <View style={styles.dialogProjectContext}>
                    <ProjectMark id={project.id} name={project.name} size="sm" />
                    <Text style={styles.dialogProjectName} numberOfLines={1}>
                      {project.name}
                    </Text>
                  </View>
                )}
                {!isGit && !newChatMode && (
                  <Text style={styles.dialogSubtitle}>
                    {isFileInboxProject(project) ? copy.fileInboxHint : copy.directHint}
                  </Text>
                )}
              </View>
              <Pressable
                testID="project-session-close"
                accessibilityRole="button"
                accessibilityLabel={m.common.close}
                hitSlop={6}
                disabled={saving}
                style={[
                  styles.dialogCloseButton,
                  saving ? styles.dialogCloseButtonDisabled : null,
                ]}
                onPress={close}
              >
                <NavIcon name="x" size={16} color={colors.text2} />
              </Pressable>
            </View>
          </View>
          <ScrollView
            testID="project-session-dialog"
            style={styles.dialogBody}
            contentContainerStyle={styles.dialogBodyContent}
            keyboardShouldPersistTaps="handled"
          >
            {newChatMode && (
              <View style={styles.settingCard}>
                <View style={styles.dialogField}>
                  <Text style={styles.dialogFieldLabel}>{copy.project}</Text>
                  <View style={styles.dialogFieldFull}>
                    <Pressable
                      testID="project-session-project"
                      accessibilityRole="button"
                      accessibilityState={{ expanded: projectPickerOpen }}
                      style={[
                        styles.input,
                        styles.dialogInput,
                        styles.selectInput,
                        styles.dialogControl,
                      ]}
                      onPress={() => setProjectPickerOpen((previous) => !previous)}
                    >
                      <Text style={styles.selectValue} numberOfLines={1}>
                        {project.name}
                      </Text>
                      <NavIcon
                        name={projectPickerOpen ? 'chevron-up' : 'chevron-down'}
                        size={16}
                        color={colors.muted}
                      />
                    </Pressable>
                    {projectPickerOpen && (
                      <View
                        testID="project-session-project-dropdown"
                        style={[styles.dropdown, styles.dialogDropdown]}
                      >
                        {projects.map((entry, index) => {
                          const active = entry.id === project.id;
                          return (
                            <Pressable
                              key={entry.id}
                              testID={`project-session-project-${entry.id}`}
                              accessibilityRole="button"
                              accessibilityState={{ selected: active }}
                              style={[
                                styles.dropdownOption,
                                styles.dialogDropdownOption,
                                index === projects.length - 1
                                  ? styles.dropdownOptionLast
                                  : null,
                                active ? styles.dropdownOptionActive : null,
                              ]}
                              onPress={() => {
                                setProjectPickerOpen(false);
                                if (!active) onProjectChange?.(entry.id);
                              }}
                            >
                              <Text
                                style={[
                                  styles.dropdownOptionText,
                                  active ? styles.dialogDropdownTextActive : null,
                                ]}
                              >
                                {entry.name}
                              </Text>
                              {active && (
                                <NavIcon name="check" size={16} color={colors.accent} />
                              )}
                            </Pressable>
                          );
                        })}
                      </View>
                    )}
                  </View>
                </View>
              </View>
            )}
            <View
              style={[
                styles.settingCard,
                newChatMode ? styles.dialogCardGap : null,
              ]}
            >
              <View style={styles.dialogField}>
                <Text style={styles.dialogFieldLabel}>{copy.agent}</Text>
                <Pressable
                  testID="project-agent-select"
                  accessibilityRole="button"
                  accessibilityState={{ expanded: agentPickerOpen }}
                  disabled={agents.length === 0}
                  style={[
                    styles.input,
                    styles.dialogInput,
                    styles.selectInput,
                    styles.dialogControl,
                    agents.length === 0 ? styles.selectDisabled : null,
                  ]}
                  onPress={() => setAgentPickerOpen((previous) => !previous)}
                >
                  <Text
                    style={[
                      styles.selectValue,
                      selectedAgentName === undefined ? styles.selectPlaceholder : null,
                    ]}
                    numberOfLines={1}
                  >
                    {selectedAgentName ??
                      (agents.length === 0 ? copy.noAgents : copy.selectAgent)}
                  </Text>
                  <NavIcon
                    name={agentPickerOpen ? 'chevron-up' : 'chevron-down'}
                    size={16}
                    color={colors.muted}
                  />
                </Pressable>
                {agentPickerOpen && (
                  <View
                    testID="project-agent-dropdown"
                    style={[styles.dropdown, styles.dialogDropdown]}
                  >
                    {agents.map((agent, index) => {
                      const active = agentId === agent.id;
                      return (
                        <Pressable
                          key={agent.id}
                          testID={`project-agent-${agent.id}`}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          style={[
                            styles.dropdownOption,
                            styles.dialogDropdownOption,
                            index === agents.length - 1 ? styles.dropdownOptionLast : null,
                            active ? styles.dropdownOptionActive : null,
                          ]}
                          onPress={() => {
                            agentTouched.current = true;
                            setAgentId(agent.id);
                            setAgentPickerOpen(false);
                          }}
                        >
                          <Text
                            style={[
                              styles.dropdownOptionText,
                              active ? styles.dialogDropdownTextActive : null,
                            ]}
                          >
                            {agent.name}
                          </Text>
                          {active && (
                            <NavIcon name="check" size={16} color={colors.accent} />
                          )}
                        </Pressable>
                      );
                    })}
                  </View>
                )}
              </View>
            </View>
            {isGit && (
              <View style={[styles.settingCard, styles.dialogCardGap]}>
                <View style={styles.dialogField}>
                  <Text style={styles.dialogFieldLabel}>{copy.baseBranch}</Text>
                  <View testID="project-base-branch" style={styles.dialogFieldFull}>
                    <Pressable
                      testID="project-base-branch-select"
                      accessibilityRole="button"
                      accessibilityState={{
                        expanded: branchPickerOpen,
                        disabled: !syncWorktree || branchesLoading || branches.length === 0,
                      }}
                      disabled={!syncWorktree || branchesLoading || branches.length === 0}
                      style={[
                        styles.input,
                        styles.dialogInput,
                        styles.selectInput,
                        styles.dialogControl,
                        !syncWorktree || branchesLoading || branches.length === 0
                          ? styles.selectDisabled
                          : null,
                      ]}
                      onPress={() => setBranchPickerOpen((previous) => !previous)}
                    >
                      <Text
                        style={[
                          styles.selectValue,
                          styles.dialogMono,
                          baseBranch.length === 0 ? styles.selectPlaceholder : null,
                        ]}
                        numberOfLines={1}
                      >
                        {branchLabel}
                      </Text>
                      <NavIcon
                        name={branchPickerOpen ? 'chevron-up' : 'chevron-down'}
                        size={16}
                        color={colors.muted}
                      />
                    </Pressable>
                    {syncWorktree && !branchesLoading && branchPickerOpen && branches.length > 0 && (
                      <View
                        testID="project-base-branch-dropdown"
                        style={[styles.dropdown, styles.dialogDropdown]}
                      >
                        {branches.map((branch, index) => {
                          const active = baseBranch === branch.name;
                          return (
                            <Pressable
                              key={branch.name}
                              testID={`project-base-branch-${branch.name}`}
                              accessibilityRole="button"
                              accessibilityState={{ selected: active }}
                              style={[
                                styles.dropdownOption,
                                styles.dialogDropdownOption,
                                index === branches.length - 1
                                  ? styles.dropdownOptionLast
                                  : null,
                                active ? styles.dropdownOptionActive : null,
                              ]}
                              onPress={() => {
                                setBaseBranch(branch.name);
                                setBranchPickerOpen(false);
                              }}
                            >
                              <Text
                                style={[
                                  styles.dropdownOptionText,
                                  styles.dialogMono,
                                  active ? styles.dialogDropdownTextActive : null,
                                ]}
                              >
                                {branch.name}
                              </Text>
                              {active && (
                                <NavIcon name="check" size={16} color={colors.accent} />
                              )}
                            </Pressable>
                          );
                        })}
                      </View>
                    )}
                  </View>
                </View>
                <View style={styles.dialogDivider} />
                <View style={styles.dialogSwitchRow}>
                  <Text style={styles.dialogSwitchLabel}>{copy.syncWorktree}</Text>
                  <Switch
                    testID="project-sync-worktree"
                    value={syncWorktree}
                    onPress={toggleSyncWorktree}
                  />
                </View>
                {syncWorktree && (
                  <View style={styles.dialogNested}>
                    <View>
                      <View style={styles.dialogSubfieldHead}>
                        <Text style={styles.dialogSubfieldLabel}>{copy.newBranch}</Text>
                        <Text style={styles.dialogSubfieldHint}>{copy.newBranchHint}</Text>
                      </View>
                      <TextInput
                        testID="project-new-branch"
                        style={[
                          styles.input,
                          styles.dialogInput,
                          styles.dialogControl,
                          styles.dialogMono,
                        ]}
                        placeholder={copy.newBranchPlaceholder}
                        placeholderTextColor={colors.muted}
                        autoCapitalize="none"
                        autoCorrect={false}
                        value={newBranch}
                        onChangeText={setNewBranch}
                      />
                    </View>
                    <View>
                      <View style={styles.dialogSubfieldHead}>
                        <Text style={styles.dialogSubfieldLabel}>{copy.worktreeName}</Text>
                      </View>
                      <TextInput
                        testID="project-worktree-name"
                        style={[
                          styles.input,
                          styles.dialogInput,
                          styles.dialogControl,
                          styles.dialogMono,
                        ]}
                        placeholder={copy.worktreePlaceholder}
                        placeholderTextColor={colors.muted}
                        autoCapitalize="none"
                        autoCorrect={false}
                        value={worktreeName}
                        onChangeText={setWorktreeName}
                      />
                    </View>
                  </View>
                )}
                {syncWorktree && !branchesLoading && branches.length === 0 && (
                  <Text testID="project-no-branch-hint" style={styles.dialogHint}>
                    {copy.noBranchesHint}
                  </Text>
                )}
              </View>
            )}
            {shownError !== null && (
              <ErrorNotice
                error={shownError}
                testID="project-session-error"
                variant="compact"
              />
            )}
          </ScrollView>
          <View style={styles.dialogFooter}>
            <Pressable
              testID="project-session-cancel"
              accessibilityRole="button"
              disabled={saving}
              style={[
                styles.secondaryButton,
                styles.dialogActionButton,
                saving ? styles.buttonDisabled : null,
              ]}
              onPress={close}
            >
              <Text style={[styles.secondaryText, styles.dialogSecondaryText]}>{m.common.cancel}</Text>
            </Pressable>
            <Pressable
              testID="project-create-session"
              accessibilityRole="button"
              disabled={!canSubmit}
              style={[
                styles.button,
                styles.dialogActionButton,
                canSubmit ? null : styles.dialogPrimaryDisabled,
              ]}
              onPress={() => void submit()}
            >
              <Text
                style={[
                  styles.buttonText,
                  styles.dialogActionText,
                  canSubmit ? null : styles.dialogPrimaryDisabledText,
                ]}
              >
                {saving ? copy.creating : newChatMode ? copy.startChat : m.chat.createSession}
              </Text>
            </Pressable>
          </View>
        </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}
