export type SessionTab = 'chat' | 'changes' | 'files';

export type SessionFilesLayout = 'drawer' | 'full';

export interface SessionMenuState {
  sessionId: string;
  top: number;
  left: number;
}

export interface SessionChangeView {
  path: string;
  status: string;
  diff: string;
  binary: boolean;
  truncated: boolean;
}

export interface SessionFileView {
  path: string;
  size: number;
  updatedAt: number;
}

export interface SessionFilePreviewState {
  status: 'loading' | 'ready' | 'error';
  path: string;
  key: string;
  content: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  error: string | null;
}
