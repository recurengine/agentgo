import type { ShareWorkspaceFile } from '../shared/file-share.js';
import type { TrayReport } from '../shared/tray-status.js';
import type { DesktopUpdateApi } from '../shared/updates.js';
import type {
  FileContextMenuActionPayload,
  ShowFileContextMenuPayload,
} from '../shared/file-context-menu.js';

export interface DaemonEndpoint {
  port: number;
  token: string;
}

declare global {
  interface Window {
    agentgo: {
      platform?: NodeJS.Platform;
      updates?: DesktopUpdateApi;
      getPathForFile(file: File): string;
      resolveWorkspaceFilePath(projectPath: string, relativePath: string): string | null;
      showFileContextMenu(payload: ShowFileContextMenuPayload): void;
      onFileContextMenuAction(
        callback: (payload: FileContextMenuActionPayload) => void,
      ): () => void;
      shareWorkspaceFile: ShareWorkspaceFile;
      openWorkspaceFile(projectPath: string, relativePath: string): void;
      revealWorkspaceFile(projectPath: string, relativePath: string): void;
      getDaemonEndpoint(): Promise<DaemonEndpoint>;
      writeClipboardText(text: string): Promise<boolean>;
      openDirectory(directory: string): Promise<{ opened: boolean; path: string }>;
      pickDirectory(): Promise<string | null>;
      setKeepAwake(enabled: boolean): Promise<boolean>;
      openPowerSettings(): Promise<boolean>;
      setLanguage(language: 'zh-CN' | 'en'): void;
      onNavigate(callback: (target: 'settings') => void): () => void;
      reportTrayStatus(report: TrayReport): void;
      windowControl: {
        minimize(): void;
        toggleMaximize(): void;
        close(): void;
        isMaximized(): Promise<boolean>;
        onMaximizedChange(callback: (maximized: boolean) => void): () => void;
      };
    };
  }
}

export {};
