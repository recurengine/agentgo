export type ProjectTab = 'sessions' | 'refs' | 'settings';

export interface ProjectMenuState {
  projectId: string;
  top: number;
  left: number;
}

export type SessionDialogMode = 'project' | 'new-chat';

export interface ProjectSessionFormValues {
  projectId: string;
  syncWorktree: boolean;
  baseBranch: string;
  newBranch: string;
  worktreeName: string;
  agentId: string;
  /** 用户是否在这次对话框里主动改过 Agent。 */
  agentTouched?: boolean;
  /** 用户是否在这次对话框里主动改过同步创建分支/worktree 开关。 */
  syncWorktreeTouched?: boolean;
}

export interface ProjectDeleteOptions {
  deleteDirectory: boolean;
  deleteResources: boolean;
}
