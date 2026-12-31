export const SHARE_WORKSPACE_FILE = 'file:share';

export interface WorkspaceFileTarget {
  sessionId: string;
  projectPath: string;
  relativePath: string;
}

export type FileShareResult = 'opened' | 'drag' | 'failed';

export type ShareWorkspaceFile = (
  target: WorkspaceFileTarget,
  mode: 'share' | 'drag',
) => Promise<FileShareResult>;
