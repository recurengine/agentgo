import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { SHARE_WORKSPACE_FILE, type ShareWorkspaceFile } from '../shared/file-share.js';
import type { Language } from '@agentgo/i18n';
import {
  APP_LANGUAGE_CHANNEL,
  APP_NAVIGATE_CHANNEL,
  WINDOW_MAXIMIZED_CHANNEL,
  type AppNavigateTarget,
} from '../shared/app-channels.js';
import { TRAY_STATUS_CHANNEL, type TrayReport } from '../shared/tray-status.js';
import type {
  ComposeFeedbackMailPayload,
  DiagnosticLogInfo,
  OpenLogDirectoryResult,
} from '../shared/diagnostics.js';
import {
  UPDATE_STATE_CHANNEL,
  type DesktopUpdateApi,
  type DesktopUpdateSnapshot,
} from '../shared/updates.js';
import {
  FILE_CONTEXT_MENU_ACTION_CHANNEL,
  isFileContextMenuActionPayload,
  resolveWorkspaceFilePath,
  type FileContextMenuActionPayload,
  type ShowFileContextMenuPayload,
} from '../shared/file-context-menu.js';

const shareWorkspaceFile: ShareWorkspaceFile = (target, mode) => {
  if (resolveWorkspaceFilePath(target.projectPath, target.relativePath) === null) {
    return Promise.resolve('failed');
  }
  return ipcRenderer.invoke(SHARE_WORKSPACE_FILE, target, mode);
};

const updates: DesktopUpdateApi = {
  getState: () => ipcRenderer.invoke('update:get-state') as Promise<DesktopUpdateSnapshot>,
  check: () => ipcRenderer.invoke('update:check') as Promise<void>,
  start: () => ipcRenderer.invoke('update:start') as Promise<void>,
  quit: () => ipcRenderer.send('update:quit'),
  serverReady: () => ipcRenderer.send('update:server-ready'),
  onStateChange: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: DesktopUpdateSnapshot): void => {
      callback(snapshot);
    };
    ipcRenderer.on(UPDATE_STATE_CHANNEL, listener);
    return () => ipcRenderer.removeListener(UPDATE_STATE_CHANNEL, listener);
  },
};

contextBridge.exposeInMainWorld('agentgo', {
  platform: process.platform,
  updates,
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  resolveWorkspaceFilePath,
  showFileContextMenu: (payload: ShowFileContextMenuPayload) => {
    if (resolveWorkspaceFilePath(payload.projectPath, payload.relativePath) === null) return;
    ipcRenderer.send('file:context-menu', payload);
  },
  onFileContextMenuAction: (callback: (payload: FileContextMenuActionPayload) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown): void => {
      if (isFileContextMenuActionPayload(payload)) callback(payload);
    };
    ipcRenderer.on(FILE_CONTEXT_MENU_ACTION_CHANNEL, listener);
    return () => ipcRenderer.removeListener(FILE_CONTEXT_MENU_ACTION_CHANNEL, listener);
  },
  shareWorkspaceFile,
  openWorkspaceFile: (projectPath: string, relativePath: string) => {
    const target = resolveWorkspaceFilePath(projectPath, relativePath);
    if (target !== null) void ipcRenderer.invoke('file:open-external', target);
  },
  revealWorkspaceFile: (projectPath: string, relativePath: string) => {
    const target = resolveWorkspaceFilePath(projectPath, relativePath);
    if (target !== null) void ipcRenderer.invoke('file:reveal', projectPath, target);
  },
  getDaemonEndpoint: () => ipcRenderer.invoke('daemon:endpoint'),
  writeClipboardText: (text: string) =>
    ipcRenderer.invoke('clipboard:write-text', text) as Promise<boolean>,
  openDirectory: (directory: string) =>
    ipcRenderer.invoke('shell:open-directory', directory) as Promise<{
      opened: boolean;
      path: string;
    }>,
  pickDirectory: () => ipcRenderer.invoke('dialog:pick-directory'),
  setKeepAwake: (enabled: boolean) => ipcRenderer.invoke('power:set-keep-awake', enabled),
  openPowerSettings: () => ipcRenderer.invoke('power:open-settings'),
  diagnostics: {
    getLogInfo: () =>
      ipcRenderer.invoke('diagnostics:log-info') as Promise<DiagnosticLogInfo>,
    openLogDirectory: () =>
      ipcRenderer.invoke('diagnostics:open-log-directory') as Promise<OpenLogDirectoryResult>,
    composeMail: (payload: ComposeFeedbackMailPayload) =>
      ipcRenderer.invoke('diagnostics:compose-mail', payload) as Promise<boolean>,
  },
  setLanguage: (language: Language) => ipcRenderer.send(APP_LANGUAGE_CHANNEL, language),
  onNavigate: (callback: (target: AppNavigateTarget) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, target: unknown): void => {
      if (target === 'settings') callback(target);
    };
    ipcRenderer.on(APP_NAVIGATE_CHANNEL, listener);
    return () => ipcRenderer.removeListener(APP_NAVIGATE_CHANNEL, listener);
  },
  reportTrayStatus: (report: TrayReport) =>
    ipcRenderer.send(TRAY_STATUS_CHANNEL, report),
  windowControl: {
    minimize: () => ipcRenderer.send('window:minimize'),
    toggleMaximize: () => ipcRenderer.send('window:toggle-maximize'),
    close: () => ipcRenderer.send('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:is-maximized') as Promise<boolean>,
    onMaximizedChange: (callback: (maximized: boolean) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, maximized: unknown): void => {
        if (typeof maximized === 'boolean') callback(maximized);
      };
      ipcRenderer.on(WINDOW_MAXIMIZED_CHANNEL, listener);
      return () => ipcRenderer.removeListener(WINDOW_MAXIMIZED_CHANNEL, listener);
    },
  },
});
